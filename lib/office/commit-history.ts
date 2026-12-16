import { readRelated, type RelatedRepository } from "../project-repositories";
import { foldSearchText } from "../fold-search";
import type { ReviewRequest } from "./line-review";

export interface CommitSource { workspace: string; branch: string; head: string; related?: RelatedRepository }
export interface CommitRow { id: string; title: string; date?: string }
export interface CommitPage { commits: CommitRow[]; more: boolean; base: string | null }
export interface CommitFile { file: string; state: "A" | "M" | "D" | "T"; readable: boolean }
export interface CommitFiles { parent: string | null; merge: boolean; files: CommitFile[]; truncated: boolean }

export function matchesCommit(row: CommitRow, text: string) {
  const haystack = foldSearchText([row.id, row.title, row.date?.slice(0, 10)].join(" "));
  return foldSearchText(text).split(/\s+/).every((word) => haystack.includes(word));
}

export function savedComparison(source: CommitSource, commit: string, item: CommitFile, label: string): ReviewRequest | null {
  if (!item.readable || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return null;
  return { ...source, file: item.file, comparison: "commit", commit, label };
}

export async function commitPage(source: CommitSource, offset: number, against: string | null, expected: string | null) {
  const { invoke } = await import("@tauri-apps/api/core");
  const { related, ...position } = source;
  return readRelated(related, source.workspace, () => invoke<CommitPage>("commit_page", { source: position, offset, against, expected }));
}

export async function commitFiles(source: CommitSource, commit: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  const { related, ...position } = source;
  return readRelated(related, source.workspace, () => invoke<CommitFiles>("commit_files", { source: position, commit }));
}
