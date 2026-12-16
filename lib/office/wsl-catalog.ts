import type { ModelCatalog } from "./model-options";

/**
 * WSL の Codex のモデル一覧。読むたびに止まっている WSL を起こす（実測26〜50秒）ので、
 * アプリを開いている間は場所ごとに使い回す。送る直前には Rust 側が Codex の版を確かめる。
 * この PC の一覧はすぐ読めるので、ここには入れない。
 */
const kept = new Map<string, ModelCatalog>();
const watchers = new Set<() => void>();
let round = 0;
const tell = () => { for (const refresh of [...watchers]) refresh(); };

export const keptCatalog = (place: string | undefined) => place === undefined ? undefined : kept.get(place);

/** 読み始めた後に「読み直す」ことになった結果は、古いので残さない。 */
export function keepCatalog(place: string, catalog: ModelCatalog, startedAt: number) {
  if (startedAt !== round) return;
  kept.set(place, catalog);
  tell();
}

/** 次に要るときに読み直す。「もう一度確認」を押したとき・モデルが無いと断られたときに呼ぶ。この PC の Codex を更新しても、WSL の中は変わらない。 */
export function forgetWslCatalogs() {
  kept.clear();
  round++;
  tell();
}

/** 読み直すたびに進む番号。 */
export const catalogRound = () => round;

export function watchWslCatalogs(refresh: () => void) {
  watchers.add(refresh);
  return () => { watchers.delete(refresh); };
}
