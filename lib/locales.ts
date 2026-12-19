/**
 * 言語の名簿と、最初に出す言語の決め方（2026-12-13 段1・設定の計画 5.3）。
 *
 * - 名簿は11言語（設定の計画 5.3 の表）。🚨 選べるのは訳がある言語だけ（今は ja・en）。
 *   訳の無い言語を選ばせると英語が出る＝うそになるので、選択肢に出さない。
 *   訳を足したら available を true にするだけで選べるようになる（仕組みは11言語のまま）
 * - 最初に出す言語の決め方（Codex の見直し R3 で順番を固定）：
 *   1. 保存（unicrew.locale）→ 2. 古い鍵（unicrew.addons.locale）
 *   → 3. 今まで使っている人なら、今までどおり OS から推す → 4. 新しく使う人は英語
 */

export type RosterCode = "en" | "de" | "es" | "fr" | "ja" | "ko" | "pl" | "pt-BR" | "ru" | "sv" | "zh";

export interface RosterEntry {
  code: RosterCode;
  /** その言語自身での名前（訳さない） */
  nativeName: string;
  /** 英語での名前（言語の画面の見出しを英語で出すとき添える） */
  englishName: string;
  /** 訳があるか（選べるか） */
  available: boolean;
}

export const LOCALE_ROSTER: readonly RosterEntry[] = [
  { code: "en", nativeName: "English", englishName: "English", available: true },
  { code: "de", nativeName: "Deutsch", englishName: "German", available: false },
  { code: "es", nativeName: "Español", englishName: "Spanish", available: false },
  { code: "fr", nativeName: "Français", englishName: "French", available: false },
  { code: "ja", nativeName: "日本語", englishName: "Japanese", available: true },
  { code: "ko", nativeName: "한국어", englishName: "Korean", available: false },
  { code: "pl", nativeName: "Polski", englishName: "Polish", available: false },
  { code: "pt-BR", nativeName: "Português (Brasil)", englishName: "Portuguese (Brazil)", available: false },
  { code: "ru", nativeName: "Русский", englishName: "Russian", available: false },
  { code: "sv", nativeName: "Svenska", englishName: "Swedish", available: false },
  { code: "zh", nativeName: "中文", englishName: "Chinese", available: false },
];

/** 今の画面で使える言語（i18n.ts の Locale と同じ）。 */
export type AvailableLocale = "ja" | "en";

/** OS の言語（ja-JP・pt-PT・zh-TW など）を名簿のコードに寄せる。名簿に無ければ null。 */
export function rosterCodeFromOs(osLang: string | null | undefined): RosterCode | null {
  const l = (osLang ?? "").toLowerCase();
  if (!l) return null;
  if (l.startsWith("pt")) return "pt-BR"; // pt-PT もブラジルに寄せる（名前に「Brasil」が出るので分かる）
  if (l.startsWith("zh")) return "zh";
  const base = l.split(/[-_]/)[0];
  return (LOCALE_ROSTER.find((e) => e.code === base)?.code as RosterCode | undefined) ?? null;
}

/** 選べる言語を、OS の言語を先頭にして並べる。 */
export function selectableLocales(osLang: string | null | undefined): RosterEntry[] {
  const list = LOCALE_ROSTER.filter((e) => e.available);
  const os = rosterCodeFromOs(osLang);
  const i = list.findIndex((e) => e.code === os);
  if (i <= 0) return list;
  return [list[i], ...list.slice(0, i), ...list.slice(i + 1)];
}

/** 今まで使っている人だと分かる保存の鍵（どれか1つでもあれば、今まで使っている人）。 */
export const EXISTING_USER_KEYS = [
  "unicrew.settings.v2",
  "unicrew.threads.v2",
  "unicrew.walkthroughDone",
  "unicrew.terminal.layout.v1",
  "unicrew.lastSeenVersion",
  "unicrew.routines.v1",
  "unicrew.routines.v2",
  "unicrew.routines.guarded.v1",
] as const;

/** 今までの OS からの推し方（i18n.ts の detectOsLocale と同じ。今まで使っている人の見え方を変えない）。 */
export function legacyOsGuess(osLang: string | null | undefined): AvailableLocale {
  const lang = (osLang ?? "").toLowerCase();
  if (lang.startsWith("ja")) return "ja";
  if (lang.startsWith("en")) return "en";
  if (/^(de|fr|es|it|pt|nl|sv|no|da|fi|pl|cs|tr|hu|ro|el|id|ms|vi)/.test(lang)) return "en";
  return "ja";
}

export interface LocaleInputs {
  stored: string | null;
  legacy: string | null;
  isExistingUser: boolean;
  osLang: string | null | undefined;
}

function asAvailable(v: string | null): AvailableLocale | null {
  return v === "ja" || v === "en" ? v : null;
}

/** 最初に出す言語を決める（純粋な関数。保存はしない）。 */
export function resolveInitialLocale(i: LocaleInputs): AvailableLocale {
  return asAvailable(i.stored) ?? asAvailable(i.legacy) ?? (i.isExistingUser ? legacyOsGuess(i.osLang) : "en");
}

/** localStorage の鍵の有無から、今まで使っている人かを見る。 */
export function detectExistingUser(has: (key: string) => boolean): boolean {
  return EXISTING_USER_KEYS.some((k) => {
    try {
      return has(k);
    } catch {
      return false;
    }
  });
}
