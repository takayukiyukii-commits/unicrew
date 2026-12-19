/**
 * What's New ページの表示判定。
 *
 * - `package.json` の version を `process.env.NEXT_PUBLIC_UNICREW_VERSION` 経由で受ける
 *   （next.config.ts が package.json から埋める。無ければ下の fallback 定数）
 * - fallback 定数は `scripts/verify_version_sync.py` が package.json と一致を検査する（出荷前ゲート）。
 *   2026-09-03 の実測＝この定数が 0.3.2 で止まり、0.3.3〜0.3.7 の告知が一度も出ていなかった
 * - `unicrew.lastSeenVersion` localStorage と比較
 * - 既知の公開バージョン未満からの初回起動（バージョン記録なし）では出さない
 *   （古い localStorage を壊さないため）
 */

import { compare as compareVersions } from "./semver-mini";

/** ビルド時に NEXT_PUBLIC_UNICREW_VERSION が無いときの fallback。package.json と同じ値にする（機械検査あり）。 */
const UNICREW_VERSION_FALLBACK = "0.10.1";

/**
 * 表示中バージョン。正本は package.json（next.config.ts が NEXT_PUBLIC_UNICREW_VERSION に埋める）。
 * `public/whatsnew/{version}.md` と一致させる。
 */
export const UNICREW_VERSION: string = process.env.NEXT_PUBLIC_UNICREW_VERSION || UNICREW_VERSION_FALLBACK;

const STORAGE_KEY = "unicrew.lastSeenVersion";

/**
 * What's New を出すべきか判定。
 *
 * @returns true なら出す。false ならスキップ。
 */
export function shouldShowWhatsNew(): boolean {
  if (typeof window === "undefined") return false;
  const seen = localStorage.getItem(STORAGE_KEY);
  if (!seen) {
    // 前から使っている人（初回の案内を済ませている）には、記録が無くても出す（更新してすぐの人が、変更の案内を見逃さないように）
    if (localStorage.getItem("unicrew.walkthroughDone")) return true;
    // 初回起動: 記録だけ残して What's New は出さない
    localStorage.setItem(STORAGE_KEY, UNICREW_VERSION);
    return false;
  }
  return compareVersions(seen, UNICREW_VERSION) < 0;
}

/** 表示完了。次回以降は出さない。 */
export function markWhatsNewSeen(version: string = UNICREW_VERSION): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(STORAGE_KEY, version);
}

/** 初めて使う人：いまの版を「見た」ことにしておく（初回の案内を終えた次の起動で、同じ版のお知らせを出さない）。 */
export function markFirstRunSeen(): void {
  if (typeof window === "undefined") return;
  if (!localStorage.getItem(STORAGE_KEY)) localStorage.setItem(STORAGE_KEY, UNICREW_VERSION);
}

/** Palette / Help から強制再表示する用 */
export function resetWhatsNew(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(STORAGE_KEY);
}

/**
 * What's New の Markdown を取得。
 * 静的アセット `public/whatsnew/{version}.md` を fetch する。
 *
 * 配布版（output: export）でも同じパスで配信される。
 */
export async function fetchWhatsNew(version: string = UNICREW_VERSION, locale = "ja"): Promise<string | null> {
  try {
    const suffix = locale === "en" ? ".en" : "";
    const res = await fetch(`/whatsnew/${version}${suffix}.md`, { cache: "no-cache" });
    if (suffix && res.status === 404) return fetchWhatsNew(version, "ja");
    if (!res.ok) {
      console.warn("更新の案内を読み込めませんでした", res.status);
      return null;
    }
    return (await res.text()).trim() || null;
  } catch {
    console.warn("更新の案内を取得できませんでした");
    return null;
  }
}
