"use client";

/**
 * 1行の知らせ（前からの呼び方のまま使える入口）。
 *
 * 2026-12-13（計画 4.13）から、中身は lib/notices.ts の知らせに載せ替えた。
 * 見出し・ボタン・×・積み重ね・「見えている間だけ時間を数える」は notices 側が持つ。
 * React ツリーの外（xterm のリンクのコールバックなど）からも呼べるのは前と同じ。
 */
import { notify } from "./notices";

export function showToast(message: string, kind: "info" | "error" = "info"): void {
  notify({ kind, body: message });
}
