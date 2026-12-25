import type { OfficeInput, OfficeRun } from "./types";

export type RoutineStart = { id: string; label: string; manual: boolean };
export const RUN_STATES = ["running", "waiting", "reported", "replied", "empty", "failed", "stopped", "unknown"] as const;
export type RunState = typeof RUN_STATES[number];

export interface RoutineResult extends RoutineStart {
  startedAt: number;
  updatedAt: number;
  state: RunState;
  /** 同じ会話の発言を参照。本文や操作の詳細を二重に保存しない。 */
  messageId?: string;
  branch?: string;
}

export const RESULT_LIMIT = 30;
const active = (s: RunState) => s === "running" || s === "waiting";

export function readResults(raw: unknown): RoutineResult[] {
  if (!Array.isArray(raw)) return [];
  const validDate = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v < 8640000000000000;
  return raw.filter((v): v is RoutineResult => !!v && typeof v === "object" &&
    typeof v.id === "string" && !!v.id && typeof v.label === "string" && typeof v.manual === "boolean" &&
    validDate(v.startedAt) && validDate(v.updatedAt) && RUN_STATES.includes(v.state) &&
    (v.messageId === undefined || typeof v.messageId === "string") &&
    (v.branch === undefined || typeof v.branch === "string")).slice(0, RESULT_LIMIT);
}

function waiting(run: OfficeRun): boolean {
  return !!run.approval || run.permissions.length > 0 || run.log.some((m) => m.kind === "question" && !m.answered) ||
    !!run.asks?.some((a) => a.state === "shown");
}

export function recoverResults(run: OfficeRun): RoutineResult[] | undefined {
  const [row, ...rest] = run.routineResults ?? [];
  if (!row || !active(row.state)) return run.routineResults;
  // 質問・確認は開き直しても答えられる。途中の処理や許可待ちを再開済みとみなさない。
  return [{ ...row, state: waiting(run) ? "waiting" : "unknown" }, ...rest];
}

/** 返信後の指示が動き始める前に、今の定期依頼の結果だけを確定する。 */
export function recordRoutineStep(before: OfficeRun, run: OfficeRun, input: OfficeInput,
  lead: string, failed: boolean, branch?: string): OfficeRun {
  if (input.t === "boss" && input.routine && run.busy) {
    const row: RoutineResult = { ...input.routine, label: input.routine.label.slice(0, 120),
      startedAt: input.at, updatedAt: input.at, state: "running", branch };
    return { ...run, routineResults: [row, ...(run.routineResults ?? [])].slice(0, RESULT_LIMIT) };
  }
  const current = run.routineResults?.[0];
  if (!current || !active(current.state) || !("at" in input)) return run;
  if (input.t === "agent" && !["result", "error", "permission_request"].includes(input.ev.kind)) return run;
  const last = run.log.at(-1);
  const message = last && last.id !== before.log.at(-1)?.id && !last.workOnly ? last : undefined;
  // この出来事で足された行のうち、取りまとめ役の最後の返事（後ろに「送っていません」などの知らせが続いても返事を結果にする）
  // 前の最後の行が見つからない（記録の上限で切れた）ときは、最後の行だけを見る（古い返事を拾わない）
  const prev = before.log.at(-1)?.id;
  const from = prev === undefined ? 0 : run.log.findIndex((m) => m.id === prev) + 1;
  const reply = from > 0 || prev === undefined
    ? run.log.slice(from).findLast((m) => m.kind === "lead" && !m.workOnly)
    : message?.kind === "lead" ? message : undefined;
  let state: RunState = current.state;
  let messageId: string | undefined;
  if (input.t === "stop" || input.t === "suspend") {
    state = waiting(run) ? "waiting" : "stopped";
  } else if (failed) {
    state = "failed";
    if (message?.kind === "system") messageId = message.id;
  } else if (waiting(run)) {
    state = "waiting";
    if (message?.kind === "question") messageId = message.id;
  } else if (run.busy || run.awaiting.length || run.asks?.some((a) => a.state === "answered" || a.state === "sending")) {
    // 確認・質問への答え（完全自動の答えを含む）をこれから渡す・渡している間は、まだ終わっていない
    state = "running";
  } else if (input.t === "agent" && input.staffId === lead && input.ev.kind === "result"
      && before.staff[lead]?.status === "working") {
    const done = run.staff[lead]?.status === "done";
    // 許可を断られて終えたときは、その知らせを結果として残し、送り直せるようにする
    const denied = !done && before.staff[lead]?.denied && message?.kind === "system";
    if (denied) messageId = message?.id;
    else if (reply) messageId = reply.id;
    state = denied ? "failed" : done ? "reported" : messageId ? "replied" : "empty";
  } else if (input.t === "sync") {
    state = "unknown";
  }
  if (state === current.state && !messageId) return run;
  return { ...run, routineResults: [{ ...current, updatedAt: input.at, state, messageId }, ...run.routineResults!.slice(1)] };
}
