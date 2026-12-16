import { TABLE_BYTES } from "../delimited";
import { documentType } from "./format";
import type { ReaderContent, ReaderIndex } from "./reader";
import type { Archive } from "./zip";

export function zipIndex(files: Archive): ReaderIndex {
  return { items: Array.from(files, ([name, data]) => ({ name, size: data.byteLength })) };
}

// 中のHTMLやプログラムをブラウザーに渡さない。表以外の文字はすべて原文のまま。
// 一覧の順と同じキーで読み、可視範囲を制限してから画面に渡す。
export function zipPreview(names: ReaderIndex, files: Archive, index: number): ReaderContent {
  if (!Number.isInteger(index) || index < 0 || index >= names.items.length) throw Error("REVIEW_FILE");
  const { name } = names.items[index];
  const data = files.get(name);
  if (!data) throw Error("REVIEW_FILE");
  if (documentType(name) === "image") return { type: "image", data: data.slice().buffer };
  const unsupported = { type: "notice", message: "zip.unsupported" } as const;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    let length = 0;
    for (const n of data) {
      if (n === 10 || n === 13) length = 0;
      else if ((n < 32 && n !== 9) || n === 127) return unsupported;
      else if (++length > TABLE_BYTES) return { type: "notice", message: "previewPane.longLine" };
    }
    const clipped = data.length > TABLE_BYTES;
    const text = decoder.decode(data.subarray(0, TABLE_BYTES), { stream: clipped });
    // 表示範囲の先にも不正な文字がある場合は、先頭だけを正常な文書に見せない。
    if (clipped) {
      for (let offset = TABLE_BYTES; offset < data.length; offset += 65536) {
        decoder.decode(data.subarray(offset, offset + 65536), { stream: true });
      }
      decoder.decode();
    }
    const separator = /\.tsv$/i.test(name) ? "\t" : /\.csv$/i.test(name) ? "," : undefined;
    return { type: "text", text, clipped, separator };
  } catch {
    return unsupported;
  }
}
