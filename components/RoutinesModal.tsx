"use client";

import { useClock } from "@/components/TimeFormat";
import { WorkflowPanel } from "./WorkflowPanel";
import { RoutineHistory } from "./RoutineHistory";
import { useRoutineResults } from "./useRoutineResults";
import { loadOffices, PROJECTS_KEY } from "@/lib/office/store";
import { unaskedNames } from "@/lib/provider-registry";
import { deliveryGate, withRoutineTurn, type RoutineGate } from "@/lib/routine-delivery";
import { checkModules, isTauri } from "@/lib/tauri";
import { sameTarget, targetOf, type CreateRoutineWorkspace, type RoutineTarget } from "@/lib/routine-target";
import { showToast } from "@/lib/toast";
import { askUser } from "@/lib/ask-user";
import { useEffect, useRef, useState } from "react";
import { Calendar, Check, X, Plus, Pencil, Play, Trash2, Power } from "lucide-react";
import {
  loadRoutines,
  newRoutineId,
  saveRoutines,
  markFired,
  initialLastFiredDay,
  nextRunAt, onceAt, todayStamp,
  reschedule, sameRoutine,
  GUARDED_ROUTINES, ROUTINE_TEMPLATES, ROUTINES_UPDATED, STORAGE_KEY_V2, routinesReadable,
  INTERVAL_HOURS_MAX,
  type Routine,
  type RoutinePlan,
  type RoutineScheduleType,
} from "@/lib/routines";
import { useTranslation } from "@/lib/i18n";

const EMPTY_DRAFT = { label: "", prompt: "", date: "", hour: "09", minute: "00", type: "daily" as RoutineScheduleType, days: [1] as number[], everyHours: 3 };
type Draft = typeof EMPTY_DRAFT;
const two = (n: number) => String(n).padStart(2, "0");

function draftOf({ label, prompt, schedule: sc }: Routine): Draft {
  // 何時間ごと の保存には時刻が無い（0:00 が入っている）ので、型を替えたときは新しい予定と同じ 9:00 から選ばせる
  const timed = sc.type !== "interval";
  return { label: label ?? "", prompt, hour: timed ? two(sc.hour) : "09", minute: timed ? two(sc.minute) : "00",
    type: sc.type ?? "daily", date: sc.date ?? "", days: sc.days ?? [1], everyHours: sc.everyHours ?? 3 };
}

function planOf(draft: Draft): RoutinePlan {
  const timed = draft.type !== "interval";
  return {
    type: draft.type,
    ...(draft.type === "once" ? { date: draft.date } : {}),
    hour: timed ? parseInt(draft.hour, 10) : 0,
    minute: timed ? parseInt(draft.minute, 10) : 0,
    ...(draft.type === "weekly" ? { days: [...draft.days].sort() } : {}),
    ...(draft.type === "interval" ? { everyHours: draft.everyHours } : {}),
  };
}

interface Props {
  conversationId: string | null;
  workflows?: boolean;
  stopWorkflow: (id: string, job: string) => boolean;
  createWorkspace: CreateRoutineWorkspace;
  open: boolean;
  /** 取りまとめ役が指示を受け取れたら true。 */
  onRunNow?: (prompt: string, target: RoutineTarget | undefined, scheduled: RoutineGate) => boolean;
  onClose: () => void;
}

/**
 * アイデア14: ルーティーン管理モーダル。
 *
 * 毎日HH:MMに AIオフィスの取りまとめ役へ指示を送るルーティーンの登録・有効化・削除UI。
 */
export function RoutinesModal({ workflows, stopWorkflow, createWorkspace, conversationId, open, onRunNow, onClose }: Props) {
  const { t: tr, locale } = useTranslation();
  const clock = useClock();
  const heading = useRef<HTMLHeadingElement>(null);
  const [tab, setTab] = useState<"schedules" | "history" | "workflow">("schedules");
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [targets, setTargets] = useState<RoutineTarget[]>([]);
  const [showResult, setShowResult] = useState<{conversation:string; id:string}>();
  const last = useRoutineResults(open && tab === "schedules", routines, targets, conversationId);
  /** 会話ごとの、許可を求めずに動く AI の名前。 */
  const [unasked, setUnasked] = useState<Record<string, string>>({});
  const [dedicated, setDedicated] = useState(false);
  const [creating, setCreating] = useState(false);
  const [moduleError, setModuleError] = useState(false);
  const [workspaceError, setWorkspaceError] = useState(false);
  const [target, setTarget] = useState<RoutineTarget | undefined>();
  const targetLabel = (item: RoutineTarget) => {
    const name = targets.find((o) => sameTarget(item, o))?.name ?? item.name;
    const short = item.id.slice(-6);
    const key = targets.some((o) => o.id !== item.id && o.id.endsWith(short)) ? item.id : short;
    return [name, "#" + key, item.branch ?? item.localBranch, item.workspace].filter(Boolean).join(" · ");
  };
  const available = (item: RoutineTarget) => targets.some((o) => sameTarget(item, o));
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const nameBox = useRef<HTMLInputElement>(null);
  /** 直し始めたときの予定。ほかの窓で消されたら追加の欄に戻り、打った文はそのまま残る。 */
  const [original, setOriginal] = useState<Routine | null>(null);
  const editing = original && routines.some((r) => r.id === original.id) ? original : null;
  const dirty = JSON.stringify(draft) !== JSON.stringify(editing ? draftOf(editing) : EMPTY_DRAFT);
  const minutes = [...new Set([...Array.from({ length: 12 }, (_, i) => i * 5), Number(draft.minute),
    ...(editing && editing.schedule.type !== "interval" ? [editing.schedule.minute] : [])])].sort((a, b) => a - b);
  /** 曜日の短い名前（0＝日） */
  const dayNames = tr("routines.dayNames").split(",");
  const scheduleText = (r: Routine): string => {
    const sc = r.schedule;
    const hm = clock.scheduled(sc.hour, sc.minute);
    switch (sc.type) {
      case "once":
        return tr("routines.sched.once", { date: sc.date ?? "", time: hm });
      case "weekdays":
        return tr("routines.sched.weekdays", { time: hm });
      case "weekly":
        return tr("routines.sched.weekly", { days: (sc.days ?? []).map((d) => dayNames[d] ?? d).join("・"), time: hm });
      case "interval":
        return tr("routines.sched.interval", { n: sc.everyHours ?? 0 });
      default:
        return tr("routines.sched.daily", { time: hm });
    }
  };

  useEffect(() => {
    if (!open) return;
    heading.current?.focus({ preventScroll: true });
    setTab("schedules");
    setShowResult(undefined);
    setWorkspaceError(false);
    const refresh = () => {
      setRoutines(loadRoutines());
      const offices = loadOffices();
      setTargets(offices.map(targetOf).filter((o): o is RoutineTarget => o !== null));
      setUnasked(Object.fromEntries(offices.map((o) => [o.id, unaskedNames(o.staff).join(locale === "en" ? ", " : "・")])));
    };
    refresh();
    const changed = (event: StorageEvent) => {
      if (!event.key || event.key === PROJECTS_KEY || event.key === STORAGE_KEY_V2 || event.key === GUARDED_ROUTINES) refresh();
    };
    window.addEventListener("storage", changed);
    window.addEventListener(ROUTINES_UPDATED, refresh);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener(ROUTINES_UPDATED, refresh);
    };
  }, [open, locale]);

  const persist = (next: Routine[], rememberOnFailure = true) => {
    const ok = saveRoutines(next, rememberOnFailure);
    setRoutines(ok ? next : loadRoutines());
    if (!ok) showToast(tr(routinesReadable() ? "routines.saveFailed" : "routines.unreadable"), "error");
    return ok;
  };

  const canCreate = !!target && target.id === conversationId && available(target) && !target.root && isTauri();
  const add = async () => {
    if (creating || (dedicated && !canCreate)) return;
    setWorkspaceError(false);
    setModuleError(false);
    if (!canAdd) return;
    // 読めない記録に足すと、読めなかった予定を消してしまう。作業場所を作る前に断る。
    if (!routinesReadable()) { showToast(tr("routines.unreadable"), "error"); return; }
    if (target && !loadOffices().some((o) => sameTarget(target, targetOf(o)))) {
      showToast(tr("routines.unavailable"), "error");
      return;
    }
    let destination = target;
    if (dedicated && target) {
      setCreating(true);
      try {
        const next = await createWorkspace(target, draft.label.trim());
        if (next === "cancelled") { setWorkspaceError(false); return; }
        if (!next || !next.branch || next.id === target.id) {
          setWorkspaceError(true);
          return;
        }
        // 予定だけ保存できなかった場合、もう一度押してもフォルダは増やさない。
        setDedicated(false);
        setTarget(next);
        const known = loadOffices().map(targetOf).filter((o): o is RoutineTarget => o !== null);
        setTargets(known);
        if (!known.some((o) => sameTarget(next, o))) {
          setWorkspaceError(true);
          return;
        }
        destination = next;
      } catch (error) {
        console.warn("定期の仕事の作業場所を準備できませんでした", error);
        setWorkspaceError(true);
        return;
      } finally {
        setCreating(false);
      }
    }
    if (destination?.root && destination.branch) {
      // 途中まで作った場所は残す。登録の再試行では新しく作らず、準備状態の読み直しだけを行う。
      const linked = destination;
      const resolve = () => loadOffices().filter((o) => sameTarget(linked, targetOf(o)));
      const list = resolve();
      if (list.length !== 1) { setWorkspaceError(true); return; }
      const setup = list[0].worktreeStart?.modules;
      if (setup?.complete === false) {
        if (dedicated) { setModuleError(true); return; }
        setCreating(true);
        try {
          const ready = await checkModules(destination.workspace, destination.root, destination.branch, setup.mode);
          const latest = resolve();
          if (!ready || latest.length !== 1 || latest[0].worktreeStart?.modules?.mode !== setup.mode ||
              latest[0].createdAt !== list[0].createdAt) {
            setModuleError(true);
            return;
          }
        } catch (error) {
          console.warn("定期の仕事の準備を確認できませんでした", error);
          setModuleError(true);
          return;
        } finally { setCreating(false); }
      }
    }
    const plan = planOf(draft);
    if (plan.type === "once" && !futureDate()) {
      showToast(tr("routines.future"), "error");
      return;
    }
    const r: Routine = {
      id: newRoutineId(),
      target: destination,
      label: draft.label.trim(),
      prompt: draft.prompt.trim(),
      schedule: {
        ...plan,
        // 監査R3: 当日の指定時刻を過ぎていれば発火済み扱いにし、作成直後の
        // 即時発火（過去時刻回収）を防ぐ（何時間ごとは作った時刻から数える）
        lastFiredDay: draft.type === "interval" || draft.type === "once" ? undefined : initialLastFiredDay(plan.hour, plan.minute),
      },
      enabled: true,
      createdAt: Date.now(),
    };
    if (!persist([r, ...loadRoutines()])) return;
    clearForm();
  };

  function clearForm() {
    setOriginal(null);
    setTarget(undefined);
    setDedicated(false);
    setWorkspaceError(false);
    setModuleError(false);
    setDraft(EMPTY_DRAFT);
  }

  /** 読み直した一覧から、画面で見ていた内容のままの予定だけを返す。変わっていたら知らせて一覧を新しくする。 */
  const unchanged = (seen: Routine) => {
    const list = loadRoutines();
    const current = list.find((r) => r.id === seen.id);
    if (current && sameRoutine(current, seen)) return { list, current };
    setRoutines(list);
    showToast(tr("routines.stale"), "error");
    return null;
  };

  const startEdit = async (r: Routine) => {
    if (dirty && !await askUser(tr("routines.discardDraft"), { ok: tr("routines.edit"), cancel: tr("routines.cancel") })) return;
    const found = unchanged(r);
    if (!found) return;
    clearForm();
    setOriginal(found.current);
    setDraft(draftOf(found.current));
    setTarget(found.current.target);
    // 一覧の下のほうから押しても、直す欄が見える所まで戻る
    nameBox.current?.focus();
  };

  const saveEdit = () => {
    if (!editing || !canAdd || (draft.type === "once" && !futureDate())) return;
    const found = unchanged(editing);
    if (!found) return;
    const next: Routine = { ...found.current, label: draft.label.trim(), prompt: draft.prompt.trim(),
      ...(found.current.schedule.type === "once" && found.current.schedule.lastFiredAt !== undefined ? { enabled: true } : {}),
      schedule: reschedule(found.current.schedule, planOf(draft)) };
    // 保存できなかった新しい予定の形で「いつ動いたか」を覚えると、元の予定の記録が外れて二度動く
    if (persist(found.list.map((r) => r === found.current ? next : r), false)) clearForm();
  };

  /** 見本を押すと、名前と指示と予定が入った状態にする（保存は本人が「追加」を押す） */
  const applyTemplate = (id: string) => {
    const tpl = ROUTINE_TEMPLATES.find((x) => x.id === id);
    if (!tpl) return;
    setDraft({
      label: tr(tpl.labelKey),
      date: "",
      prompt: tr(tpl.promptKey),
      hour: String(tpl.schedule.hour).padStart(2, "0"),
      minute: String(tpl.schedule.minute).padStart(2, "0"),
      type: tpl.schedule.type,
      days: tpl.schedule.days ?? [1],
      everyHours: tpl.schedule.everyHours ?? 3,
    });
  };
  // 送り先が今は使えない予定も、文や時刻は直せる
  const futureDate = () => (onceAt(draft.date, Number(draft.hour), Number(draft.minute))?.getTime() ?? 0) > Date.now();
  const canAdd = !creating && (!!editing || ((!dedicated || canCreate) && (!target || available(target)))) && !!draft.label.trim() && !!draft.prompt.trim() &&
    (draft.type !== "weekly" || draft.days.length > 0) && (draft.type !== "once" || futureDate());

  const toggle = (id: string) => {
    persist(
      loadRoutines().map((r) =>
        r.id === id ? { ...r, enabled: !r.enabled } : r,
      ),
    );
  };

  const setBackground = (item: Routine, checked: boolean) => {
    const list = loadRoutines();
    const saved = list.find((r) => r.id === item.id);
    if (!item.target?.root || !saved || !sameTarget(item.target, saved.target ?? null) ||
        item.prompt !== saved.prompt || item.background !== saved.background) {
      setRoutines(list);
      showToast(tr("routines.changed"), "error");
      return;
    }
    persist(list.map((r) => r === saved ? { ...r, background: checked } : r));
  };

  const remove = async (r: Routine) => {
    if (!await askUser(tr("routines.deleteConfirm", { name: r.label ?? "" }), { ok: tr("routines.delete"), cancel: tr("routines.cancel") })) return;
    const found = unchanged(r);
    // 直している途中の予定を消したら、入力欄も空に戻す（そのまま「追加」で作り直さない）。
    if (found && persist(found.list.filter((x) => x !== found.current)) && original?.id === r.id) clearForm();
  };

  const runNow = async (r: Routine) => {
    if (!onRunNow) return;
    try {
      await withRoutineTurn((opened) => {
        const list = loadRoutines();
        const current = list.find((item) => item.id === r.id);
        if (!current || current.prompt !== r.prompt || current.schedule.lastFiredAt !== r.schedule.lastFiredAt ||
            (r.target ? !sameTarget(r.target, current.target ?? null) : !!current.target)) {
          setRoutines(list);
          showToast(tr("routines.changed"), "error");
          return;
        }
        onRunNow(current.prompt, current.target, deliveryGate(markFired(list, r.id), opened, current, true));
        onClose();
      });
    } catch (err) {
      console.warn("定期の仕事を開始できませんでした", err);
      showToast(tr("routines.checkFailed"), "error");
    }
  };

  if (!open) return null;

  return (
    <div data-routines="" role="dialog" aria-modal="true" aria-label={tr("routines.title")} className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div inert={creating} aria-busy={creating} className="bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-y-auto">
        <div className="shrink-0 px-5 py-3 border-b border-[var(--color-border)] flex items-center gap-2">
          <Calendar size={16} className="text-[var(--color-panel-accent)]" />
          <h2 ref={heading} tabIndex={-1} className="font-bold text-[15px] flex-1">
            {tr("routines.title")}
          </h2>
          <span className="text-[11px] text-[var(--color-muted)]">
            {tr("routines.count", { enabled: routines.filter((r) => r.enabled).length, total: routines.length })}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-text)]"
            aria-label={tr("common.close")}
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex shrink-0 flex-wrap gap-2 border-b px-4 py-2 text-xs">
          {(["schedules", "history", "workflow"] as const).map((name) => (name !== "workflow" || workflows) && <button key={name} type="button"
            data-routine-tab={name} aria-pressed={tab === name} onClick={() => { setShowResult(undefined); setTab(name); }}
            className={tab === name ? "rounded-md bg-indigo-50 px-3 py-1.5 font-bold text-indigo-800" : "rounded-md px-3 py-1.5 hover:bg-[var(--color-picked)]"}>
            {tr(name === "history" ? "routines.history" : name === "workflow" ? "workflow.title" : "routines.schedules")}
          </button>)}
        </div>
        {tab === "workflow" && workflows ? <WorkflowPanel target={targets.find((o) => o.id === conversationId)}
          deliver={onRunNow} stop={stopWorkflow} /> : tab === "history" ? <RoutineHistory key={showResult?.id ?? "all"} conversationId={showResult?.conversation ?? conversationId} routineId={showResult?.id} /> : <>
        <div className="px-5 py-2.5 border-b border-[var(--color-border)] bg-[var(--color-surface)]/40 text-[11.5px] text-[var(--color-muted)] leading-relaxed">
          {tr("routines.intro")}
        </div>

        {/* 新規ルーティーン追加フォーム */}
        <div className="shrink-0 px-4 py-3 border-b border-[var(--color-border)] space-y-1.5">
          {!editing && routines.length > 0 && <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
            <span className="text-[var(--color-muted)]">{tr("routines.templates")}</span>
            {ROUTINE_TEMPLATES.map((tpl) => (
              <button key={tpl.id} type="button" onClick={() => applyTemplate(tpl.id)} className="px-2 py-0.5 rounded-full border border-[var(--color-border)] hover:border-[var(--color-accent)] hover:bg-[var(--color-picked)]">
                {tr(tpl.labelKey)}
              </button>
            ))}
          </div>}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <input
              ref={nameBox}
              type="text"
              value={draft.label}
              onChange={(e) =>
                setDraft({ ...draft, label: e.target.value })
              }
              placeholder={tr("routines.labelPlaceholder")}
              className="min-w-0 flex-[1_1_9rem] border border-[var(--color-border)] rounded-md px-2 py-1 text-[12px] bg-[var(--color-surface)] outline-none focus:border-[var(--color-accent)]"
            />
            <select
              value={draft.type}
              onChange={(e) => setDraft({ ...draft, type: e.target.value as RoutineScheduleType })}
              aria-label={tr("routines.typeLabel")}
              className="border border-[var(--color-border)] rounded-md px-1 py-1 text-[12px] bg-[var(--color-panel,var(--color-bg))]"
            >
              <option value="daily">{tr("routines.type.daily")}</option>
              <option value="once">{tr("routines.type.once")}</option>
              <option value="weekdays">{tr("routines.type.weekdays")}</option>
              <option value="weekly">{tr("routines.type.weekly")}</option>
              <option value="interval">{tr("routines.type.interval")}</option>
            </select>
            {draft.type === "once" && <>
              <input type="date" className="min-w-0 rounded-md border border-[var(--color-border)] px-1 py-1 text-xs"
                value={draft.date} min={todayStamp()} aria-label={tr("routines.onceDate")}
                onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
              {!futureDate() && <span className="text-xs" role="status">{tr("routines.future")}</span>}
            </>}
            {draft.type === "interval" ? (
              <select
                value={draft.everyHours}
                onChange={(e) => setDraft({ ...draft, everyHours: parseInt(e.target.value, 10) })}
                aria-label={tr("routines.type.interval")}
                className="border border-[var(--color-border)] rounded-md px-1 py-1 text-[12px] bg-[var(--color-panel,var(--color-bg))]"
              >
                {Array.from({ length: INTERVAL_HOURS_MAX }).map((_, i) => (
                  <option key={i + 1} value={i + 1}>{tr("routines.everyHoursOption", { n: i + 1 })}</option>
                ))}
              </select>
            ) : (<>
            <select
              value={draft.hour} data-routine-hour="" aria-label={tr("routines.hour")}
              onChange={(e) => setDraft({ ...draft, hour: e.target.value })}
              className="border border-[var(--color-border)] rounded-md px-1 py-1 text-[12px] bg-[var(--color-panel,var(--color-bg))]"
            >
              {Array.from({ length: 24 }).map((_, i) => (
                <option key={i} value={String(i).padStart(2, "0")}>
                  {String(i).padStart(2, "0")}
                </option>
              ))}
            </select>
            <span className="self-center text-[12px]">:</span>
            <select
              value={draft.minute} data-routine-minute="" aria-label={tr("routines.minute")}
              onChange={(e) =>
                setDraft({ ...draft, minute: e.target.value })
              }
              className="border border-[var(--color-border)] rounded-md px-1 py-1 text-[12px] bg-[var(--color-panel,var(--color-bg))]"
            >
              {minutes.map((m) => <option key={m} value={two(m)}>{two(m)}</option>)}
            </select>
            </>)}
          </div>
          {draft.type === "weekly" && (
            <div className="flex flex-wrap gap-1" role="group" aria-label={tr("routines.type.weekly")}>
              {dayNames.map((name, d) => {
                const on = draft.days.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setDraft({ ...draft, days: on ? draft.days.filter((x) => x !== d) : [...draft.days, d] })}
                    className={`w-8 py-0.5 rounded-md border text-[12px] ${on ? "border-[var(--color-accent)] bg-[var(--color-picked)] font-semibold" : "border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))]"}`}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          )}
          {editing ? <p className="break-all text-[11.5px]" data-routine-target="">
            {tr("routines.targetKept", { target: editing.target ? targetLabel(editing.target) : tr("routines.destination") })}
          </p> : <><label className="block text-[12px]">{tr("routines.target")}
            <select className="mt-1 block w-full max-w-full rounded-md border p-1.5"
              value={target ? available(target) ? target.id : "__missing" : ""}
              onChange={(e) => {
                setModuleError(false);
                setTarget(targets.find((o) => o.id === e.target.value));
                setDedicated(false);
                setWorkspaceError(false);
              }}>
              <option value="">{tr("routines.destination")}</option>
              {target && !available(target) && <option disabled value="__missing">{tr("routines.unavailable")}</option>}
              {targets.map((o) => <option key={o.id} value={o.id}>{targetLabel(o)}</option>)}
            </select>
          </label>
          {(canCreate || dedicated) && <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={dedicated} onChange={(e) => {
              setDedicated(e.target.checked);
              setWorkspaceError(false);
            }} />
            {tr("routines.dedicated")}
          </label>}
          {dedicated && <p className="text-[11.5px] leading-relaxed">{tr(canCreate ? "routines.dedicatedHint" : "routines.unavailable")}</p>}
          {moduleError && <p role="alert" className="text-xs bg-amber-50 text-amber-800">{tr("modules.schedule")}</p>}
          {workspaceError && <p role="alert" className="text-xs bg-amber-50 text-amber-800">{tr(target?.root && !available(target) ? "routines.workspaceRetry" : "routines.workspaceError")}</p>}
          {target && !dedicated && <p className="break-all text-[11.5px]">{targetLabel(target)} — {tr("routines.fixedHint")}</p>}
          </>}
          <div className="text-[11px] text-[var(--color-muted)]">{tr("routines.onlyWhileOpen")}</div>
          <textarea
            value={draft.prompt}
            onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
            rows={2}
            placeholder={tr("routines.promptPlaceholder")}
            className="w-full resize-none border border-[var(--color-border)] rounded-md px-2 py-1 text-[12px] bg-[var(--color-panel,var(--color-bg))] outline-none focus:border-[var(--color-accent)]"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={editing ? saveEdit : add}
              disabled={!canAdd}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[var(--color-accent)] text-white text-[12px] font-medium disabled:opacity-30"
            >
              {editing ? <Check size={11} /> : <Plus size={11} />}
              {tr(editing ? "routines.saveEdit" : creating ? "routines.creating" : dedicated ? "routines.createAndAdd" : "routines.addCta")}
            </button>
            {editing && <button type="button" onClick={() => { clearForm(); nameBox.current?.focus(); }}
              className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-[12px]">{tr("routines.cancel")}</button>}
          </div>
        </div>

        <div className="min-h-32 flex-1 overflow-y-auto unicrew-scroll px-3 py-2 space-y-1.5">
          {routines.length === 0 && !routinesReadable() ? (
            <p role="alert" data-routines-unreadable="" className="py-4 text-center text-[12px] bg-red-50 text-red-800">{tr("routines.unreadable")}</p>
          ) : routines.length === 0 ? (
            <div className="text-[12px] text-[var(--color-muted)] py-4 text-center">
              <p>{tr("routines.chooseExample")}</p>
              <div className="mt-2 grid gap-2 text-start sm:grid-cols-3">
                {ROUTINE_TEMPLATES.map((tpl) => <button key={tpl.id} type="button" data-routine-example={tpl.id}
                  className="rounded-lg border border-[var(--color-border)] p-2 text-start leading-relaxed hover:border-[var(--color-accent)]"
                  onClick={async () => {
                    if (dirty && !await askUser(tr("routines.discardDraft"))) return;
                    applyTemplate(tpl.id);
                    nameBox.current?.focus();
                  }}>
                  <strong className="mb-1 block text-[var(--color-text)]">{tr(tpl.labelKey)}</strong>
                  {tr(tpl.promptKey)}
                </button>)}
              </div>
            </div>
          ) : (
            routines.map((r) => {
              const result = last.get(r);
              const row = result?.row;
              return (
                <div
                  key={r.id} data-routine-row=""
                  className={`border rounded-md p-2 ${
                    r.enabled
                      ? "border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))]"
                      : "border-[var(--color-border)] bg-[var(--color-surface)] opacity-60"
                  }`}
                >
                  <div className="flex items-start gap-2 text-[12.5px]">
                    <span className="max-w-[40%] break-words text-[var(--color-panel-accent)] tabular-nums shrink-0 text-[11.5px] font-medium">
                      {scheduleText(r)}
                    </span>
                    {/* 【2026-08-28 修正】truncate でラベルと送り先が切れていた。
                        折り返して全文見せる。 */}
                    <span className="flex-1 min-w-0">
                      <span className="font-medium break-words">{r.label}</span>
                      <span className="ml-2 text-[10.5px] text-[var(--color-muted)] break-words">
                        {r.target ? targetLabel(r.target) : tr("routines.destination")}
                        {r.target && !available(r.target) && <strong className="block bg-amber-50 text-amber-800">{tr("routines.unavailable")}</strong>}
                      </span>
                    </span>
                    {onRunNow && (
                      <button
                        type="button"
                        onClick={() => void runNow(r)}
                        className="p-0.5 rounded hover:bg-emerald-50 text-emerald-600 disabled:opacity-40 disabled:cursor-not-allowed"
                        disabled={!!r.target && !available(r.target)}
                        title={tr("routines.runNow")}
                        aria-label={`${tr("routines.runNow")} · ${r.label ?? ""}`}
                      >
                        <Play size={11} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void startEdit(r)}
                      className="p-0.5 rounded text-[var(--color-muted)] hover:bg-[var(--color-surface)]"
                      title={tr("routines.edit")}
                      aria-label={`${tr("routines.edit")} · ${r.label ?? ""}`}
                    >
                      <Pencil size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggle(r.id)}
                      disabled={r.schedule.type === "once" && r.schedule.lastFiredAt !== undefined}
                      className={`p-0.5 rounded ${
                        r.enabled
                          ? "text-emerald-600 hover:bg-emerald-50"
                          : "text-[var(--color-muted)] hover:bg-[var(--color-surface)]"
                      }`}
                      title={r.enabled ? tr("routines.pause") : tr("routines.resume")}
                      aria-label={`${r.enabled ? tr("routines.pause") : tr("routines.resume")} · ${r.label ?? ""}`}
                    >
                      <Power size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void remove(r)}
                      className="p-0.5 rounded hover:bg-red-50 text-red-500"
                      title={tr("routines.delete")}
                      aria-label={`${tr("routines.delete")} · ${r.label ?? ""}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--color-muted)] whitespace-pre-wrap break-words">
                    {r.prompt}
                  </div>
                  {r.reviewedTeam && <p className="mt-1 text-xs">{tr("routines.reviewed")}</p>}
                  {r.target?.root && <div className="mt-2 text-xs">
                    <label className="inline-flex items-center gap-2">
                      <input type="checkbox" checked={r.background === true} disabled={!r.background && (!available(r.target) || !!unasked[r.target.id] || !isTauri() || !navigator.locks)}
                        onChange={(e) => setBackground(r, e.target.checked)} />
                      {tr("routines.background")}
                    </label>
                    <p className="mt-1 leading-relaxed text-[var(--color-secondary-text)]">{!isTauri() || !navigator.locks ? tr("routines.backgroundUnavailable")
                      : unasked[r.target.id] ? tr("routines.backgroundUnasked", { names: unasked[r.target.id] }) : tr("routines.backgroundHint")}</p>
                  </div>}
                  {(() => {
                    const next = nextRunAt(r);
                    return next ? (
                      <div className="mt-0.5 text-[10px] text-[var(--color-muted)]">
                        {tr("routines.nextRun", { when: clock.date(next, "next") })}
                      </div>
                    ) : null;
                  })()}
                  {row && result ? <button type="button" data-routine-result={row.state}
                    className="mt-1 flex flex-wrap items-center gap-x-1.5 rounded-md px-1 py-1 text-start text-[11.5px] hover:underline"
                    onClick={() => { setShowResult({conversation:result.conversation,id:r.id}); setTab("history"); }}>
                    <span>{tr(r.target ? "routines.lastRun" : "routines.lastHere")} · {clock.date(row.startedAt)}</span>
                    <strong className={row.state === "reported" ? "bg-emerald-50 text-emerald-800" :
                      ["failed","stopped","waiting"].includes(row.state) ? "bg-amber-50 text-amber-800" : "text-[var(--color-text)]"}>
                      {tr("routines.state." + row.state)}
                    </strong>
                    <span className="underline">{tr("routines.viewResult")}</span>
                  </button> : result?.failed ? <p role="alert" className="text-xs">{tr("routines.historyFailed")}</p>
                    : !!r.schedule.lastFiredDay && r.schedule.lastFiredAt !== undefined && <p data-routine-result="missing" className="mt-1 text-xs">
                      {tr("routines.resultUnknown",{when:r.schedule.lastFiredDay})}
                    </p>}
                </div>
              );
            })
          )}
        </div>
        </>}
      </div>
    </div>
  );
}
