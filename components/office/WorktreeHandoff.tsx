"use client";

import { useRef, useState } from "react";
import { previewHandoff } from "@/lib/tauri";
import type { HandoffAction, HandoffPreview, WorktreePair } from "@/lib/office/handoff";
import { canSeparate } from "@/lib/office/projects";
import type { OfficeRun } from "@/lib/office/types";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";

function errorKey(error: unknown): OfficeKey {
  const code = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "HANDOFF_SAVE": return "project.notSaved";
    case "HANDOFF_BUSY": return "transfer.busy";
    case "HANDOFF_CHANGED": return "transfer.changed";
    case "HANDOFF_CONFLICT": return "transfer.conflict";
    case "HANDOFF_SIZE": return "transfer.large";
    case "HANDOFF_BASE": return "transfer.base";
    case "HANDOFF_FORMAT": return "transfer.unsupported";
    default: return "transfer.failed";
  }
}

export function WorktreeHandoff({ pair, inWorktree, run, creating, onHandoff, onApplied }: {
  pair: WorktreePair;
  inWorktree: boolean;
  run: OfficeRun;
  creating: boolean;
  onHandoff: HandoffAction;
  onApplied: () => void;
}) {
  const { t } = useOfficeT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<HandoffPreview | null>(null);
  const [moving, setMoving] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<OfficeKey | null>(null);
  const active = !canSeparate(run);
  const blocked = creating || active;
  const target = inWorktree ? pair.source : pair.workspace;
  const title = moving ? t(inWorktree ? "transfer.toSource" : "transfer.toWork") : t("transfer.review");
  const open = (move: boolean) => {
    setMoving(move);
    setPreview(null);
    setError(null);
    dialog.current?.showModal();
    if (!move) void perform("review");
  };
  const perform = async (op: "review" | "move" | "apply") => {
    if (creating || (op !== "move" && active) || waiting) return;
    setError(null);
    setWaiting(true);
    try {
      if (op === "review") {
        setPreview(null);
        setPreview(await previewHandoff(pair));
        return;
      }
      if (op === "apply") {
        if (!preview?.canApply) return;
        await onHandoff(pair, { apply: preview });
        onApplied();
      } else {
        await onHandoff(pair, active ? { queue: true } : { move: true });
      }
      dialog.current?.close();
    } catch (e) {
      setPreview(null);
      setError(errorKey(e));
    } finally {
      setWaiting(false);
    }
  };
  const button = "rounded-md border px-3 py-2 font-semibold hover:bg-slate-100 disabled:opacity-50";
  const confirm = "rounded-md bg-indigo-600 px-3 py-2 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50";
  return (
    <section className="mb-3 grid gap-2 rounded-lg border border-slate-200 p-3 text-xs leading-relaxed">
      <h3 className="font-semibold">{t("transfer.title")}</h3>
      <p className="break-all">{t(inWorktree ? "transfer.original" : "transfer.separate", { folder: target })}</p>
      <button type="button" className={button} disabled={creating || waiting} onClick={() => open(true)}>
        {t(inWorktree ? "transfer.toSource" : "transfer.toWork")}
      </button>
      <button type="button" className={button} disabled={blocked || waiting} onClick={() => open(false)}>{t("transfer.review")}</button>
      {active && <p>{t("transfer.afterHint")}</p>}
      <dialog ref={dialog} aria-label={title} onCancel={(event) => { if (waiting) event.preventDefault(); }}
        className="m-auto max-h-[90vh] w-[min(92vw,52rem)] overflow-auto rounded-xl bg-white p-5 text-sm text-slate-900 shadow-xl backdrop:bg-black/40">
        <div className="grid min-w-0 gap-3">
          <h2 className="text-lg font-bold">{title}</h2>
          <div className="space-y-1 break-all rounded-lg bg-slate-100 p-3 text-xs">
            <p>{t("transfer.separate", { folder: pair.workspace })} ({pair.branch})</p>
            <p>{t("transfer.original", { folder: pair.source })}{preview && " (" + preview.branch + ")"}</p>
          </div>
          {moving && <><p className="break-all font-semibold">{t("transfer.destination", { folder: target })}</p>
            <p>{t("transfer.moveHint")}</p></>}
          {preview && <>
            <p>{t("transfer.hint")}</p>
            <p className="font-medium">{t("transfer.count", { files: preview.files.length, untracked: preview.untracked })}</p>
            {preview.reason && <p role="alert" className="text-amber-900">{t(("transfer." + preview.reason) as OfficeKey)}</p>}
            {!!preview.files.length && <details><summary className="cursor-pointer">{t("transfer.files")}</summary>
              <ul className="max-h-32 overflow-auto break-all pl-3 font-mono text-xs">{preview.files.map((file) => <li key={file}>{file}</li>)}</ul>
            </details>}
            {!!preview.patch && <pre tabIndex={0} dir="ltr" className="max-h-[40vh] min-w-0 overflow-auto rounded-lg bg-slate-950 p-3 text-xs leading-relaxed text-slate-100">{preview.patch}</pre>}
          </>}
          {blocked && <p role="alert">{t(moving && active ? "transfer.afterHint" : "split.noMove")}</p>}
          {error && <p role="alert" className="text-red-800">{t(error)}</p>}
          {waiting && <p role="status">{t("transfer.wait")}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={button} disabled={waiting} onClick={() => dialog.current?.close()}>{t("setup.cancel")}</button>
            {moving ? <button type="button" className={confirm} disabled={waiting || creating} onClick={() => void perform("move")}>{t(active ? "transfer.queue" : "transfer.move")}</button> :
              <><button type="button" className={button} disabled={waiting || blocked} onClick={() => void perform("review")}>{t("split.refresh")}</button>
                {preview?.canApply && <button type="button" className={confirm} disabled={waiting || blocked} onClick={() => void perform("apply")}>{t("transfer.apply")}</button>}</>}
          </div>
        </div>
      </dialog>
    </section>
  );
}
