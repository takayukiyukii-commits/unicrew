"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "@/lib/i18n";
import { validTitle } from "@/lib/office/thread-title";
import { control, field } from "./TopicDialog";

/** 開いていない会話の題名も、本文を読み込んだり AI に渡したりせずに変える。 */
export function ListTitleDialog({ initial, label, note, reset, close, save }: {
  /** 入力欄に最初に入れる名前（変えずに保存はできない） */
  initial: string;
  /** 見出しと入力欄の名前（無ければ「題名を変更」） */
  label?: string;
  /** 入力欄の下に足す説明 */
  note?: string;
  /** 本人が付けた名前を外して元に戻すボタンの文字。渡したときだけ出す（保存には空の名前を渡す） */
  reset?: string;
  close: () => void;
  save: (name: string) => Promise<boolean> | boolean;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(initial);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector("input")?.select();
    return () => el.close();
  }, []);
  const valid = validTitle(name);
  const title = label ?? t("sidebar.renameThread");
  const submit = async (value: string) => {
    if (saving) return;
    setSaving(true);
    try {
      if (await save(value)) return close();
      setFailed(true);
    } catch (error) {
      console.warn("会話の題名を保存できませんでした", error instanceof Error ? error.name : "storage");
      setFailed(true);
    } finally { setSaving(false); }
  };
  return createPortal(<dialog ref={ref} data-list-title="" aria-label={title}
    className="fixed inset-0 m-auto w-[23rem] max-w-[94vw] rounded-xl bg-[var(--color-surface)] p-4 text-sm text-[var(--color-text)] shadow-xl backdrop:bg-black/30"
    onCancel={(e) => { e.preventDefault(); if (!saving) close(); }}>
    <form className="grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      if (valid && valid !== initial) void submit(valid);
    }}>
      <label className="grid gap-2">{title}
        <input className={field} disabled={saving} value={name} onChange={(e) => setName(e.target.value)}
          aria-invalid={!valid} aria-describedby="crew-title-limit" />
      </label>
      <p id="crew-title-limit" className="text-xs">{t("sort.nameLimit")}</p>
      {note && <p className="text-xs">{note}</p>}
      {failed && <p role="alert">{t("sort.changed")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {reset && <button type="button" data-title-reset="" className={control + " mr-auto"} disabled={saving} onClick={() => void submit("")}>{reset}</button>}
        <button type="button" className={control} disabled={saving} onClick={close}>{t("common.cancel")}</button>
        <button type="submit" className={control} disabled={saving || !valid || valid === initial}>{t("common.save")}</button>
      </div>
    </form>
  </dialog>, document.body);
}
