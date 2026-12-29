// T3 Code 64fe9a63 の apps/web/src/components/Sidebar.tsx と CommandPaletteThreadItems.tsx（本文の一致を後から足し、当たった所を1行で見せる）を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { nameSearchKey } from "../display-names/store";
import { snippetOf } from "../search";
import { BOSS_PREFIX } from "./engine";
import { savedConversation } from "./store";
import type { Office } from "./types";

export interface BodyLine { text: string; key: string; at: number; id?: string; /** 担当の個別の指示の引用。別の端末には出さない */ quote?: true }
/** 当たった所の前後。hit だけを太くする。 */
export interface BodyHit { before: string; hit: string; after: string }
export interface SearchTarget {
  office: Office;
  /** 会話の更新時刻。変わらない間は、読んだ結果を使い回す。 */
  stamp: string;
}
export type BodyCache = Map<string, { stamp: string; lines: BodyLine[] | null }>;
export interface BodyResult { hits: Map<string, BodyHit>; unreadable: number }

/** 1文字では当たりが多すぎるので、本文は探さない。 */
export const MIN_BODY_QUERY = 2;
/** 打つ手が引っかからないよう、この時間を超えたら一度手を離す。件数では区切らない（手を離すたびに数 ms 待つので、会話が多いほど遅くなる）。 */
const SLICE_MS = 12;

const strings = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** あなたの依頼・AI の返事・質問だけを、新しい順に取り出す。読めない記録は null。許可・道具の記録・未送信の指示は扱わない。 */
export function bodyLines(raw: string | null | undefined, id: string): BodyLine[] | null {
  if (raw === null) return [];
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw);
    if (saved?.officeId !== id || !Array.isArray(saved.log)) return null;
    const unsent = new Set(strings(saved.pending).map((text) => text.startsWith(BOSS_PREFIX) ? text.slice(BOSS_PREFIX.length) : text));
    const rows: Omit<BodyLine, "key">[] = [];
    const add = (line: { text?: unknown; at?: unknown; id?: unknown; privateQuote?: unknown }) => {
      if (typeof line.text === "string" && line.text.trim()) rows.push({ text: line.text, at: typeof line.at === "number" ? line.at : 0,
        ...(typeof line.id === "string" ? { id: line.id } : {}), ...(line.privateQuote ? { quote: true as const } : {}) });
    };
    for (const line of saved.log) {
      if (!line || line.workOnly || !["boss", "lead", "question"].includes(line.kind) || (line.kind === "boss" && unsent.has(line.text))) continue;
      add(line);
    }
    // AI と直接話した分。渡された仕事・道具・知らせは除く。
    for (const lines of Object.values(saved.threads ?? {})) {
      if (Array.isArray(lines)) for (const line of lines) if (line?.role === "direct" || line?.role === "out") add(line);
    }
    return rows.map((row, i) => ({ row, i })).sort((a, b) => b.row.at - a.row.at || b.i - a.i)
      .map(({ row }) => ({ ...row, key: nameSearchKey(row.text) }));
  } catch {
    return null;
  }
}

/** そろえた文字列の位置を、元の文の位置に直す。濁点や半角カナは、前の字と組で数える。 */
function sourceRange(text: string, from: number, length: number) {
  let at = 0, key = 0, start = -1;
  for (const part of text.match(/[\s\S][\p{M}\uff9e\uff9f\u1160-\u11ff]*/gu) ?? []) {
    const next = key + nameSearchKey(part).length;
    if (start < 0 && next > from) start = at;
    at += part.length;
    key = next;
    if (key >= from + length) break;
  }
  return { start: Math.max(0, start), end: at };
}

/** いちばん新しい当たりを1つ。needle は nameSearchKey でそろえた言葉。 */
export function findBody(lines: BodyLine[], needle: string): BodyHit | null {
  for (const { text, key } of lines) {
    const found = key.indexOf(needle);
    if (found < 0) continue;
    const { start, end } = sourceRange(text, found, needle.length);
    const { snippet, hitStart } = snippetOf(text, start, end - start, 30);
    const length = text.slice(start, end).replace(/\s+/g, " ").length;
    return { before: snippet.slice(0, hitStart), hit: snippet.slice(hitStart, hitStart + length), after: snippet.slice(hitStart + length) };
  }
  return null;
}

/** 保存を少しずつ読んで探す。打ち直したら（signal）途中でやめ、そこまでの結果も渡さない。 */
export async function searchBodies({ targets, needle, cache, signal, progress, read = savedConversation,
  pause = () => new Promise<void>((done) => { setTimeout(done, 0); }) }: {
  targets: SearchTarget[]; needle: string; cache: BodyCache; signal: AbortSignal;
  progress?: (result: BodyResult) => void; read?: typeof savedConversation; pause?: () => Promise<void>;
}): Promise<BodyResult | null> {
  const hits = new Map<string, BodyHit>();
  let unreadable = 0, since = performance.now();
  const ids = new Set(targets.map(({ office }) => office.id));
  for (const id of Array.from(cache.keys())) if (!ids.has(id)) cache.delete(id);
  for (const { office, stamp } of targets) {
    if (performance.now() - since > SLICE_MS) {
      progress?.({ hits: new Map(hits), unreadable });
      await pause();
      if (signal.aborted) return null;
      since = performance.now();
    }
    let known = cache.get(office.id);
    if (known?.stamp !== stamp) {
      known = { stamp, lines: bodyLines(read(office), office.id) };
      cache.set(office.id, known);
    }
    const hit = known.lines && findBody(known.lines, needle);
    if (hit) hits.set(office.id, hit);
    if (!known.lines) unreadable++;
  }
  return signal.aborted ? null : { hits, unreadable };
}
