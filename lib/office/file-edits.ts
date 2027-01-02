/**
 * 右の欄で直している途中の文と、画像への保存前の書き込み。欄を閉じても会話を移っても残す。
 * 中身に鍵が入ることがあるので、ディスクや localStorage には書かない（アプリを終えると消える）。
 */
import type { Mark } from "../documents/annotation";
import { editorFileKey } from "../editor-window";
import { resolveFilePath } from "../file-link";
import { forEdit } from "../text-format";
import type { OfficeKey } from "./i18n";
import type { ReviewRequest } from "./line-review";

/** original は読んだときの全文（BOM と改行を含む）。text は編集欄の文。 */
export type FileEdit = { request: ReviewRequest; original: string; text: string };

/** saved は、最後に PNG で保存したときの書き込み。 */
export type ImageMarks = { marks: Mark[]; saved: Mark[] };

const edits = new Map<string, FileEdit>();
const images = new Map<string, ImageMarks & { request: ReviewRequest }>();
const listeners = new Set<() => void>();
let list: readonly { request: ReviewRequest }[] = [];
let saving = 0;

// 知らせるのは件数が変わったときだけ。1文字ごとに画面全体を描き直すと、日本語の入力が重くなる。
function changed() {
  list = [...edits.values(), ...images.values()];
  listeners.forEach((fn) => fn());
}

export const editKey = (request: ReviewRequest) => editorFileKey(resolveFilePath(request.file, request.workspace));
export const getEdit = (key: string) => edits.get(key);
export const pendingEdits = () => list;

export function putEdit(request: ReviewRequest, original: string, text: string) {
  const key = editKey(request);
  if (text === forEdit(original)) { dropEdit(key); return; }
  const now = edits.get(key);
  if (now) { Object.assign(now, { request, original, text }); return; }
  edits.set(key, { request, original, text });
  changed();
}

export function dropEdit(key: string) {
  if (edits.delete(key)) changed();
}

export const getMarks = (request: ReviewRequest): ImageMarks | undefined => images.get(editKey(request));

/** 画像への書き込みを控える。渡さなければ、控えを消す。 */
export function putMarks(request: ReviewRequest, marks?: ImageMarks) {
  const key = editKey(request);
  const had = images.has(key);
  if (marks) images.set(key, { request, ...marks });
  else images.delete(key);
  if (had !== !!marks) changed();
}

export function subscribeEdits(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** 書き込みの間はアプリを終わらせない。返した関数で終わりを伝える。 */
export function beginSave() {
  saving++;
  let open = true;
  return () => { if (open) { open = false; saving--; } };
}
export const savingEdits = () => saving > 0;

// 書きかけはこの画面の中にしか無い。欄を閉じた後も、F5 などの読み直しで黙って消さない。
if (typeof window !== "undefined") window.addEventListener("beforeunload", (event) => {
  if (!list.length && !saving) return;
  event.preventDefault();
  event.returnValue = "";
});

/** 保存できなかった理由（Rust の replace_text の符号）を、次にすることが分かる文にする。 */
export function saveErrorKey(error: unknown): OfficeKey {
  const code = String(error);
  if (code.includes("REVIEW_GONE")) return "review.goneFile";
  if (code.includes("REVIEW_BUSY")) return "review.busyFile";
  if (code.includes("REVIEW_READONLY")) return "review.readOnlyFile";
  if (code.includes("REVIEW_PARTIAL")) return "review.partialFile";
  if (code.includes("REVIEW_SIZE")) return "review.largeEdit";
  if (code.includes("REVIEW_BINARY")) return "review.binary";
  return "review.writeFailed";
}
