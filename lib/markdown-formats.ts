// T3 Code 64fe9a63 packages/shared/src/markdownMath.ts の開始判定と閉じた範囲の確認。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { AppSettings } from "./types";

export type MarkdownSettings = Pick<AppSettings, "mathRendering" | "renderDiagrams">;

export const MAX_GRAPH = 16_000;
export const MAX_EDGES = 200;
export const MAX_SVG = 1_000_000;
export const MAX_TEX = 4_000;
export const MAX_MARKDOWN = 512_000;

export function markupKind(path: string): "markdown" | "mermaid" | null {
  if (/\.(md|mdx|markdown)$/i.test(path)) return "markdown";
  if (/\.(mmd|mermaid)$/i.test(path)) return "mermaid";
  return null;
}

export function mayContainMath(text: string) {
  if (text.length > MAX_MARKDOWN) return false;
  if (text.includes("\\(") || text.includes("\\[") || /(?:`{3,}|~{3,})[ \t]*math\b/.test(text)) return true;
  // 単独の金額や変数だけなら読み込み自体を省く。
  let opened = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\r" || text[i] === "\n") opened = false;
    else if (text[i] === "$") {
      if (opened && text[i - 1] !== " ") return true;
      opened = true;
    }
  }
  return false;
}

export function closedFence(source: string, lines: number) {
  const open = /^[ \t]*(`{3,}|~{3,})/.exec(source)?.[1];
  const close = /[\r\n][ \t>]*(`{3,}|~{3,})[ \t\r]*$/.exec(source)?.[1];
  if (!open || !close || open[0] !== close[0] || close.length < open.length) return false;
  return source.split(/\r\n|\r|\n/).length >= lines + 2;
}

export function mathDisplay(className: string | undefined, source: string) {
  if (!className?.includes("language-math")) return null;
  if (className.includes("math-display") || /^(?:\$\$|\\\[)/.test(source)) return true;
  return className.includes("math-inline") ? false : null;
}

export function diagramFits(source: string) {
  return source.length <= MAX_GRAPH && source.split(/\r\n|\r|\n/).length <= 250 && source.trim().length > 0;
}

export function diagramSize(width: number, height: number) {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 &&
    width <= 8192 && height <= 8192 && width * height <= 16_000_000;
}

export function mathFits(tex: string) {
  return tex.length <= MAX_TEX && tex.trim().length > 0 && !/\\(?:html\w*|href|url|includegraphics|def|gdef|edef|xdef|newcommand|renewcommand|providecommand|require|trust|global|class|cssId|style)\b/i.test(tex);
}
