// 右欄と確認カードは、ファイル内の見た目だけを示す。別窓の操作可能なプレビューとは分ける。
export const isHtmlDocument = (file: string) => /\.(?:html?|xhtml)$/i.test(file);

const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
const skip = new Set([
  "script", "noscript", "template", "iframe", "frame", "frameset", "object", "embed", "applet",
  "link", "meta", "base", "audio", "video", "source", "track", "portal", "foreignobject",
  "animate", "animatemotion", "animatetransform", "set", "use", "image",
]);
const removed = new Set([
  "href", "xlink:href", "src", "srcset", "srcdoc", "poster", "background", "ping", "action",
  "formaction", "autofocus", "tabindex", "contenteditable", "target", "nonce", "is",
]);

// 会話での表示は sandbox=""。寸法の計測に限り親から読める枠を使い、どちらもスクリプトは許可しない。
export function htmlSample(source: string): string | null {
  if (!source.trim() || source.length > 512 * 1024) return null;
  // 文書全体を解析し、html に付いた言語・書字方向・テーマも残す。
  const prefix = '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + policy + '">';
  const doc = new DOMParser().parseFromString(prefix + source, "text/html");
  const elements = doc.querySelectorAll("*");
  if (elements.length - 1 > 10_000 || !doc.body || doc.body.localName !== "body") return null;
  for (const element of elements) {
    const name = element.localName.toLowerCase();
    if (skip.has(name)) {
      element.remove();
      continue;
    }
    for (const attr of Array.from(element.attributes)) {
      const key = attr.name.toLowerCase();
      if (name === "img" && key === "src" && /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(attr.value)) continue;
      if (key.startsWith("on") || removed.has(key)) element.removeAttributeNode(attr);
    }
  }
  doc.body.setAttribute("inert", "");
  const meta = doc.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = policy;
  doc.head.prepend(meta);
  return "<!doctype html>" + doc.documentElement.outerHTML;
}
