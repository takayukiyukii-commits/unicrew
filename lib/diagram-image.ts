// T3 Code 64fe9a63 apps/web/src/components/chat/MermaidDiagram.tsx の画像の確認。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import DOMPurify from "dompurify";
import { diagramSize, MAX_SVG } from "./markdown-formats";

export function stillDiagram(svg: string, width: number, height: number) {
  if (typeof svg !== "string" || svg.length > MAX_SVG || !diagramSize(width, height)) throw Error("limit");
  const fragment = DOMPurify.sanitize(svg, {
    FORBID_ATTR: ["href", "xlink:href", "src", "srcset", "tabindex", "focusable"],
    FORBID_TAGS: ["a", "image", "use", "foreignObject", "style", "script", "animate", "set", "animateTransform", "animateMotion", "mpath"],
    USE_PROFILES: { svg: true, svgFilters: true }, RETURN_DOM_FRAGMENT: true,
  });
  const root = fragment.firstElementChild;
  if (fragment.childElementCount !== 1 || !root || root.localName !== "svg") throw Error("diagram");
  for (const node of [root, ...root.querySelectorAll("*")]) {
    // 矢印等の同じ図の中の参照以外は許可しない。SVGをページ自体には挿入しない。
    for (const attr of Array.from(node.attributes)) {
      const value = attr.value.replace(/url\(\s*#[A-Za-z0-9_.:-]+\s*\)/gi, "");
      if (/(?:url|image-set|expression|@import)\s*\(?|\\|\/\*/i.test(value)) node.removeAttributeNode(attr);
    }
  }
  root.setAttribute("width", String(Math.ceil(width)));
  root.setAttribute("height", String(Math.ceil(height)));
  const source = new XMLSerializer().serializeToString(root);
  if (source.length > MAX_SVG) throw Error("limit");
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source);
}
