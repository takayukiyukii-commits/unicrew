// T3 Code 64fe9a63 apps/web/src/components/files/binaryPreview.worker.ts にある
// 文書ごとの読込と、選んだ項目だけを返す仕組みを利用。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { readerError, type ReaderContent, type ReaderIndex, type ReaderKind, type ReaderRequest, type ReaderResult } from "./reader";
import { readZip } from "./zip";
import { zipIndex, zipPreview } from "./zip-preview";

type Session = { index: ReaderIndex; read: (position: number, page: number) => ReaderContent };
let session: Session | null = null;
let kind: ReaderKind = "zip";

async function open(request: Extract<ReaderRequest, { type: "open" }>): Promise<Session> {
  if (request.kind === "sqlite") {
    const [{ default: initSqlJs }, { readDatabase }] = await Promise.all([import("sql.js"), import("./sqlite")]);
    const sql = await initSqlJs({ locateFile: () => "/unicrew-readers/sql/sql-wasm.wasm" });
    return readDatabase(sql, request.file);
  }
  if (request.kind === "epub") {
    const { bookReader } = await import("./epub");
    return bookReader(await readZip(request.file, request.password));
  }
  if (request.kind !== "zip") {
    const { openOffice } = await import("./office");
    return openOffice(request.kind, request.file, request.password);
  }
  const files = await readZip(request.file, request.password);
  const index = zipIndex(files);
  return { index, read: (i) => zipPreview(index, files, i) };
}

function send(response: ReaderResult, transfer: Transferable[] = []) {
  self.postMessage(response, { transfer });
}

self.onmessage = async (event: MessageEvent<ReaderRequest>) => {
  const request = event.data;
  try {
    if (request.type === "open") {
      kind = request.kind;
      session = await open(request);
      send({ type: "index", value: session.index });
    } else {
      if (!session) throw Error("REVIEW_FILE");
      const { index, page } = request;
      const value = session.read(index, page);
      const images = value.type === "article" ? value.blocks.flatMap((block) =>
        block.type === "picture" ? [block.data] : []) : [];
      send({ type: "page", index, page, value }, value.type === "image" ? [value.data] : images);
    }
  } catch (err) {
    const message = readerError(err, kind);
    if (request.type === "read" && session) {
      // 壊れたシートを選んでも別のシートには戻れるようにする。
      send({ type: "page", index: request.index, page: request.page, value: { type: "notice", message } });
    } else send({ type: "error", message });
  }
};
