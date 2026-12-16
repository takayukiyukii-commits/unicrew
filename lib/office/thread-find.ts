/**
 * T3 Code 64fe9a63 packages/shared/src/{threadSearch,threadFindBlockTags}.ts と
 * apps/web/src/components/chat/threadFindHighlights.ts の検索と位置の対応を移植。
 * Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
 */
export const FIND_LIMIT = 1000;
const THREAD_FIND_TEXT_SELECTOR = "[data-user-card], [data-agent-body], [data-quote-text], [data-chat-searchable]";
const THREAD_FIND_IGNORE_SELECTOR = "button, textarea, select, input, [aria-hidden=true], [hidden], .unicrew-message-tools";

const THREAD_FIND_BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
]);

const foldCharacters = (text: string) =>
  text.replace(/ς/g, "σ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"');

function foldThreadSearchCase(text: string): string {
  const lowered = foldCharacters(text.toLowerCase());
  if (lowered.length === text.length) return lowered;

  let folded = "";
  for (const character of text) {
    const loweredCharacter = foldCharacters(character.toLowerCase()).replace("i\u0307", "i");
    folded += loweredCharacter.length === character.length ? loweredCharacter : character;
  }
  return folded;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function scanThreadSearchOccurrences(
  text: string,
  query: string,
  offsets?: number[],
  lengths?: number[],
): number {
  if (text.length === 0 || query.length === 0) return 0;

  const foldedText = foldThreadSearchCase(text);
  const foldedQuery = foldThreadSearchCase(query);
  const words = foldedQuery.split(/\s+/);
  if (words.length > 1) {
    let count = 0;
    // 空白で始まる言葉は、空白の並びの先頭からだけ探す。後読み (?<!…) は古い Mac で画面が動かなくなるので、直前の字も一緒に取る。
    const pattern = new RegExp((words[0] === "" ? "(^|\\S)" : "()") + words.map(escapeRegExp).join("\\s+"), "g");
    for (let match; (match = pattern.exec(foldedText)); ) {
      offsets?.push(match.index + match[1].length);
      lengths?.push(match[0].length - match[1].length);
      // 終わりの字は、次に見つかる物の「直前の字」にもなる。
      if (words[0] === "" && /\S$/.test(match[0])) pattern.lastIndex -= 1;
      count += 1;
      if (count > FIND_LIMIT) break;
    }
    return count;
  }

  let count = 0;
  let cursor = 0;
  while (cursor <= foldedText.length - foldedQuery.length) {
    const offset = foldedText.indexOf(foldedQuery, cursor);
    if (offset === -1) break;
    offsets?.push(offset);
    lengths?.push(foldedQuery.length);
    count += 1;
    if (count > FIND_LIMIT) break;
    cursor = offset + foldedQuery.length;
  }
  return count;
}

export function findThreadSearchOccurrences(
  text: string,
  query: string,
  lengths?: number[],
): number[] {
  const offsets: number[] = [];
  scanThreadSearchOccurrences(text, query, offsets, lengths);
  return offsets;
}

export interface ThreadFindRange {
  readonly rowId: string;
  readonly occurrence: number;
  readonly range: Range;
}

interface FindRunNode {
  readonly node: Node;
  readonly start: number;
  readonly end: number;
  /** The DOM offset of each character of the node's shown text, when the two differ in length. */
  readonly domOffsets: readonly number[] | null;
}

export interface FindRun {
  readonly text: string;
  readonly nodes: readonly FindRunNode[];
}

// 空白を畳む前の文字位置も保ち、強調やリンクの境界をまたいで探す。
const COLLAPSIBLE_SPACE = /[ \t\n\r\f]/;

const collapsesSpaces = (element: Element | null) =>
  element !== null && !/^(pre|pre-wrap|break-spaces)$/.test(getComputedStyle(element).whiteSpace);

function shownText(value: string, collapse: boolean, afterSpace: boolean) {
  let text = "";
  const domOffsets: number[] = [];
  let space = afterSpace;
  for (let index = 0; index < value.length; index++) {
    const domOffset = index;
    let char = value[index]!;
    if (char === "\r" && value[index + 1] === "\n") {
      index++;
      char = "\n";
    }
    if (collapse && COLLAPSIBLE_SPACE.test(char)) {
      if (space) continue;
      space = true;
      char = " ";
    } else {
      space = false;
      if (char === "\n") char = " ";
    }
    text += char;
    domOffsets.push(domOffset);
  }
  domOffsets.push(value.length);
  return { text, domOffsets: text.length === value.length ? null : domOffsets };
}

export function collectFindRuns(scope: Element, collapseSpaces = false): FindRun[] {
  const runs: FindRun[] = [];
  let text = "";
  let nodes: FindRunNode[] = [];
  const flush = () => {
    if (nodes.length > 0) runs.push({ text, nodes });
    text = "";
    nodes = [];
  };
  const visit = (node: Node, inPre = false) => {
    const element = node.nodeType === 1 ? (node as Element) : null;
    if (element?.matches("svg")) return;
    if (element?.matches(`${THREAD_FIND_IGNORE_SELECTOR}, [role="toolbar"], .sr-only`)) {
      flush();
      return;
    }
    const tag = element?.tagName.toLowerCase() ?? "";
    const block = THREAD_FIND_BLOCK_TAGS.has(tag);
    if (block) flush();
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? "";
      const start = text.length;
      const afterSpace = text.endsWith(" ");
      const collapse =
        collapseSpaces &&
        !inPre &&
        (/[\t\r\f]|[ \n]{2}/.test(value) ||
          (afterSpace && COLLAPSIBLE_SPACE.test(value[0] ?? ""))) &&
        collapsesSpaces(node.parentElement);
      if (inPre || (!collapse && !value.includes("\r\n"))) {
        text += inPre ? value : value.replace(/\n/g, " ");
        nodes.push({ node, start, end: text.length, domOffsets: null });
      } else {
        const shown = shownText(value, collapse, afterSpace);
        text += shown.text;
        nodes.push({ node, start, end: text.length, domOffsets: shown.domOffsets });
      }
    }
    for (const child of node.childNodes) visit(child, inPre || tag === "pre");
    if (block) flush();
  };
  visit(scope);
  flush();
  return runs;
}

// 検索結果を元の文字の範囲に戻す。本文の書き換えは不要。
export function findRunRange(run: FindRun, offset: number, length: number): Range | null {
  const { nodes } = run;
  const nodeAt = (position: number, from: number, inclusive: boolean) => {
    let low = from;
    let high = nodes.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const { end } = nodes[mid]!;
      if (inclusive ? end >= position : end > position) high = mid;
      else low = mid + 1;
    }
    return low;
  };
  const startIndex = nodeAt(offset, 0, false);
  const start = nodes[startIndex];
  const end = nodes[nodeAt(offset + length, startIndex, true)];
  if (!start || !end) return null;
  const domOffset = (entry: FindRunNode, position: number) =>
    entry.domOffsets?.[position - entry.start] ?? position - entry.start;
  const range = start.node.ownerDocument!.createRange();
  range.setStart(start.node, domOffset(start, offset));
  range.setEnd(end.node, domOffset(end, offset + length));
  return range;
}

export function collectThreadFindRanges(container: HTMLElement, query: string): ThreadFindRange[] {
  if (query.length === 0) return [];

  const ranges: ThreadFindRange[] = [];
  const occurrenceByRowId = new Map<string, number>();

  for (const scope of container.querySelectorAll(THREAD_FIND_TEXT_SELECTOR)) {
    if (scope.parentElement?.closest(THREAD_FIND_TEXT_SELECTOR)) continue;
    const rowId = scope.closest("[data-timeline-row]")?.getAttribute("data-timeline-row") ?? "live";
    if (!rowId) continue;
    for (const run of collectFindRuns(scope, true)) {
      const lengths: number[] = [];
      const offsets = findThreadSearchOccurrences(run.text, query, lengths);
      for (const [index, offset] of offsets.entries()) {
        const range = findRunRange(run, offset, lengths[index]!);
        if (!range) continue;
        const occurrence = occurrenceByRowId.get(rowId) ?? 0;
        ranges.push({ rowId, occurrence, range });
        occurrenceByRowId.set(rowId, occurrence + 1);
        if (ranges.length > FIND_LIMIT) return ranges;
      }
    }
  }
  return ranges;
}

export function nextMatch(index: number, count: number, step: -1 | 1) {
  if (count < 1) return -1;
  return (Math.min(count - 1, Math.max(index, 0)) + count + step) % count;
}

export function keepMatch(rows: readonly Pick<ThreadFindRange, "rowId" | "occurrence">[],
  current: Pick<ThreadFindRange, "rowId" | "occurrence"> | undefined, index: number) {
  if (!rows.length) return -1;
  const same = current ? rows.findIndex((m) => m.rowId === current.rowId && m.occurrence === current.occurrence) : -1;
  return same < 0 ? Math.max(0, Math.min(rows.length - 1, index)) : same;
}

export const FIND_OPEN = "unicrew:find-in-conversation";
export const FIND_MOVE = "unicrew:find-match";

// 並べて読んでいるときは、操作中の欄に限って開く。本文を選択した時だけその語を引き継ぐ。
export function openThreadFind(owner: Document = document) {
  const view = owner.defaultView ?? window;
  const rows = Array.from(owner.querySelectorAll<HTMLElement>(".crew-main [data-chat-log]"))
    .filter((log) => log.clientHeight && !log.closest("[inert]"));
  if (!rows.length) return false;
  const focus = owner.activeElement;
  const selected = view.getSelection();
  const fromSelection = selected && !selected.isCollapsed &&
    rows.find((log) => log.contains(selected.anchorNode) && log.contains(selected.focusNode));
  const log = rows.find((node) => node.contains(focus) ||
    (node.previousElementSibling?.matches("[data-chat-find]") && node.previousElementSibling.contains(focus)))
    ?? (fromSelection || rows.find((node) => !node.closest(".unicrew-companion")) || rows[0]);
  const text = fromSelection === log ? selected?.toString().trim().slice(0, 256) : "";
  view.dispatchEvent(new CustomEvent(FIND_OPEN, { detail: { log, text, focus } }));
  return true;
}
