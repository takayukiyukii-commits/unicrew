import { displaySlots, displayText } from "./bindings";
import { nameCatalog, type DisplayNames, type NameId, type NameLocale } from "./catalog";
import { nameSearchKey } from "./store";

// 「会話」を変えるときは、「過去の会話」などのうち個別に指定していないものにも反映する。
const primary = new Map<NameId, string>();
for (const [key, slots] of displaySlots) {
  for (const slot of slots) if (!slot.text && !primary.has(slot.id)) primary.set(slot.id, key);
}

export function currentLabel(id: NameId, lang: NameLocale, names: DisplayNames) {
  if (names[id]) return names[id];
  const original = nameCatalog.get(id)![lang];
  const key = primary.get(id);
  return key ? displayText(key, original, lang, names) : original;
}

export function matchesName(id: NameId, lang: NameLocale, names: DisplayNames, query: string) {
  const entry = nameCatalog.get(id)!;
  const needle = nameSearchKey(query);
  return !needle || [entry.ja, entry.en, currentLabel(id, lang, names), ...entry.aliases]
    .some((word) => nameSearchKey(word).includes(needle));
}

// 操作や検索結果の識別には使わず、検索対象だけを増やす。名称変更の前後と日英の両方で探せる。
export function labelKeywords(key: string, sets: Readonly<Record<NameLocale, DisplayNames>>) {
  const words = new Set<string>();
  for (const { id } of displaySlots.get(key) ?? []) {
    const term = nameCatalog.get(id)!;
    for (const word of [term.ja, term.en, ...term.aliases, sets.ja[id], sets.en[id]]) {
      if (word) words.add(word);
    }
  }
  return [...words];
}
