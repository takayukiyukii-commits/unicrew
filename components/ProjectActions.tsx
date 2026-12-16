"use client";

import { useClock } from "@/components/TimeFormat";
import { Check, Download, FlaskConical, Hammer, Play, RotateCw, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { getAction, getProjectActions, pendingAction, sameAction,
  type ActionRecord, type ActionStatus, type ProjectReview } from "@/lib/project-actions";
import { activeProjectJobs, JOBS_CHANGED, PROJECT_JOBS, projectJobs, refreshProjectJobs, runProjectAction,
  stopProjectJob, type ProjectJob } from "@/lib/project-jobs";
import { sameTarget, type RoutineTarget } from "@/lib/routine-target";
import { trustWorkspace } from "@/lib/trust";
import { type WorkflowRun, WORKFLOWS_KEY } from "@/lib/workflow";
import { WORKFLOW_CHANGED } from "@/lib/workflow-schedule";
import { showToast } from "@/lib/toast";

const secondary = "inline-flex items-center gap-1.5 rounded-md bg-[var(--color-surface)] px-2.5 py-2 text-left font-medium hover:underline disabled:opacity-50";
const primary = "rounded-md bg-indigo-800 px-3 py-2 font-semibold text-white hover:bg-indigo-900 disabled:opacity-50";
const icons = { play: Play, check: Check, build: Hammer, install: Download, test: FlaskConical };

function errorKey(error: unknown) {
  const value = error instanceof Error ? error.message : String(error);
  if (value === "HANDOFF_BUSY") return "projectAction.busy";
  if (/^ACTION_(TRUST|CHANGED|BUSY|MISSING|INVALID|WINDOW|LAUNCH|HISTORY|DESKTOP|APPROVAL|FOLDER)$/.test(value)) {
    return "projectAction." + value.slice(7).toLowerCase();
  }
  return "projectAction.history";
}

export function ProjectExample() {
  const { t } = useTranslation();
  const example = { version: 1, scripts: [{ id: "check", name: t("projectAction.sample"), command: "node --version", icon: "check" }] };
  return <details className="my-2">
    <summary className="cursor-pointer underline">{t("projectAction.example")}</summary>
    <p className="my-2">{t("projectAction.format")}</p>
    <pre className="whitespace-pre-wrap break-all rounded-md bg-[var(--color-surface)] p-2" dir="ltr">{JSON.stringify(example, null, 2)}</pre>
    <p className="mt-2">{t("projectAction.options")}</p>
  </details>;
}

export function ActionLine({ record }: { record: ActionRecord }) {
  const { t } = useTranslation();
  const clock = useClock();
  const [result, setResult] = useState<ActionStatus | "missing" | null>(null);
  const read = async () => {
    try {
      const status = await getAction(record.jobId);
      if (status && sameAction(record, status) && !pendingAction(status) && typeof status.output === "string") setResult(status);
      else setResult("missing");
    } catch { setResult("missing"); }
  };
  return <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
    <p><bdi>{record.scriptId}</bdi> · {t("projectAction." + record.phase)}
      {record.exitCode !== null && <span> · {t("projectAction.exit", { code: record.exitCode })}</span>}
      {" · "}<time>{clock.date(record.startedAt)}</time></p>
    {record.phase === "unknown" ? <p role="alert">{t("projectAction.uncertain")}</p>
      : !pendingAction(record) && <details onToggle={(e) => {
        if (e.currentTarget.open) void read();
        else setResult(null);
      }}>
        <summary className="cursor-pointer underline">{t("projectAction.output")}</summary>
        {result === "missing" ? <p>{t("projectAction.expired")}</p> : result && <>
          {result.truncated && <p>{t("projectAction.cut")}</p>}
          <pre dir="ltr" className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--color-surface)] p-2">{result.output || t("projectAction.empty")}</pre>
        </>}
      </details>}
  </div>;
}

function subscribe(change: () => void) {
  const storage = (event: StorageEvent) => {
    if (!event.key || event.key === PROJECT_JOBS || event.key === WORKFLOWS_KEY) change();
  };
  window.addEventListener("storage", storage);
  window.addEventListener(JOBS_CHANGED, change);
  window.addEventListener(WORKFLOW_CHANGED, change);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(JOBS_CHANGED, change);
    window.removeEventListener(WORKFLOW_CHANGED, change);
  };
}

// 設定や会話を閉じても停止できる。未実行の手順や一覧に対しては問い合わせすら行わない。
export function ProjectJobTracker() {
  const { t } = useTranslation();
  const [jobs, setJobs] = useState<ProjectJob[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    let checking = false, queued = false;
    async function check() {
      if (!alive) return;
      window.clearTimeout(timer);
      if (checking) { queued = true; return; }
      checking = true;
      let delay = 0;
      try {
        const active = activeProjectJobs();
        if (alive) setJobs(active);
        if (active.length) {
          const next = await refreshProjectJobs();
          if (alive) setJobs(next);
          if (next.length) delay = 1200;
        }
        if (alive) setFailed(false);
      } catch {
        if (alive) setFailed(true);
        delay = 6000;
      } finally {
        checking = false;
        if (alive && (queued || delay)) timer = window.setTimeout(check, queued ? 0 : delay);
        queued = false;
      }
    }
    const unsubscribe = subscribe(check);
    void check();
    return () => { alive = false; unsubscribe(); window.clearTimeout(timer); };
  }, []);
  if (!jobs.length) return null;
  return <aside aria-label={t("projectAction.active")} data-running-project=""
    className="fixed inset-x-3 top-3 z-[72] mx-auto max-h-[26dvh] w-fit max-w-[calc(100vw-24px)] overflow-auto rounded-lg bg-[var(--color-bg)] p-2 text-xs text-[var(--color-text)] shadow-lg ring-1 ring-[var(--color-border)]">
    {failed && <p role="alert">{t("projectAction.history")}</p>}
    {jobs.map((job) => <div key={job.record.jobId} className="flex flex-wrap items-center justify-between gap-2 [overflow-wrap:anywhere]">
      <span role="status"><bdi>{job.target.name}</bdi> · <bdi>{job.record.scriptId}</bdi> · {t("projectAction." + job.record.phase)}</span>
      <StopProject job={job} />
    </div>)}
  </aside>;
}

export function StopProject({ job }: { job: ProjectJob }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  return <button type="button" className={secondary} disabled={busy || job.record.phase === "stopping"}
    onClick={async () => {
      setBusy(true);
      try { await stopProjectJob(job); }
      catch (error) { showToast(t(errorKey(error)), "error"); }
      finally { setBusy(false); }
    }}>
    <Square size={12} aria-hidden />{t(job.workflow ? "workflow.stop" : "projectAction.stop")}
  </button>;
}

type Props = {
  target: RoutineTarget;
  disabled: boolean;
  runs?: WorkflowRun[];
  script?: string;
  retry?: boolean;
  setup?: boolean;
};

// 同じ ID の処理でも、一覧の取得時点と確認内容が異なればもう一度一覧を読み直す。
export function ProjectActions({ target, disabled, runs, script, retry, setup }: Props) {
  const { locale, t } = useTranslation();
  const [review, setReview] = useState<ProjectReview>();
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [recent, setRecent] = useState<ProjectJob[]>([]);
  const confirm = useRef<HTMLDivElement>(null);
  const version = useRef<symbol | null>(null);
  const first = useRef<HTMLButtonElement>(null);
  const current = useRef(false);
  const locked = useRef(false);
  const item = review?.scripts.find((s) => selected === s.id);
  const active = recent.some((j) => pendingAction(j.record));
  useEffect(() => {
    current.current = !disabled;
    return () => { current.current = false; version.current = null; };
  }, [disabled]);
  useEffect(() => {
    if (runs) return;
    const refresh = () => {
      try { setRecent(projectJobs().filter((j) => sameTarget(j.target, target)).slice(0, 3)); }
      catch { setNotice("projectAction.history"); }
    };
    refresh();
    return subscribe(refresh);
  }, [runs, target]);
  useEffect(() => {
    if (item) confirm.current?.focus();
    else if (review && !waiting) first.current?.focus();
  }, [item, review, waiting]);

  const act = async (kind: "load" | "trust" | "run") => {
    if (disabled || locked.current) return;
    const request = Symbol();
    version.current = request;
    const live = () => current.current && request === version.current;
    locked.current = true;
    setWaiting(true);
    setNotice("");
    try {
      if (kind === "run") {
        if (!item || !review) return;
        if (await runProjectAction(target, review, item.id, locale === "en", live, runs)) {
          setSelected("");
          setReview(undefined);
        } else if (live()) setNotice("projectAction.cancelled");
      } else {
        setSelected("");
        setReview(undefined);
        if (kind === "trust") await trustWorkspace(target.workspace);
        const file = await getProjectActions(target);
        if (!live()) return;
        if (script && !file.scripts.some((s) => s.id === script)) throw new Error("ACTION_CHANGED");
        const scripts = setup ? file.scripts.filter((s) => s.suggestOnWorktreeCreate) : file.scripts;
        if (!scripts.length) { setNotice("projectAction.noSetup"); return; }
        setReview({ ...file, scripts });
        setSelected(script ?? "");
      }
    } catch (error) {
      setReview(undefined);
      const key = errorKey(error);
      if (live()) setNotice(key);
      else showToast(t(key), "error");
    } finally {
      locked.current = false;
      setWaiting(false);
    }
  };

  return <div data-project-actions="" className="min-w-0 space-y-2 text-xs leading-relaxed [overflow-wrap:anywhere]">
    <button type="button" disabled={waiting || disabled || active} className={secondary} onClick={() => void act("load")}>
      {review ? <RotateCw size={14} aria-hidden /> : <Play size={14} aria-hidden />}
      {t(review ? "projectAction.refresh" : retry ? "projectAction.retry" : script ? "projectAction.review" : "projectAction.title")}
    </button>
    {disabled && <p>{t("projectAction.busy")}</p>}
    {notice && <p role="alert">{t(notice)}</p>}
    {notice === "projectAction.trust" && <div className="space-y-1">
      <bdi className="block break-all">{target.workspace}</bdi>
      <button type="button" className={secondary} disabled={waiting || disabled} onClick={() => void act("trust")}>{t("projectAction.trustFolder")}</button>
    </div>}
    {review && !script && <div className="space-y-1" role="group" aria-label={t("projectAction.title")}
      onKeyDown={(e) => {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || waiting || disabled || !/^Digit[1-9]$/.test(e.code)) return;
        const next = review.scripts[Number(e.code.slice(-1)) - 1];
        if (!next) return;
        e.preventDefault();
        e.stopPropagation();
        setSelected(next.id);
      }}>
      {review.scripts.map((s, i) => {
        const Icon = icons[s.icon ?? "play"];
        return <button key={s.id} ref={i === 0 ? first : undefined} type="button" aria-pressed={selected === s.id} aria-keyshortcuts={i < 9 ? "Alt+" + (i + 1) : undefined}
          disabled={waiting || disabled || active} onClick={() => setSelected(s.id)}
          className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:underline aria-pressed:bg-[var(--color-surface)]">
          <Icon size={14} aria-hidden className="shrink-0" />
          <span className="min-w-0 flex-1"><bdi>{s.name}</bdi> <code>{s.id}</code>
            {target.root && s.suggestOnWorktreeCreate && <span className="block">{t("projectAction.setup")}</span>}</span>
          {i < 9 && <kbd className="whitespace-nowrap">Alt+{i + 1}</kbd>}
        </button>;
      })}
    </div>}
    {review && item && <div ref={confirm} tabIndex={-1} className="space-y-2 rounded-md p-1.5">
      <strong><bdi>{item.name}</bdi> · <code>{item.id}</code></strong>
      <p><bdi>{review.folder}</bdi>{review.branch && <> · <bdi>{review.branch}</bdi></>} · {review.shell}</p>
      <pre dir="ltr" className="whitespace-pre-wrap break-all rounded-md bg-[var(--color-surface)] p-2 font-mono">{item.command}</pre>
      <p className="font-medium">{t("projectAction.warning")}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={waiting || disabled || active} onClick={() => void act("run")}>{t("projectAction.confirm")}</button>
        <button type="button" className={secondary} disabled={waiting} onClick={() => { setReview(undefined); setSelected(""); setNotice(""); }}>{t("projectAction.cancel")}</button>
      </div>
    </div>}
    {recent.map((job) => <div key={job.record.jobId}>
      <ActionLine record={job.record} />
      {setup && pendingAction(job.record) && <StopProject job={job} />}
    </div>)}
    {(!script || notice) && (notice || review) && <ProjectExample />}
  </div>;
}

// 作成時に本人が選んだ場合だけ開く。新しいフォルダで再び一覧を読み、許可を取り直す。
export function WorktreeSetupDialog({ target, close }: { target: RoutineTarget; close: () => void }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);
  return <dialog ref={dialog} onClose={close} data-project-setup="" aria-label={t("projectAction.setup")}
    className="m-auto max-h-[85dvh] w-[min(92vw,32rem)] rounded-2xl bg-[var(--color-bg)] p-4 text-[var(--color-text)] shadow-xl backdrop:bg-black/30">
    <header className="mb-3 flex items-center justify-between gap-3">
      <h2 className="text-sm font-semibold">{t("projectAction.setup")}</h2>
      <button type="button" className={secondary + " text-xs"} onClick={() => dialog.current?.close()}>{t("common.close")}</button>
    </header>
    <bdi className="mb-3 block break-all text-xs">{target.workspace}</bdi>
    <ProjectActions target={target} disabled={false} setup />
  </dialog>;
}
