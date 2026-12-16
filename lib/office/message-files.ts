import type { BossMessage, Delivery } from "./types";

function mentions(text: string, name: string) {
  // 別の名前の一部分や、別フォルダを指すパスでは開かない。
  const word = /[\p{L}\p{N}_./\\-]/u;
  for (let pos = text.indexOf(name); pos !== -1; pos = text.indexOf(name, pos + name.length)) {
    if (!word.test(text[pos - 1] ?? "") && !word.test(text[pos + name.length] ?? "")) return true;
  }
  return false;
}

/** 本文から開く場所を作らず、依頼後に実際に納品されたファイルだけを引き当てる。 */
export function messageFiles(log: BossMessage[], deliveries: Delivery[]) {
  const result = new Map<string, Delivery[]>();
  let start = 0;
  for (const m of log) {
    if (m.kind === "boss") start = m.at;
    if (m.kind !== "lead" || m.workOnly || !m.text) continue;
    const unique = new Map<string, Delivery | null>();
    for (const d of deliveries) {
      const { name, target, kind } = d.artifact;
      if (!(d.at >= start && d.at <= m.at) || kind === "web" || typeof name !== "string" || !name ||
          typeof target !== "string" || !/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(target) ||
          target.split(/[\\/]/).at(-1) !== name) continue;
      const prev = unique.get(name);
      if (prev === undefined) unique.set(name, d);
      else if (prev?.artifact.target !== target) unique.set(name, null);
    }
    const files = [...unique.values()].filter((d): d is Delivery => !!d && mentions(m.text, d.artifact.name));
    if (files.length) result.set(m.id, files);
  }
  return result;
}
