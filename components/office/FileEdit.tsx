"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { resolveFilePath } from "@/lib/file-link";
import { beginSave, dropEdit, editKey, getEdit, putEdit, saveErrorKey } from "@/lib/office/file-edits";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import { compareLines, displayRows, type DisplayRow, type ReviewRequest } from "@/lib/office/line-review";
import { eventKey, shortcutSystem } from "@/lib/shortcuts";
import { saveReviewText } from "@/lib/tauri";
import { forEdit, restoreText } from "@/lib/text-format";
import { showToast } from "@/lib/toast";
import FileCopyButton from "../FileCopyButton";
import { reviewStyle } from "../ReviewSettings";

const ROWS = 200;
const control = "rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium hover:bg-indigo-50 disabled:opacity-50";
const main = "rounded bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50";

/** 右の欄での小さな直し。original は読んだときの全文。保存は、その中身のままのときだけ書く。 */
export function FileEdit({ request, original, busy, colors, onDone }: {
  request: ReviewRequest;
  original: string;
  /** AI が作業中。止めずに知らせるだけ。 */
  busy?: boolean;
  colors?: Parameters<typeof reviewStyle>[0];
  /** 保存したか編集をやめた。呼ぶ側で読み直す。 */
  onDone: () => void;
}) {
  const { t } = useOfficeT();
  const key = editKey(request);
  const name = request.file.split(/[\\/]/).pop() || request.file;
  const [base, setBase] = useState(original);
  const [text, setText] = useState(() => getEdit(key)?.text ?? forEdit(original));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<OfficeKey | null>(null);
  // 編集を始めた後に変わっていた、いまのファイルの中身
  const [conflict, setConflict] = useState<string | null>(null);
  const lock = useRef(false);
  const alive = useRef(true);
  const field = useRef<HTMLTextAreaElement>(null);
  const changed = useMemo(() => text !== forEdit(base), [text, base]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => { if (conflict === null && !saving) field.current?.focus({ preventScroll: true }); }, [conflict, saving]);

  const rows = useMemo<DisplayRow[] | null>(() => {
    if (conflict === null) return null;
    try {
      return displayRows(compareLines(forEdit(conflict), text).rows, false);
    } catch { return null; } // 長すぎる文は差を出さず、選ぶボタンだけを出す
  }, [conflict, text]);

  const save = async (before: string) => {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    setError(null);
    setConflict(null);
    const end = beginSave();
    try {
      // いまのファイルが自分の編集と同じなら、書くものは無い（AI が先に同じ直しをしたときも）。
      const now = forEdit(before) === text ? null :
        await saveReviewText(request.workspace, request.file, before, restoreText(before, text));
      if (now === null || forEdit(now) === text) {
        if (getEdit(key)?.text === text) dropEdit(key);
        showToast(t("review.savedFile"));
        if (alive.current) onDone();
      } else if (alive.current) setConflict(now);
      else showToast(t("review.changedFile"), "error");
    } catch (cause) {
      console.warn("編集した文を保存できませんでした", cause);
      // 一覧に戻った後の失敗も、黙って終わらせない。書きかけは残っている。
      if (alive.current) setError(saveErrorKey(cause));
      else showToast(t(saveErrorKey(cause)), "error");
    } finally {
      end();
      lock.current = false;
      if (alive.current) setSaving(false);
    }
  };
  const overwrite = () => {
    if (conflict === null || lock.current) return;
    // 見せた中身を新しい元にする。その後にまた変わっていれば、もう一度この確認が出る。
    setBase(conflict);
    putEdit(request, conflict, text);
    void save(conflict);
  };
  const discard = () => { dropEdit(key); onDone(); };
  const stop = async () => {
    if (lock.current) return;
    if (changed) {
      const yes = await askUser(t("review.discardEdit", { name }), { ok: t("review.discardYes"), cancel: t("review.keepEdit") });
      if (!yes || !alive.current || lock.current || (getEdit(key)?.text ?? text) !== text) return;
    }
    discard();
  };

  return <div data-file-edit="" className="flex min-h-0 flex-1 flex-col" onKeyDown={(event) => {
    // 書いている途中の Esc で一覧に戻さない。
    if (event.key === "Escape") { event.stopPropagation(); return; }
    const system = shortcutSystem();
    if (eventKey(event.nativeEvent, system) !== (system === "mac" ? "Cmd+S" : "Ctrl+S")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && changed && conflict === null) void save(base);
  }}>
    <div className="max-h-[46%] shrink-0 space-y-1 overflow-auto border-b p-2">
      {conflict === null && <div className="flex flex-wrap items-center gap-1">
        <button type="button" className={main} disabled={!changed || saving} onClick={() => void save(base)}>
          {t(saving ? "review.savingFile" : "review.saveFile")}
        </button>
        <FileCopyButton file={request.file} workspace={request.workspace} content={() => restoreText(base, text)} disabled={saving} />
        <button type="button" className={control} disabled={saving} onClick={() => void stop()}>{t("review.stopEdit")}</button>
        {changed && !saving && <span role="status" className="text-amber-900">{t("review.unsavedFile")}</span>}
      </div>}
      {busy && <p role="status" className="text-slate-600">{t("review.editBusy")}</p>}
      {error && <p role="alert" className="text-amber-900">{t(error)}</p>}
      {conflict !== null && <div role="alert" className="space-y-1">
        <p className="font-semibold text-amber-900">{t("review.changedFile")}</p>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className={main} onClick={overwrite}>{t("review.overwriteFile")}</button>
          <button type="button" className={control} onClick={discard}>{t("review.takeFile")}</button>
          <button type="button" className={control} onClick={() => setConflict(null)}>{t("review.keepEdit")}</button>
          <FileCopyButton file={request.file} workspace={request.workspace} content={() => restoreText(base, text)} />
        </div>
      </div>}
    </div>
    {rows && <div className="min-h-0 flex-1 overflow-auto p-2" data-edit-conflict="">
      <p>{t("review.changedHint")}</p>
      <p className="my-1 flex flex-wrap gap-2">
        <span className={reviewStyle(colors, true) + " px-1"}>− {t("review.nowFile")}</span>
        <span className={reviewStyle(colors, false) + " px-1"}>+ {t("review.myEdit")}</span>
      </p>
      {rows.slice(0, ROWS).map((row, i) => "folded" in row || row.same ?
        <p key={i} className="whitespace-pre-wrap text-slate-600 [overflow-wrap:anywhere]">{"folded" in row ? "…" : "  " + row.after!.text}</p> :
        <div key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          {row.before && <p className={reviewStyle(colors, true)}>− {row.before.text}</p>}
          {row.after && <p className={reviewStyle(colors, false)}>+ {row.after.text}</p>}
        </div>)}
      {rows.length > ROWS && <p>…</p>}
    </div>}
    <textarea ref={field} hidden={conflict !== null} spellCheck={false} readOnly={saving}
      aria-label={t("review.editField", { name })} value={text}
      className="min-h-0 w-full flex-1 resize-none bg-white p-2 font-mono text-[13px] leading-5 text-slate-900 [tab-size:4]"
      onChange={(event) => {
        setText(event.target.value);
        putEdit(request, base, event.target.value);
      }} />
  </div>;
}
