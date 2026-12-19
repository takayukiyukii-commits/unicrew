import { shareable } from "./office/shareable";

export function pageExcerpt(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { status, selector, text } = value as Record<string,unknown>;
  if (status !== "picked" || typeof selector !== "string" || selector.length > 1250 ||
      !/^body(?: > [a-z][a-z0-9-]{0,39}:nth-of-type\([1-9]\d{0,3}\)){1,18}$/.test(selector) ||
      typeof text !== "string" || (text !== "" && !shareable(text,1200))) return;
  return [selector, text].filter(Boolean).join("\n");
}
