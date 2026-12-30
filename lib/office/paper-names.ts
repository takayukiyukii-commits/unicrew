import { officeT } from "./i18n";

const around = (["ja", "en"] as const).map((locale) => officeT("attach.names", locale, { names: "\n" }).split("\n"));
/** スマホから付けた資料の名前（desk/papers.ts の paperNote）を外した、本人の文。 */
export function withoutPapers(text: string) {
  const at = text.lastIndexOf("\n\n"), last = text.slice(at + 2);
  return at >= 0 && around.some(([before, after]) => last.startsWith(before) && last.endsWith(after)) ? text.slice(0, at) : text;
}
