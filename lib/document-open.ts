// T3 Code 64fe9a63 apps/web/src/editorPreferences.ts の利用可能な開き先を選ぶ仕組み。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { AppSettings } from "./types";
import editors from "./external-editors.json";
import { editorSupports, isExternalOpenPath } from "./file-link";
import { openPreviewWindow } from "./preview-window";
import { openFileInEditorWindow } from "./editor-window";
import { documentType } from "./documents/format";

// 候補のIDと表示名は同じ版の packages/contracts/src/editor.ts。場所は端末内で探す。
export type EditorId = keyof typeof editors;
export const editorIds = Object.keys(editors) as EditorId[];
export function isEditorId(value: unknown): value is EditorId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(editors, value);
}

export function editorName(editor: unknown) {
  return isEditorId(editor) ? editors[editor].label : "UNICREW";
}

export async function installedEditors(): Promise<EditorId[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  const ids = await invoke<unknown>("external_editors");
  if (!Array.isArray(ids)) throw Error("EXTERNAL_EDITOR");
  return editorIds.filter((id) => ids.includes(id));
}

export async function openPreferredEditor(file: string, editor: unknown) {
  if (!editorSupports(file) || /^https?:/i.test(file)) throw Error("EXTERNAL_EDITOR");
  if (editor === undefined) return openFileInEditorWindow(file);
  if (!isEditorId(editor)) throw Error("EXTERNAL_EDITOR");
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke<void>("open_in_external_editor", { editor, file });
}

export type OpenFrom = "chat" | "terminal" | "review";
export type OpenMode = NonNullable<AppSettings["fileOpenMode"]>;

export function fileOpenMode(value: unknown): OpenMode | undefined {
  return value === "preview" || value === "editor" || value === "system" ? value : undefined;
}

export function defaultAppSupports(file: string) {
  return /\.(txt|md|markdown|csv|tsv|pdf|docx|xlsx|pptx|epub|png|jpe?g|bmp|webp|gif|ico|avif|zip|mp3|mp4|wav|m4a|aac|flac|ogg|mov|webm|mkv|avi)$/i.test(file);
}

export function fileDestination(file: string, mode: unknown, from: OpenFrom): OpenMode {
  if (from === "review" || /^https?:/i.test(file)) return "preview";
  const choice = fileOpenMode(mode);
  if (choice === "system" && defaultAppSupports(file)) return "system";
  if (choice === "editor" && editorSupports(file)) return "editor";
  if (!choice && from === "terminal") {
    if (isExternalOpenPath(file)) return defaultAppSupports(file) && !/\.epub$/i.test(file) ? "system" : "preview";
    return "editor";
  }
  return "preview";
}

export async function openDefaultDocument(file: string) {
  if (!defaultAppSupports(file)) throw Error("DOCUMENT_OPEN");
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke<void>("open_saved_document", { file });
}

/** ファイルの一覧から開く。文章として読めない画像・資料・圧縮ファイル・音声・動画はプレビューに回す（SVG は文章なのでエディタ）。 */
export function openListedFile(file: string) {
  return documentType(file) && !/\.svg$/i.test(file) || /\.(mp3|mp4|wav|m4a|aac|flac|ogg|mov|webm|mkv|avi)$/i.test(file) ? openPreviewWindow({ file }) : openFileInEditorWindow(file);
}

// 確認・自動プレビュー経由では外部アプリやエディタを起動しない。
export async function openChosenFile(file: string, mode: unknown, from: OpenFrom, preferred?: EditorId) {
  if (/^https?:/i.test(file)) return openPreviewWindow({ url: file });
  switch (fileDestination(file, mode, from)) {
    case "system": return openDefaultDocument(file);
    case "editor": return mode === "editor" ? openPreferredEditor(file, preferred) : openFileInEditorWindow(file);
    case "preview": return openPreviewWindow({ file });
  }
}
