"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "@/lib/i18n";
import { validTitle } from "@/lib/office/thread-title";
import type { Office } from "@/lib/office/types";
import { control, field } from "./TopicDialog";

/** 開いていない会話の題名も、本文を読み込んだり AI に渡したりせずに変える。 */
export function ListTitleDialog({ office, close, save }: {
  office: Office;
  close: () => void;
  save: (name: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(office.name);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector("input")?.select();
    return () => el.close();
  }, []);
  const valid = validTitle(name);
  return createPortal(<dialog ref={ref} data-list-title="" aria-label={t("sidebar.renameThread")}
    className="fixed inset-0 m-auto w-[23rem] max-w-[94vw] rounded-xl bg-[var(--color-surface)] p-4 text-sm text-[var(--color-text)] shadow-xl backdrop:bg-black/30"
    onCancel={(e) => { e.preventDefault(); if (!saving) close(); }}>
    <form className="grid gap-3" onSubmit={async (e) => {
      e.preventDefault();
      if (!valid || saving) return;
      setSaving(true);
      try {
        if (await save(valid)) return close();
        setFailed(true);
      } catch (error) {
        console.warn("会話の題名を保存できませんでした", error instanceof Error ? error.name : "storage");
        setFailed(true);
      } finally { setSaving(false); }
    }}>
      <label className="grid gap-2">{t("sidebar.renameThread")}
        <input className={field} disabled={saving} value={name} onChange={(e) => setName(e.target.value)}
          aria-invalid={!valid} aria-describedby="crew-title-limit" />
      </label>
      <p id="crew-title-limit" className="text-xs">{t("sort.nameLimit")}</p>
      {failed && <p role="alert">{t("sort.changed")}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={control} disabled={saving} onClick={close}>{t("common.cancel")}</button>
        <button type="submit" className={control} disabled={saving || !valid || valid === office.name}>{t("common.save")}</button>
      </div>
    </form>
  </dialog>, document.body);
}
