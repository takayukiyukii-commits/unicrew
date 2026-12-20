"use client";

import { useClock } from "@/components/TimeFormat";
import { ActionLine, ProjectActions, ProjectExample, ProjectJobTracker, StopProject } from "./ProjectActions";
import { pendingAction } from "@/lib/project-actions";
import { AgentIcon } from "./office/AgentIcon";
import { agentName } from "@/lib/office/agents";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";
import { autoLevelOf } from "@/lib/office/engine";
import { officeT, type OfficeKey } from "@/lib/office/i18n";
import { showToast } from "@/lib/toast";
import { isRunKey, loadOffices, RUN_SAVED, savedResults } from "@/lib/office/store";
import { sameTarget, type RoutineTarget } from "@/lib/routine-target";
import { withRoutineTurn, type RoutineGate } from "@/lib/routine-delivery";
import {
  answerOrContinue, assertCurrent, beginWorkflow, currentAttempt, currentCode, FILE_LIMIT, finished, parseWorkflow, prepareTask,
  readWorkflows, reconcile, saveWorkflows, taskText, trimWorkflows, validText, WORKFLOWS_KEY,
  interruptedSeries, validRepeat, type Repetition, type Workflow, type WorkflowRun,
} from "@/lib/workflow";
import { cancelSchedule, offerSchedule, setSchedule, workflowTeam, WORKFLOW_CHANGED as changed } from "@/lib/workflow-schedule";

const checkResults = "unicrew:workflow-check";
const button = "rounded-md border border-slate-300 bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] px-3 py-2 font-medium hover:bg-[var(--color-picked)] disabled:opacity-50";
const primary = "rounded-md bg-indigo-700 px-3 py-2 font-semibold text-white hover:bg-indigo-800 disabled:opacity-50";

// 会話に残る最近の履歴から消える前に、手順側には段ごとの結果だけを残す。
// 起動時も記録を照合するだけで、返信が見つからなくても自動で送り直さない。
export function WorkflowTracker() {
  useEffect(() => {
    let alive = true;
    const check = () => {
      void withRoutineTurn(() => {
        // 設定をオフにした後も、すでに送った依頼の結果は受け取る。
        if (!alive || !navigator.locks || !localStorage.getItem(WORKFLOWS_KEY)) return;
        const runs = readWorkflows();
        const first = runs[0];
        if (!first || finished(first) || !currentAttempt(first) || currentAttempt(first)?.result) return;
        const next = reconcile(first, savedResults(first.target.id));
        if (next !== first) {
          saveWorkflows(runs, [next, ...runs.slice(1)]);
          window.dispatchEvent(new Event(changed));
        }
      }).catch((error) => {
        console.warn("手順の進み具合を記録できませんでした", error);
        window.dispatchEvent(new CustomEvent(changed, { detail: "failed" }));
      });
    };
    const storage = (e: StorageEvent) => { if (isRunKey(e.key)) check(); };
    check();
    window.addEventListener(checkResults, check);
    window.addEventListener(RUN_SAVED, check);
    window.addEventListener("storage", storage);
    return () => {
      alive = false;
      window.removeEventListener(checkResults, check);
      window.removeEventListener(RUN_SAVED, check);
      window.removeEventListener("storage", storage);
    };
  }, []);
  return <ProjectJobTracker />;
}

type Props = {
  target?: RoutineTarget;
  deliver?: (text: string, target: RoutineTarget, gate: RoutineGate) => boolean;
  stop: (id: string, job: string) => boolean;
};

function Steps({ spec, run }: { spec: Workflow; run?: WorkflowRun }) {
  const { t } = useTranslation();
  const clock = useClock();
  return <ol className="list-decimal space-y-2 pl-6">
    {spec.steps.map((step, i) => <li key={i} aria-current={i === run?.position ? "step" : undefined}
      className="whitespace-pre-wrap rounded p-2 aria-[current=step]:bg-[var(--color-picked)]">
      <strong>{t(`workflow.${step.kind}`)} </strong>
      {step.kind === "wait" ? clock.date(step.until) : step.kind === "code" ? <code>{step.script}</code> : step.text}
      {step.kind === "wait" && step.repeat && <p>{t("workflow.suggest", { ...step.repeat })}</p>}
      {run?.answers[i] && <p className="mt-1 text-[var(--color-panel-accent)]">{t("workflow.answer")} {run.answers[i]}</p>}
      {run && <SeriesSummary run={run} step={i} />}
      {run?.codeAttempts?.filter((a) => a.step === i).map((a) => <ActionLine key={a.jobId} record={a} />)}
      {run?.attempts.filter((a) => a.step === i).map((a) =>
        <p key={a.id}>{a.sentAt !== undefined && a.round && a.total &&
          <span>{t("workflow.round", { n: a.round, count: a.total })} · {clock.date(a.sentAt)} · </span>}{a.result ? t(`routines.state.${a.result}`) : t("workflow.sent")}</p>)}
    </li>)}
  </ol>;
}

function SeriesSummary({ run, step }: { run: WorkflowRun; step: number }) {
  const { t } = useTranslation();
  const summary = interruptedSeries(run, step);
  return summary && <p className="bg-amber-50 text-amber-900">{t("workflow.partial", { sent: summary.sent, total: summary.total })} {t(summary.reason)}</p>;
}

function RepeatControls({ suggested, disabled, schedule }: {
  suggested?: Repetition; disabled: boolean; schedule: (series?: Repetition) => void;
}) {
  const { t } = useTranslation();
  const [repeat, setRepeat] = useState(false);
  const [hours, setHours] = useState(String(suggested?.everyHours ?? 24));
  const [count, setCount] = useState(String(suggested?.count ?? 3));
  const series = { everyHours: Number(hours), count: Number(count) };
  const valid = validRepeat(series);
  return <fieldset disabled={disabled} className="space-y-2">
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} />
      {t("workflow.repeat")}
    </label>
    {repeat && <>
      <div className="flex flex-wrap gap-3">
        <label>{t("workflow.interval")} <input type="number" className="w-16 rounded border p-1" min={1} max={168}
          value={hours} onChange={(e) => setHours(e.target.value)} /></label>
        <label>{t("workflow.count")} <input type="number" className="w-16 rounded border p-1" min={2} max={30}
          value={count} onChange={(e) => setCount(e.target.value)} /></label>
      </div>
      <p>{t("workflow.repeatHint")}</p>
      {!valid && <p role="alert">{t("workflow.range")}</p>}
    </>}
    <button type="button" className={primary} disabled={repeat && !valid} onClick={() => schedule(repeat ? series : undefined)}>
      {repeat ? t("workflow.confirmRepeat", valid ? series : { count: "–", everyHours: "–" }) : t("workflow.schedule")}
    </button>
  </fieldset>;
}

export function WorkflowPanel({ target, deliver, stop }: Props) {
  const { t, locale } = useTranslation();
  const clock = useClock();
  const office = useMemo(() => loadOffices().find((o) => o.id === target?.id), [target]);
  const team = office ? workflowTeam(office, loadSettings().authMode) : "";
  const [runs, setRuns] = useState<WorkflowRun[] | null>(null);
  const [draft, setDraft] = useState<{ spec: Workflow; to: RoutineTarget }>();
  const [answer, setAnswer] = useState({ key: "", text: "" });
  const [notice, setNotice] = useState("");
  const [unmatched, setUnmatched] = useState("");
  const [working, setWorking] = useState(false);
  const [now, setNow] = useState(Date.now);
  const mounted = useRef(false);
  const readId = useRef(0);
  const run = runs?.[0] && !finished(runs[0]) ? runs[0] : undefined;
  const step = run?.spec.steps[run.position];
  const last = run && currentAttempt(run);
  const code = run && currentCode(run);
  const offer = run && offerSchedule(run);
  const series = run?.approved?.repeat;
  const answerKey = run?.id + "." + run?.position;
  const text = answer.key === answerKey ? answer.text : "";

  useEffect(() => {
    mounted.current = true;
    const refresh = (event?: Event) => {
      try {
        if (event instanceof CustomEvent && event.detail === "failed") setNotice(t("workflow.error"));
        const rows = readWorkflows();
        setRuns(rows);
        if (rows[0] && !finished(rows[0])) setDraft(undefined);
      } catch (error) {
        console.warn("手順の履歴を読めませんでした", error);
        setRuns(null);
        setNotice(t("workflow.error"));
      }
    };
    const storage = (e: StorageEvent) => { if (!e.key || e.key === WORKFLOWS_KEY) refresh(); };
    refresh();
    window.addEventListener(changed, refresh);
    window.dispatchEvent(new Event(checkResults));
    window.addEventListener("storage", storage);
    return () => {
      mounted.current = false;
      window.removeEventListener(changed, refresh);
      window.removeEventListener("storage", storage);
    };
  }, [t]);

  useEffect(() => {
    if (step?.kind !== "wait") return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [step]);

  const read = async (file: File) => {
    const request = ++readId.current;
    setDraft(undefined);
    setNotice("");
    if (!target) return;
    try {
      if (file.size > FILE_LIMIT) throw new Error("size");
      const spec = parseWorkflow(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
      if (request === readId.current) setDraft({ spec, to: target });
    } catch {
      if (request === readId.current) setNotice(t("workflow.invalid"));
    }
  };

  const act = async (action: "start" | "next" | "send" | "stop" | "archive" | "schedule" | "cancel", repetition?: Repetition) => {
    if (!runs || working) return;
    setWorking(true);
    setNotice("");
    try {
      await withRoutineTurn((opened) => {
        // 取り消しを押した後でタブや画面を閉じても、照合と取り消しを終える。
        const cancelling = (action === "cancel" || action === "stop") && !!run?.approved;
        if (!mounted.current && !cancelling) return;
        const settings = loadSettings();
        if (!opened || (!cancelling && settings.workflows !== true)) throw new Error("unavailable");
        const commit = (next: WorkflowRun[]) => {
          const limit = settings.emptyWorkflowLimit;
          saveWorkflows(runs, trimWorkflows(next, limit === 0 || limit === 5 || limit === 30 ? limit : 10));
          window.dispatchEvent(new Event(changed));
        };
        if (action === "start" && draft && target && sameTarget(target, draft.to)) {
          commit(beginWorkflow(runs, draft.spec, draft.to, crypto.randomUUID(), Date.now()));
          return;
        }
        if (!run || pendingAction(currentCode(run))) return;
        const replace = (next: WorkflowRun) => commit([next, ...runs.slice(1)]);
        if (action === "schedule" && here) {
          const saved = loadOffices().find((o) => o.id === run.target.id);
          if (!saved || workflowTeam(saved, settings.authMode) !== team) throw new Error("changed");
          replace(setSchedule(run, Date.now(), team, repetition));
        } else if (cancelling) {
          // 返信と取消の順が入れ替わっても、次回以降の予約を先に外す。
          const latest = readWorkflows();
          const cancelled = cancelSchedule(run, latest[0]);
          const active = currentAttempt(cancelled);
          const stopping = action === "stop" && active && !active.result;
          const next = [{ ...cancelled, stopped: action === "stop" && !stopping ? true : undefined }, ...latest.slice(1)];
          saveWorkflows(latest, next);
          window.dispatchEvent(new Event(changed));
          if (stopping && active) {
            if (active.id !== last?.id || opened.filter((id) => id === run.target.id).length !== 1 ||
              !stop(run.target.id, active.id)) {
              if (mounted.current) setNotice(t("workflow.stopCheck"));
              else showToast(t("workflow.stopCheck"), "error");
              return;
            }
            saveWorkflows(next, [{ ...cancelled, stopped: true, attempts: [
              ...cancelled.attempts.slice(0, -1), { ...active, result: "stopped" },
            ] }, ...latest.slice(1)]);
            window.dispatchEvent(new Event(changed));
          }
        } else if (action === "stop" || action === "archive") {
          assertCurrent(runs);
          if (last && !last.result) {
            const missing = !savedResults(run.target.id).some((row) => row.id === last.id);
            if (action === "archive" && missing && unmatched === last.id) {
              replace({ ...run, approved: undefined, stopped: true, attempts: [...run.attempts.slice(0, -1), { ...last, result: "unknown" }] });
              return;
            }
            if (action !== "stop" || opened.filter((id) => id === run.target.id).length !== 1
              || !stop(run.target.id, last.id)) {
              setUnmatched(missing ? last.id : "");
              setNotice(t("workflow.stopCheck"));
              return;
            }
            replace({ ...run, stopped: true, attempts: [...run.attempts.slice(0, -1), { ...last, result: "stopped" }] });
          } else {
            replace({ ...run, stopped: true, approved: undefined });
          }
        } else if (action === "next") {
          replace(answerOrContinue(run, text, Date.now()));
          setAnswer({ key: "", text: "" });
        } else if (action === "send") {
          const task = prepareTask(run, "workflow." + crypto.randomUUID(), opened, replace);
          if (!deliver?.(task.text, run.target, task.gate)) setNotice(t("workflow.notSent"));
        }
      });
    } catch (error) {
      console.warn("手順を進められませんでした", error);
      if (mounted.current) setNotice(t("workflow.error"));
      else showToast(t("workflow.error"), "error");
      window.dispatchEvent(new Event(changed));
    } finally {
      setWorking(false);
    }
  };

  const to = run?.target ?? draft?.to ?? target;
  const here = !!to && !!target && sameTarget(to, target);
  const sample = { version: 1, title: t("workflow.exampleTitle"), steps: [
    { kind: "question", text: t("workflow.exampleAsk") }, { kind: "task", text: t("workflow.exampleTask") },
    { kind: "code", script: "check" },
  ] };
  return <section className="min-w-0 space-y-3 break-words p-4 text-xs leading-relaxed [overflow-wrap:anywhere]">
    <p>{t("workflow.intro")}</p>
    {to && <p className="rounded-md bg-[var(--color-surface)] p-2">{t("workflow.destination")} <bdi>{to.name} · #{to.id.slice(-6)}</bdi>
      <br /><bdi>{to.workspace}</bdi> <bdi>{to.localBranch ?? to.branch}</bdi></p>}
    {!here && <p role="alert">{t("workflow.wrongTarget")}</p>}
    {notice && <p role="alert" className="rounded bg-amber-50 p-2 text-amber-950">{notice}</p>}
    {runs && !run && <>
      <details><summary className="cursor-pointer underline">{t("workflow.format")}</summary>
        <p className="my-2">{t("workflow.formatHint")}</p>
        <pre className="whitespace-pre-wrap rounded bg-[var(--color-surface)] p-2" dir="ltr">{JSON.stringify(sample, null, 2)}</pre>
        <p className="my-2">{t("workflow.codeHint")}</p>
        <ProjectExample />
      </details>
      <label className="block font-semibold">{t("workflow.file")}
        <input className="block max-w-full py-2" type="file" accept=".json,application/json" disabled={!target || working}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void read(file);
          }} />
      </label>
      {draft && <>
        <h3 className="font-bold">{draft.spec.title}</h3>
        <Steps spec={draft.spec} />
        <button type="button" className={primary} disabled={!here || working} onClick={() => void act("start")}>{t("workflow.start")}</button>
      </>}
    </>}
    {run && step && <>
      <h3 className="font-bold">{run.spec.title} · {t("workflow.position", { n: run.position + 1, total: run.spec.steps.length })}</h3>
      <Steps spec={run.spec} run={run} />
      {offer && (run.approved || now < Date.parse(offer.until)) && <div className="space-y-2 rounded-md border p-3">
        <strong>{series ? t("workflow.round", { n: series.round, count: series.count })
          : t(run.approved ? "workflow.scheduled" : "workflow.offer")}</strong>
        {!last && <p>{t("workflow.when", { time: clock.date(series?.due ?? offer.until) })}</p>}
        {series && series.round < series.count && <p>{t("workflow.repeatStatus", { hours: series.everyHours })}</p>}
        {run.approved && !run.approved.id ? <p role="alert">{t("workflow.reviewOld")}</p>
          : !team || (run.approved && run.approved.team !== team) ? <p role="alert">{t("workflow.teamChanged")}</p>
          : office && <p>
            {t("workflow.team", { level: officeT("auto.level." + autoLevelOf(office) as OfficeKey, locale) })}
            {office.staff.map((s, i) => <span key={s.id} className="inline-block">
              {i ? ", " : " · "}<AgentIcon provider={s.provider} />{agentName(office, s)}{s.provider === "claude" && ` (${s.model})`}
            </span>)}
          </p>}
        <pre className="whitespace-pre-wrap font-sans">{run.approved?.text ?? offer.text}</pre>
        {run.approved
          ? (!series || !last || series.round < series.count) && <button type="button" className={button} disabled={working}
            onClick={() => void act("cancel")}>{t(series ? (last ? "workflow.cancelFuture" : "workflow.cancelRemaining") : "workflow.cancel")}</button>
          : <RepeatControls key={answerKey} suggested={step.kind === "wait" ? step.repeat : undefined}
              disabled={!team || !here || working} schedule={(repeat) => void act("schedule", repeat)} />}
      </div>}
      {step.kind === "question" && <label className="block whitespace-pre-wrap font-semibold">{step.text}
        <textarea className="mt-1 block w-full rounded-md border p-2 font-normal" rows={3} value={text} maxLength={2000}
          onChange={(e) => setAnswer({ key: answerKey, text: e.target.value })} />
        {text && !validText(text) && <span role="alert">{t("workflow.invalidAnswer")}</span>}
      </label>}
      {step.kind === "code" && runs && (!code || code.phase === "failed") && <ProjectActions
        key={JSON.stringify([run.id, run.position, code?.jobId])} target={run.target} disabled={!here || working}
        script={step.script} runs={runs} retry={!!code} />}
      {step.kind === "task" && !run.approved && (!last || last.result === "failed" || last.result === "stopped") && <>
        <p>{t("workflow.preview")}</p>
        <pre className="whitespace-pre-wrap rounded border p-3 font-sans">{taskText(run)}</pre>
        <button type="button" className={primary} disabled={working || !here} onClick={() => void act("send")}>
          {t(last ? "workflow.retry" : "workflow.send")}
        </button>
      </>}
      {last && !last.result && <p role="status">{t("workflow.pending")}</p>}
      {last && (last.result === "empty" || last.result === "unknown") && <p role="alert">{t("workflow.ambiguous")}</p>}
      <div className="flex flex-wrap gap-2">
        {(step.kind === "wait" || step.kind === "question") && !run.approved && <button type="button" className={primary} onClick={() => void act("next")}
          disabled={working || (step.kind === "question" ? !validText(text) : now < Date.parse(step.until))}>{t("workflow.next")}</button>}
        {code && pendingAction(code)
          ? <StopProject job={{ target: run.target, workflow: run.id, record: code }} />
          : <button type="button" className={button} disabled={working} onClick={() => void act("stop")}>
            {t(code?.phase === "unknown" ? "workflow.endUnknown" : "workflow.stop")}
          </button>}
        {last && !last.result && unmatched === last.id && <button type="button" className={button} disabled={working}
          onClick={() => void act("archive")}>{t("workflow.archive")}</button>}
      </div>
    </>}
    {runs?.filter(finished).map((r) => <details key={r.id} className="border-t pt-2">
      <summary className="cursor-pointer">{t(r.stopped ? "workflow.stopped"
        : r.spec.steps.some((_, i) => interruptedSeries(r, i)) ? "workflow.endedEarly" : "workflow.done")} · {r.spec.title} · {clock.date(r.created)}</summary>
      <p>{r.target.name} · {r.target.workspace}</p>
      <Steps spec={r.spec} run={r} />
    </details>)}
  </section>;
}
