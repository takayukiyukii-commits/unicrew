// T3 Code 64fe9a63 apps/web/src/components/files/pdfDocument.ts、PdfViewer.tsx を
// 端末内の同梱ファイルと、開いた文書ごとに終了する処理に合わせた。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { PDFPageProxy } from "pdfjs-dist";
import type { TextContent, TextItem } from "pdfjs-dist/types/src/display/api";
import { pdfPageText } from "./pdf-find";

export const PDF_MAX_PAGES = 2000;
export const PDF_SEARCH_BYTES = 4 * 1024 * 1024;
const ROOT = "/unicrew-readers/pdf/";

export function pdfAsset(kind: string, filename: string) {
  const folder = kind === "cMapUrl" && /^[\w-]+\.bcmap$/.test(filename) ? "cmaps"
    : kind === "standardFontDataUrl" && /^[\w-]+\.(pfb|ttf)$/.test(filename) ? "standard_fonts"
    : kind === "wasmUrl" && /^(openjpeg|jbig2|qcms_bg)\.wasm$/.test(filename) ? "wasm"
    : null;
  if (!folder) throw Error("REVIEW_FILE");
  return ROOT + folder + "/" + filename;
}

class BinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const response = await fetch(pdfAsset(kind, filename), { redirect: "error", mode: "same-origin" });
    if (!response.ok || response.headers.get("content-type")?.startsWith("text/html")) throw Error("REVIEW_FILE");
    return new Uint8Array(await response.arrayBuffer());
  }
}

export async function openPdf(bytes: ArrayBuffer, signal: AbortSignal, onFailure: () => void) {
  if (bytes.byteLength > 32 * 1024 * 1024) throw Error("REVIEW_SIZE");
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  signal.throwIfAborted();
  const port = new Worker(ROOT + "pdf.worker.js", { type: "module" });
  port.onerror = onFailure;
  const worker = pdf.PDFWorker.create({ port, verbosity: 0 });
  const close = () => {
    port.onerror = null;
    worker.destroy();
    port.terminate();
  };
  try {
    const url = (folder: string) => new URL(ROOT + folder + "/", location.href).href;
    const task = pdf.getDocument({
      worker, data: new Uint8Array(bytes.slice(0)), useSystemFonts: true,
      useWorkerFetch: false, BinaryDataFactory, useWasm: true,
      wasmUrl: url("wasm"), iccUrl: url("iccs"), enableXfa: false,
      maxImageSize: 16_000_000, canvasMaxAreaInBytes: 32 * 1024 * 1024, verbosity: 0,
    });
    signal.addEventListener("abort", () => {
      // 描画中やパスワード待ちでも、画面を離れた後に処理を残さない。
      const timer = window.setTimeout(close, 500);
      void task.destroy().catch(onFailure).finally(() => { clearTimeout(timer); close(); });
    }, { once: true });
    return { task, wrong: pdf.PasswordResponses.INCORRECT_PASSWORD };
  } catch (error) {
    close();
    throw error;
  }
}

// 紙の実寸と、端末の倍率を掛けた画素数の双方を制限する。
export function pdfSize(width: number, height: number, available: number, zoom: number, density: number) {
  if (![width, height, available, density].every((n) => n > 0 && Number.isFinite(n)) ||
      width * height < 1 || width * height > 1e10 || Math.max(width, height) > 1e6) throw Error("REVIEW_SIZE");
  const scale = Math.min(zoom || available / width, 8192 / width, 8192 / height, Math.sqrt(16_000_000 / width / height));
  const ratio = Math.min(2, density, 8192 / (width * scale), 8192 / (height * scale),
    Math.sqrt(16_000_000 / width / height) / scale);
  if (!(scale > 0) || width * scale < 1 || height * scale < 1) throw Error("REVIEW_SIZE");
  return { scale, ratio, width: Math.floor(width * scale * ratio), height: Math.floor(height * scale * ratio) };
}

// ページ全体をいったん配列にする前に上限で止める。文字を取り出せないページでも紙面は読める。
export async function pdfText(page: PDFPageProxy, signal: AbortSignal) {
  signal.throwIfAborted();
  const stream: ReadableStream<TextContent> = page.streamTextContent();
  const reader = stream.getReader();
  const cancel = () => { void reader.cancel().catch(() => { /* 終了済みの読み込み */ }); };
  signal.addEventListener("abort", cancel, { once: true });
  const items: TextItem[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return { items, text: pdfPageText(items) };
      for (const item of value.items) {
        if (!("str" in item)) continue;
        length += item.str.length + Number(item.hasEOL);
        if (length > 131_072 || items.length >= 12000) {
          cancel();
          throw Error("REVIEW_SIZE");
        }
        items.push(item);
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
