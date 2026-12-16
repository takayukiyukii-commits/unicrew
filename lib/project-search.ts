/**
 * T3 Code 64fe9a63 packages/contracts/src/project.ts と
 * apps/web/src/components/search/HighlightedSearchLine.tsx、ProjectContentSearchDialog.tsx の表示処理を移植。
 * Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
 */
export type ProjectQuery = { query: string; caseSensitive: boolean; wholeWord: boolean; useRegex: boolean };
export type MatchRange = { start: number; end: number };
export type ProjectMatch = {
  path: string;
  lineNumber: number;
  column: number;
  lineContent: string;
  matchRanges: MatchRange[];
};
export type ProjectMatches = {
  matches: ProjectMatch[];
  truncated: boolean;
  regexFallback: boolean;
  searched: number;
  skipped: number;
};

export function normalizeRanges(match: ProjectMatch): MatchRange[] {
  const ranges = match.matchRanges
    .filter((range) => Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end))
    .map((range) => ({
      start: Math.max(0, Math.min(match.lineContent.length, range.start)),
      end: Math.max(0, Math.min(match.lineContent.length, range.end)),
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start);

  const merged: MatchRange[] = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

export function matchParts(match: ProjectMatch) {
  const parts: Array<{ value: string; found: boolean }> = [];
  let cursor = 0;
  for (const { start, end } of normalizeRanges(match)) {
    if (start > cursor) parts.push({ value: match.lineContent.slice(cursor, start), found: false });
    parts.push({ value: match.lineContent.slice(start, end), found: true });
    cursor = end;
  }
  if (cursor < match.lineContent.length) parts.push({ value: match.lineContent.slice(cursor), found: false });
  return parts;
}

// パスは一覧が返した相対名だけ。文字列中の %20 などはファイル名のまま扱う。
export function projectMatchPath(folder: string, file: string) {
  if (!folder || !file || /[:\\\p{Cc}]/u.test(file) ||
      file.split("/").some((part) => !part || /[. ]$/u.test(part) || part.toLowerCase() === ".git")) return null;
  const separator = folder.includes("\\") ? "\\" : "/";
  return folder.replace(/[\\/]+$/u, "") + separator + file.split("/").join(separator);
}

export function selectionAfterKey(index: number, length: number, direction: -1 | 1) {
  return length ? (index + length + direction) % length : 0;
}

// T3 Code 同版の apps/web/src/components/search/ProjectContentSearchDialog.tsx から移植。
export function splitPath(path: string): { name: string; directory: string } {
  const separator = path.lastIndexOf("/");
  return separator === -1 ? { name: path, directory: "" }
    : { name: path.slice(separator + 1), directory: path.slice(0, separator) };
}

export function groupMatches(matches: readonly ProjectMatch[]) {
  const groups = new Map<string, Array<ProjectMatch & { resultIndex: number }>>();
  matches.forEach((match, resultIndex) => {
    const group = groups.get(match.path);
    const indexedMatch = { ...match, resultIndex };
    if (group) group.push(indexedMatch);
    else groups.set(match.path, [indexedMatch]);
  });
  return [...groups].map(([path, matches]) => ({ path, matches }));
}
