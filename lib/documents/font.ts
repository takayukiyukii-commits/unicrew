// T3 Code 64fe9a63 apps/web/src/components/files/FontViewer.tsx の内蔵の見本を
// WebViewの別枠で表示する。インストールやアプリ本体の書体の変更は行わない。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function fontType(file: string, bytes: ArrayBuffer) {
  if (bytes.byteLength > 10 * 1024 * 1024) throw Error("REVIEW_SIZE");
  if (bytes.byteLength < 12) throw Error("REVIEW_FILE");
  const view = new DataView(bytes);
  const signature = view.getUint32(0);
  const format = signature === 0x00010000 || signature === 0x74727565 ? "ttf"
    : signature === 0x4f54544f ? "otf"
    : signature === 0x774f4646 ? "woff" : signature === 0x774f4632 ? "woff2" : null;
  if (!format || !file.toLowerCase().endsWith("." + format)) throw Error("REVIEW_FILE");
  if (format.startsWith("woff")) {
    if (bytes.byteLength < (format === "woff" ? 44 : 48) || view.getUint32(8) !== bytes.byteLength) throw Error("REVIEW_FILE");
    if (view.getUint32(16) > 32 * 1024 * 1024) throw Error("REVIEW_SIZE");
  }
  return "font/" + format;
}

export async function fontData(file: string, bytes: ArrayBuffer, signal: AbortSignal) {
  const mime = fontType(file, bytes);
  await new FontFace("file-preview", bytes).load();
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal.addEventListener("abort", abort, { once: true });
    reader.onloadend = () => signal.removeEventListener("abort", abort);
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reader.onabort = () => reject(Error("REVIEW_FILE"));
    reader.readAsDataURL(new Blob([bytes], { type: mime }));
  });
}

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export function fontSample(data: string, sample: string, heading: string, language: "ja" | "en", dark: boolean) {
  if (!/^data:font\/(?:ttf|otf|woff2?);base64,[\w+/]+=*$/.test(data)) throw Error("REVIEW_FILE");
  const text = escape(sample.slice(0, 120));
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>@font-face{font-family:preview;src:url('${data}')}
html{color-scheme:${dark ? "dark" : "light"};background:transparent;color:${dark ? "#f6f9fa" : "#192b23"}}
body{margin:0;padding:16px;font-family:preview;overflow-wrap:anywhere}
h1{font:600 14px system-ui}p{line-height:1.4;white-space:pre-wrap;margin:16px 0}
small{font:12px system-ui;display:block;margin-bottom:6px}</style></head><body>
<h1>${escape(heading)}</h1><p style="font-size:21px">ABCDEFGHIJKLMNOPQRSTUVWXYZ<br>abcdefghijklmnopqrstuvwxyz<br>0123456789 !?&amp;@#%(){}[]</p>
${[12, 16, 24, 40, 64].map((size) => `<p style="font-size:${size}px"><small>${size} px</small>${text}</p>`).join("")}
</body></html>`;
}
