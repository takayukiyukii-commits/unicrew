"use client";

import { GitBranch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { loadLastWorkspace, loadSettings } from "@/lib/storage";
import { pickWorkspace } from "@/lib/tauri";
import {
  cloneSource, createRepository, destinationPreview, planRepository, type RepositoryPlan,
} from "@/lib/repository-start";

const messages = new Map<string, string>([
  ["REPO_PATH", "pathError"], ["REPO_SOURCE", "sourceError"], ["REPO_CHANGED", "changed"],
  ["REPO_GIT", "unavailable"], ["REPO_EXISTS", "exists"], ["REPO_NESTED", "nested"],
  ["REPO_REDIRECT", "redirect"], ["BRANCH_SHARED", "busy"],
]);
const row = "flex min-w-0 flex-wrap items-center gap-2";
const button = "max-w-full rounded-lg px-3 py-2 font-medium hover:bg-[var(--color-panel)] disabled:opacity-50";
const primary = "rounded-xl bg-emerald-800 px-4 py-2 font-semibold text-white disabled:opacity-50";
const pathText = "block min-w-0 select-text text-sm [overflow-wrap:anywhere]";

export function RepositoryStart({ current, disabled, onReady, initialUrl }: {
  initialUrl?: string;
  current: string | null; disabled: boolean; onReady: (folder: string) => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const action = useRef(false);
  const [clone, setClone] = useState(true);
  const [input, setInput] = useState("");
  const [folder, setFolder] = useState<string>();
  const [grouped, setGrouped] = useState(false);
  const [status, setStatus] = useState<"pick" | "check" | "applying">();
  const [failure, setFailure] = useState<string>();
  const [plan, setPlan] = useState<RepositoryPlan>();
  const source = clone ? cloneSource(input, grouped) : null;
  const target = folder && (!clone || source) ? source ? destinationPreview(folder, source.relative) : folder : null;
  const invalid = clone && !!input.trim() && !source;
  const ready = target && (!clone || source);
  const open = () => {
    setPlan(undefined);
    setFailure(undefined);
    setClone(true);
    setInput(initialUrl ?? "");
    setFolder(undefined);
    setGrouped(loadSettings().ghqCloneLayout === true);
    dialog.current?.showModal();
  };
  useEffect(() => {
    if (dialog.current?.open) heading.current?.focus();
  }, [plan]);

  const start = async (step: NonNullable<typeof status>) => {
    if (!dialog.current?.open || action.current || disabled) return;
    action.current = true;
    setStatus(step);
    setFailure(undefined);
    try {
      if (step === "pick") {
        const path = await pickWorkspace({ defaultPath: folder || current || loadLastWorkspace(), title: t(clone ? "repo.parent" : "repo.directory") });
        if (path && dialog.current?.open) setFolder(path);
      } else if (step === "check" && ready && folder) {
        const pending = await planRepository({ folder, grouped: clone && grouped, url: source?.url ?? null });
        if (dialog.current?.open) setPlan(pending);
      } else if (step === "applying" && plan) {
        const path = await createRepository(plan);
        if (path !== plan.destination) throw "REPO_CHANGED";
        if (dialog.current?.open) {
          dialog.current.close();
          onReady(path);
        }
      }
    } catch (e) {
      setPlan(undefined);
      setFailure("repo." + (messages.get(String(e)) ?? (step === "pick" ? "pathError" : "failed")));
    } finally {
      action.current = false;
      setStatus(undefined);
    }
  };
  return <>
    <button type="button" data-repo-start="" disabled={disabled} onClick={open} className="mt-2 inline-flex items-center gap-1.5 py-1 text-[13px] font-semibold underline-offset-4 hover:underline">
      <GitBranch size={14} aria-hidden />{t("repo.start")}
    </button>
    <dialog ref={dialog} aria-label={t("repo.start")} data-repo-dialog="" onCancel={(e) => { if (action.current) e.preventDefault(); }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] overflow-auto rounded-2xl bg-[var(--color-surface)] p-5 text-[13px] text-[var(--color-text)] shadow-xl backdrop:bg-black/30 [overflow-wrap:anywhere]">
      <h2 ref={heading} tabIndex={-1} className="text-base font-semibold">{t(plan ? "repo.confirm" : "repo.start")}</h2>
      <fieldset disabled={!!status} className="mt-3 min-w-0 space-y-3">
        {plan ? <>
          {plan.url && <div>{t("repo.source")}<bdi dir="ltr" data-repo-url="" className={pathText}>{plan.url}</bdi></div>}
          <div>{t("repo.destination")}<bdi dir="ltr" data-repo-target="" className={pathText}>{plan.destination}</bdi></div>
          <p>{t(plan.url ? "repo.copyNotice" : "repo.initNotice")}</p>
        </> : <>
          <div className={row}>
            {(initialUrl ? [true] : [true, false]).map((copy) => <button type="button" key={String(copy)} aria-pressed={clone === copy}
              className={button + " aria-pressed:bg-[var(--color-panel)] aria-pressed:underline aria-pressed:underline-offset-4"}
              onClick={() => {
                if (clone === copy) return;
                setFailure(undefined);
                setClone(copy);
                setFolder(copy ? undefined : current ?? undefined);
              }}>{t(copy ? "repo.clone" : "repo.init")}</button>)}
          </div>
          {clone && <>
            <label className="block">{t("repo.source")}
              <input value={input} readOnly={!!initialUrl} type="text" dir="ltr" autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={2200}
                aria-invalid={invalid} placeholder={t("repo.hint")} onChange={(e) => { setInput(e.target.value); setFailure(undefined); }}
                className="mt-1 w-full min-w-0 rounded-lg bg-[var(--color-panel)] px-3 py-2.5" />
            </label>
            {invalid && <p role="alert">{t("repo.sourceError")}</p>}
            <label className={row}><input type="checkbox" checked={grouped} onChange={(e) => {
              setGrouped(e.target.checked); setFailure(undefined);
            }} />{t("settingsItem.ghqCloneLayout")}</label>
          </>}
          <div className={row}>
            <button type="button" className="py-1 font-semibold underline underline-offset-4" onClick={() => void start("pick")}>
              {t(clone ? "repo.parent" : "repo.pick")}
            </button>
            <bdi dir="ltr" className={pathText}>{folder}</bdi>
          </div>
          {target && clone && <div>{t("repo.destination")}<bdi dir="ltr" className={pathText}>{target}</bdi></div>}
        </>}
        {failure && <p role="alert" className="font-semibold">{t(failure)}</p>}
        <div className={row + " justify-end"}>
          <button type="button" className={button} onClick={() => dialog.current?.close()}>{t("common.cancel")}</button>
          {plan ? <>
            <button type="button" className={button} onClick={() => setPlan(undefined)}>{t("common.back")}</button>
            <button type="button" className={primary} onClick={() => void start("applying")}>{t(plan.url ? "repo.applyClone" : "repo.applyInit")}</button>
          </> :
            <button type="button" disabled={!ready} className={primary} onClick={() => void start("check")}>{t("repo.preview")}</button>}
        </div>
      </fieldset>
      {status && status !== "pick" && <p role="status" className="mt-2">{t(status === "check" ? "repo.check" : "repo.working")}</p>}
    </dialog>
  </>;
}
