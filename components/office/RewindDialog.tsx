"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import type { RewindActions } from "@/lib/office/rewind-actions";
import { matchingPoint, rewindError, type FileReview } from "@/lib/office/rewind";
import type { Office, OfficeRun } from "@/lib/office/types";

interface Props {
  office: Office;
  run: OfficeRun;
  base: OfficeRun;
  id: string | null;
  actions: RewindActions;
  onClose: () => void;
  onDone: (draft?: string) => void;
}

export function RewindDialog({ office, run, base, id, actions, onClose, onDone }: Props) {
  const { t } = useOfficeT();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const serial = useRef(0);
  const [files, setFiles] = useState(false);
  const [review, setReview] = useState<FileReview>();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<OfficeKey>();
  const [busy, setBusy] = useState(false);
  const target = id === null ? undefined : base.log.find((m) => m.id === id);
  const point = target && matchingPoint(office, target);
  const stale = base !== run || !actions.ready || (id !== null && !target);
  const blocked = busy || stale || (files && (!review || (!!review.remove.length && !confirmed)));

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const chooseFiles = (checked: boolean) => {
    const request = ++serial.current;
    setFiles(checked);
    setConfirmed(false);
    setReview(undefined);
    setError(undefined);
    if (!checked || id === null) return;
    void actions.preview(id).then(
      (value) => { if (dialog.current?.open && request === serial.current) setReview(value); },
      (reason) => { if (dialog.current?.open && request === serial.current) setError(rewindError(reason)); },
    );
  };
  const apply = async () => {
    if (blocked) return;
    setBusy(true);
    setError(undefined);
    try {
      onDone(await actions.apply(id, files ? review : undefined));
    } catch (reason) {
      setReview(undefined);
      setConfirmed(false);
      setError(rewindError(reason));
      setBusy(false);
    }
  };
  const paths = (key: OfficeKey, items: string[]) => items.length > 0 && <div>
    <h3 className="font-semibold">{t(key, { n: items.length })}</h3>
    <ul className="max-h-36 list-disc overflow-y-auto pl-5 font-mono text-xs">
      {items.map((path) => <li key={path} className="whitespace-pre-wrap break-all"><bdi>{path}</bdi></li>)}
    </ul>
  </div>;
  return <dialog ref={dialog} aria-labelledby={title}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
    onKeyDown={(event) => {
      if (event.key === "Escape" && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
    }}
    className="m-auto max-h-[90dvh] w-[min(90vw,34rem)] space-y-3 overflow-y-auto rounded-2xl bg-white p-5 text-sm text-slate-900 shadow-xl backdrop:bg-black/40 dark:bg-slate-900 dark:text-slate-100">
    <h2 id={title} className="text-lg font-bold">{t(target ? "rewind.open" : "rewind.swap")}</h2>
    {target && <blockquote className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words border-l-4 border-indigo-400 pl-3">{target.text}</blockquote>}
    <p>{t(target ? "rewind.explain" : "rewind.exchange")}</p>
    <p className="font-semibold">{t("rewind.sessions")}</p>
    {target && (point ? <fieldset className="space-y-2 rounded-xl border p-3" disabled={busy || stale}>
      <label className="flex items-center gap-2 font-semibold">
        <input type="checkbox" checked={files} onChange={(event) => chooseFiles(event.target.checked)} />{t("rewind.files")}
      </label>
      {files && <>
        <p className="break-all">{point.workspace}</p>
        {review ? <>
          <p>{t("rewind.impact")}</p>
          {paths("rewind.writes", review.restore)}
          {paths("rewind.removes", review.remove)}
          {!review.restore.length && !review.remove.length && <p>{t("rewind.none")}</p>}
          {review.remove.length > 0 && <label className="flex items-start gap-2 font-semibold">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            {t("rewind.consent")}
          </label>}
        </> : !error && !stale && <p role="status">{t("rewind.checking")}</p>}
      </>}
    </fieldset> : <p>{t("rewind.noPoint")}</p>)}
    {!busy && (error || stale) && <p role="alert" className="font-semibold">{t(error ?? "rewind.changed")}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className="rounded-lg border px-3 py-2 disabled:opacity-50" disabled={busy}
        onClick={onClose}>{t("approval.cancel")}</button>
      <button type="button" disabled={blocked} onClick={apply}
        className="rounded-lg bg-indigo-600 px-3 py-2 font-bold text-white disabled:opacity-50">
        {t(busy ? "rewind.working" : !target ? "rewind.exchangeAction" : files ? "rewind.both" : "rewind.only")}
      </button>
    </div>
  </dialog>;
}
