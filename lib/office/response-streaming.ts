// T3 Code 64fe9a63 apps/server/src/orchestration-v2/assistantStreaming.ts の段落と更新間隔の判定を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export type ResponseStreamingMode = "paragraph" | "turn";

// リスト内の囲みは任意の字下げで始められる。閉じる側は開いた位置から3文字深い所まで。
// 同じ行に閉じるバッククォートがあるときは行内のコードとして扱う。
const MARKDOWN_FENCE_PATTERN = /^([ \t]*)(`{3,}(?![^`\r\n]*`)|~{3,})/;
const LIST_MARKER_PATTERN = /[-*+]|\d{1,9}[.)]/y;
// CommonMark で空行に使えるのは空白とタブ。
const BLANK_LINE_PATTERN = /^[ \t]*$/;
// 途中まで届いたリスト記号は空白が続いてから判定する。
const LIST_ITEM_START_PATTERN = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;
const SECTION_TITLE_PATTERN = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|\*\*(?:[^*]|\*(?!\*))+\*\*:?$)/;
// 字下げのない見出しは空行が無くても段落や箇条書きを区切る。
const TOP_LEVEL_HEADING_PATTERN = /^#{1,6}(?:[ \t]|$)/;

// 書きかけの行を切り出さず、その場で項目の先頭を調べる。
const PARTIAL_LIST_ITEM_START_PATTERN = /[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t][ \t\r]*[^ \t\r]/y;

interface AssistantTextScan {
  readonly text: string;
  // この位置より前は読み取り済み。
  readonly lineStart: number;
  readonly openFence: {
    readonly marker: string;
    readonly indent: number;
    // リストの中の囲みは、その項目より浅い位置に戻ると閉じる。
    readonly minIndent: number;
  } | null;
  readonly boundary: number;
  readonly titleAwaitingContent: boolean;
}

const EMPTY_SCAN: AssistantTextScan = {
  text: "",
  lineStart: 0,
  openFence: null,
  boundary: -1,
  titleAwaitingContent: false,
};

function trimLineEnd(text: string, start: number, end: number): string {
  while (end > start) {
    const char = text.charCodeAt(end - 1);
    if (char !== 32 && char !== 9 && char !== 13) break;
    end--;
  }
  return text.slice(start, end);
}

// タブは4桁ごとの位置で数える。
function skipIndent(line: string, i: number, col: number): { i: number; col: number } {
  for (; i < line.length; i++) {
    const char = line.charCodeAt(i);
    if (char === 32) col++;
    else if (char === 9) col += 4 - (col % 4);
    else break;
  }
  return { i, col };
}

const leadingIndent = (line: string) => skipIndent(line, 0, 0).col;

// リストの印をたどり、本文の開始位置にある囲みを探す。
function matchListItemFence(line: string): { marker: string; indent: number } | null {
  let { i, col } = skipIndent(line, 0, 0);
  let matched = false;
  for (;;) {
    LIST_MARKER_PATTERN.lastIndex = i;
    const listMarker = LIST_MARKER_PATTERN.exec(line);
    if (!listMarker) break;
    const afterMarker = col + listMarker[0].length;
    ({ i, col } = skipIndent(line, i + listMarker[0].length, afterMarker));
    if (col === afterMarker || col - afterMarker > 4) return null;
    matched = true;
  }
  if (!matched) return null;
  const fence = MARKDOWN_FENCE_PATTERN.exec(line.slice(i));
  return fence ? { marker: fence[2]!, indent: col } : null;
}

// 長い返事を少しずつ受け取る際に、前回と共通の冒頭を読み飛ばす。
function extendsPrefix(text: string, prefix: string): boolean {
  if (prefix.length === 0) return true;
  if (text.length < prefix.length) return false;
  return text.length === prefix.length ? text === prefix : text.slice(0, prefix.length) === prefix;
}

// 以前の末尾に付け足されたときは、続きの行だけを調べる。
function advanceScan(previous: AssistantTextScan, text: string): AssistantTextScan {
  if (text === previous.text) return previous;
  const resumed = extendsPrefix(text, previous.text);
  let { openFence, boundary, lineStart, titleAwaitingContent } = resumed ? previous : EMPTY_SCAN;
  let searchFrom = resumed ? previous.text.length : 0;
  if (resumed && text.charCodeAt(searchFrom - 1) === 13 && text.charCodeAt(searchFrom) === 10) {
    if (boundary === lineStart) boundary++;
    lineStart = ++searchFrom;
  }
  let nextLf = text.indexOf("\n", searchFrom);
  let nextCr = text.indexOf("\r", searchFrom);
  for (;;) {
    let newline = nextLf === -1 ? nextCr : nextCr === -1 || nextLf < nextCr ? nextLf : nextCr;
    if (newline === -1) break;
    const line = trimLineEnd(text, lineStart, newline);
    if (text.charCodeAt(newline) === 13 && text.charCodeAt(newline + 1) === 10) newline++;
    if (
      openFence !== null &&
      openFence.minIndent > 0 &&
      line.length > 0 &&
      leadingIndent(line) < openFence.minIndent
    ) {
      openFence = null;
    }
    if (
      openFence === null &&
      lineStart > 0 &&
      !titleAwaitingContent &&
      LIST_ITEM_START_PATTERN.test(line)
    ) {
      boundary = lineStart;
    }
    const fenceMatch = MARKDOWN_FENCE_PATTERN.exec(line);
    const listFenceMatch = openFence === null && !fenceMatch ? matchListItemFence(line) : null;
    if (fenceMatch) {
      const prefix = fenceMatch[1]!;
      const indent = leadingIndent(prefix);
      const marker = fenceMatch[2]!;
      if (openFence === null) {
        openFence = { marker, indent, minIndent: 0 };
        titleAwaitingContent = false;
      } else if (
        marker[0] === openFence.marker[0] &&
        marker.length >= openFence.marker.length &&
        indent <= openFence.indent + 3 &&
        line.length === prefix.length + marker.length
      ) {
        // 囲みの終了行には言語の指定を置けない。
        openFence = null;
        boundary = newline + 1;
      }
    } else if (listFenceMatch) {
      openFence = {
        marker: listFenceMatch.marker,
        indent: listFenceMatch.indent,
        minIndent: listFenceMatch.indent,
      };
      titleAwaitingContent = false;
    } else if (openFence === null && BLANK_LINE_PATTERN.test(line) && lineStart > 0) {
      if (!titleAwaitingContent) {
        boundary = newline + 1;
      }
    } else if (openFence === null) {
      if (lineStart > 0 && !titleAwaitingContent && TOP_LEVEL_HEADING_PATTERN.test(line)) {
        boundary = lineStart;
      }
      titleAwaitingContent = SECTION_TITLE_PATTERN.test(line);
    }
    lineStart = newline + 1;
    searchFrom = lineStart;
    if (nextLf !== -1 && nextLf < searchFrom) nextLf = text.indexOf("\n", searchFrom);
    if (nextCr !== -1 && nextCr < searchFrom) nextCr = text.indexOf("\r", searchFrom);
  }
  return { text, lineStart, openFence, boundary, titleAwaitingContent };
}

// 最後の未確定行はここで調べ、次の読み取りには持ち越さない。
function readyBoundary(scan: AssistantTextScan): number {
  if (scan.openFence === null && scan.lineStart > 0 && !scan.titleAwaitingContent) {
    PARTIAL_LIST_ITEM_START_PATTERN.lastIndex = scan.lineStart;
    if (PARTIAL_LIST_ITEM_START_PATTERN.test(scan.text)) return scan.lineStart;
  }
  return scan.boundary;
}

const UPDATE_MS = 400;
const IDLE_MS = 800;

/** 合図は途中で切れることがある。宛先や確認文は、返答が確定してから専用の表示に渡す。 */
function beforeDirectives(raw: string) {
  const index = raw.search(/\[\[|［［/u);
  if (index >= 0) return raw.slice(0, index);
  return raw.endsWith("[") || raw.endsWith("［") ? raw.slice(0, -1) : raw;
}

/** 表示専用。元の返答と承認・記録・送信の処理には触れない。 */
export function makeParagraphPreview() {
  let scan = EMPTY_SCAN;
  let shown = "";
  let written = "";
  let at = Number.NEGATIVE_INFINITY;
  let next: ReturnType<typeof setTimeout> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const subscribers = new Set<() => void>();

  function deliver(text: string) {
    if (text === shown) return;
    shown = text;
    at = Date.now();
    for (const notify of subscribers) notify();
  }
  function scanReady() {
    next = undefined;
    scan = advanceScan(scan, written);
    const boundary = readyBoundary(scan);
    // 少し待って表示した文章を、次の段落に達するまでの間に短く戻さない。
    if (boundary > shown.length) deliver(written.slice(0, boundary));
  }
  function reset() {
    clearTimeout(next);
    clearTimeout(idle);
    next = idle = undefined;
    written = shown = "";
    at = Number.NEGATIVE_INFINITY;
    scan = EMPTY_SCAN;
  }

  return {
    snapshot: () => shown,
    subscribe(notify: () => void) {
      subscribers.add(notify);
      return () => {
        subscribers.delete(notify);
        if (subscribers.size === 0) reset();
      };
    },
    receive(raw: string) {
      const text = beforeDirectives(raw);
      if (written === text) return;
      if (!extendsPrefix(text, written)) {
        const clear = !extendsPrefix(text, shown);
        if (clear) deliver("");
        at = Number.NEGATIVE_INFINITY;
        clearTimeout(next);
        next = undefined;
      }
      written = text;
      clearTimeout(idle);
      if (next === undefined) {
        const delay = Math.min(UPDATE_MS, UPDATE_MS - (Date.now() - at));
        if (delay <= 0) scanReady();
        else next = setTimeout(scanReady, delay);
      }
      if (shown !== written) {
        idle = setTimeout(() => deliver(written), IDLE_MS);
      }
    },
  };
}
