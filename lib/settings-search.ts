/**
 * 設定を探す（2026-12-13 段1・設定の計画 順5）。
 * 名前の完全一致 ＞ 前方一致 ＞ 言い換え・見出しの複数語一致 ＞ 部分一致 の順に並べる。
 * かな・カナ・全角半角・大文字小文字をそろえてから比べる。
 * 🚨 探すだけ。見つけた設定をオンにしない。
 */
import { PROVIDER_TARGETS, SETTINGS, type SettingDef } from "./settings-registry";

/** 比べる前にそろえる：NFKC（全角英数→半角・半角カナ→全角）→ 小文字 → カタカナをひらがな → 空白を消す */
export function normalizeForSearch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, "");
}

const providerWord = (s: string) => normalizeForSearch(s).replace(/-/g, "");
const destinations = PROVIDER_TARGETS.map(({ id, group, words }) => ({
  id, group, names: words.map(providerWord),
}));

const providerNames = destinations.flatMap(({ names }) => names).sort((a, b) => b.length - a.length);

/** 複数の AI が該当しても、同じ欄に並んでいれば先頭の行へ案内する（残りもその欄に見える）。欄が分かれるなら決めない。 */
function destinationOf(found: typeof destinations) {
  return found.every(({ group }) => group === found[0].group) ? found[0] : undefined;
}

export function providerDestination(query: string) {
  const q = providerWord(query);
  if (q.length < 2) return;
  // Codex は公式版、「Codex A」の途中からは追加版。複数の AI が該当する場合は一覧に留まる。
  const exact = destinations.filter(({ names }) => names.includes(q));
  if (exact.length) return destinationOf(exact);
  const prefixes = destinations.filter(({ names }) => names.some((name) => name.startsWith(q)));
  if (prefixes.length) return destinationOf(prefixes);
  // 文中では各位置から最も長い名前だけを拾う。別の場所にも名前が出てきたら決め打ちしない。
  let found: ReturnType<typeof destinationOf>;
  for (let i = 0; i < q.length; i++) {
    const name = providerNames.find((item) => q.startsWith(item, i));
    if (!name) continue;
    const hit = destinationOf(destinations.filter(({ names }) => names.includes(name)));
    if (found && found !== hit) return;
    found = hit;
    i += name.length - 1;
  }
  return found;
}

export interface SettingHit {
  def: SettingDef;
  /** 4 完全一致／3 前方一致／2 言い換え・見出しの複数語一致／1 部分一致 */
  score: number;
}

// 見出しの順位と欄をまたぐ全語一致は T3 Code の settingsSearch.ts を日本語向けに調整。
// https://github.com/pingdotgg/t3code/blob/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff/apps/web/src/components/settings/settingsSearch.ts
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
function titleMatchRank(title: string, query: string, tokens: readonly string[]): number {
  if (title === query) return 4;
  if (title.startsWith(query)) return 3;
  if (tokens.length > 1 && tokens.every((token) => title.includes(token))) return 2;
  return title.includes(query) ? 1 : 0;
}

/**
 * @param labels 名前の訳（今の言語と、もう一方の言語の両方を渡すと英語でも日本語でも届く）
 */
export function searchSettings(
  query: string,
  labels: (def: SettingDef) => readonly string[],
  settings: readonly SettingDef[] = SETTINGS,
): SettingHit[] {
  const tokens = query.split(/\s+/u).map(normalizeForSearch).filter(Boolean);
  if (!tokens.length) return [];
  const q = tokens.join("");
  const hits: SettingHit[] = [];
  const fallback: SettingHit[] = [];
  settings.forEach((def) => {
    if (def.retiring || def.notInSettingsScreen) return;
    const names = labels(def).map(normalizeForSearch).filter(Boolean);
    const words = def.keywords.map(normalizeForSearch).filter(Boolean);
    const fields = [...names, ...words];
    const matches = (token: string) => fields.some((field) => field.includes(token));
    const score = Math.max(
      ...names.map((name) => titleMatchRank(name, q, tokens)),
      words.some((word) => word.startsWith(q)) ? 2 : 0,
      tokens.every(matches) ? 1 : 0,
    );
    if (score > 0) hits.push({ def, score });
    // 「Codex ACP を導入」などの文でも探せるようにする。全語で見つかれば、
    // 「アップデートを確認」の「確認」だけに反応した別の設定を混ぜない。
    else if (!hits.length && tokens.every((token) =>
      matches(token) || words.some((word) => word.length >= 2 && token.includes(word))
    )) fallback.push({ def, score: 1 });
  });
  // 同点は台帳の順（左の一覧の順）を保つ
  return (hits.length ? hits : fallback)
    .map((h, i) => ({ h, i }))
    .sort((a, b) => b.h.score - a.h.score || a.i - b.i)
    .map((x) => x.h);
}
