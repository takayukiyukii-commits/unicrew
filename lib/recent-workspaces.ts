import { findHiddenChars } from "./hidden-chars";
import { preferenceKey } from "./project-preferences";

export const savedFoldersKey = "unicrew.recent-workspaces.v1";
const updated = "unicrew:recent-workspaces";

export interface FolderOption { path: string; claude: boolean; codex: boolean }
export interface Suggestions { folders: FolderOption[]; partial: boolean }

function folderId(value: unknown) {
  if (typeof value !== "string" || value.length > 4096 || value.startsWith("\\\\") || findHiddenChars(value).length) return null;
  return preferenceKey(value);
}

export function folderSuggestions(data: unknown): Suggestions {
  if (!data || typeof data !== "object") throw Error("FOLDERS_READ");
  const { folders, partial } = data as Suggestions;
  if (typeof partial !== "boolean" || !Array.isArray(folders) || folders.length > 50) throw Error("FOLDERS_READ");
  const found = new Map<string, FolderOption>();
  for (const item of folders) {
    const id = folderId(item?.path);
    if (!id || typeof item.claude !== "boolean" || typeof item.codex !== "boolean" || !(item.claude || item.codex)) continue;
    const prev = found.get(id);
    found.set(id, { path: prev?.path ?? item.path, claude: item.claude || !!prev?.claude, codex: item.codex || !!prev?.codex });
  }
  return { folders: Array.from(found.values()), partial };
}

export function savedFoldersRaw() {
  try { return localStorage.getItem(savedFoldersKey); }
  catch { return undefined; }
}

export function savedFolders(raw: string | null | undefined) {
  if (raw === null) return [];
  if (!raw) return null;
  try {
    const folders: unknown = JSON.parse(raw);
    if (!Array.isArray(folders) || folders.length > 50 || !folders.every(folderId)) return null;
    if (new Set(folders.map(folderId)).size !== folders.length) return null;
    return folders as string[];
  } catch { return null; }
}

export function watchFolders(refresh: () => void) {
  const storage = (e: StorageEvent) => { if (!e.key || e.key === savedFoldersKey) refresh(); };
  window.addEventListener("storage", storage);
  window.addEventListener(updated, refresh);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(updated, refresh);
  };
}

/** 取込先に残すのは本人が選んだフォルダのパスだけ。AI・会話・権限を関連付けない。 */
export function changeFolders(previous: string | null | undefined, path: string, add: boolean) {
  const list = savedFolders(previous);
  const id = folderId(path);
  if (!id || !list) return "invalid";
  if (savedFoldersRaw() !== previous) return "conflict";
  const others = list.filter((p) => folderId(p) !== id);
  if (add && others.length >= 50) return "limit";
  const next = add ? [path, ...others] : others;
  try {
    if (next.length) localStorage.setItem(savedFoldersKey, JSON.stringify(next));
    else localStorage.removeItem(savedFoldersKey);
  } catch { return "failed"; }
  window.dispatchEvent(new Event(updated));
  return add ? "added" : "removed";
}
