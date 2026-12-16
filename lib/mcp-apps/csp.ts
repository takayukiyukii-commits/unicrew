// MCP の道具が返す画面の通信の制限（追補636）。T3 Code 64fe9a63 packages/shared/src/mcpApp.ts の方針づくりを移植し、
// 外のサイトとの通信を初めから止め、本人が認めたときだけ開く形に変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)

export interface AppDomains { connect: string[]; resource: string[] }

const DOMAIN = /^(https|wss):\/\/(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d{1,5})?$/i;
/** 国別の下の共通の段（co.jp など）。`*.co.jp` は、ほぼ全部のサイトを指してしまう。 */
const SHARED = new Set(["ac", "ad", "co", "com", "ed", "edu", "go", "gob", "gov", "gr", "lg", "mil", "ne", "net", "or", "org"]);

/** 画面が申し出た外の場所のうち、認めてよい形のものだけ。https と wss だけで、この PC や番号の住所は指せない。 */
export function allowedDomains(list: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    const m = DOMAIN.exec(raw);
    if (!m) continue;
    const host = m[3].toLowerCase();
    const labels = host.split(".");
    const last = labels[labels.length - 1];
    if (/^\d+$/.test(last) || last === "localhost" || last === "local" || last === "internal") continue;
    if (m[2] && labels.length === 2 && last.length === 2 && SHARED.has(labels[0])) continue;
    out.add(raw.toLowerCase());
  }
  return [...out];
}

/** 外側の紙と中の画面の両方に付ける。中の画面は外側の決まりも受け継ぐので、同じ文を使う。 */
export function appPolicy(open: AppDomains | null): string {
  const resource = open ? allowedDomains(open.resource).filter((d) => d.startsWith("https:")).join(" ") : "";
  const connect = open ? allowedDomains(open.connect).join(" ") : "";
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resource}`.trim(),
    `style-src 'unsafe-inline' ${resource}`.trim(),
    `img-src data: blob: ${resource}`.trim(),
    `font-src data: ${resource}`.trim(),
    `media-src data: blob: ${resource}`.trim(),
    `connect-src ${connect || "'none'"}`,
    // 中の画面が自分で外の場所へ移ることも、外側の紙のこの行が止める（2026-12-15 に WebView2 で実測）。
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}
