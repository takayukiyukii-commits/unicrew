import { agentSessionKey } from "./agents";
import { validProfile } from "./cli-profile";
import { findHiddenChars } from "../hidden-chars";
import { isRoutineTarget, sameTarget, targetOf, type RoutineTarget } from "../routine-target";
import { shortHash } from "../storage";
import { workflowTeam } from "../workflow-schedule";
import { canSeparate } from "./projects";
import type { Office, OfficeRun } from "./types";
import type { Limit, LimitSource } from "./usage";

const MINUTE = 60_000;
const lengthOf = (limit: Limit) => limit.window === "five_hour" ? 5 * 60 * MINUTE : 7 * 24 * 60 * MINUTE;
export const GRACE_MINUTES = 15;

export function limitView(limit: Limit, now: number) {
  const length = lengthOf(limit);
  const left = limit.resetsAt - now;
  if (left <= 0 || limit.at > now || limit.resetsAt <= limit.at || limit.resetsAt - limit.at > length + MINUTE) return null;
  // 使用率と経過率を同じ通知時刻で比べる。次の通知が来ないうちにペースだけ変えない。
  const elapsed = Math.max(0, 1 - (limit.resetsAt - limit.at) / length);
  const gap = Math.round((limit.utilization - elapsed) * 100);
  const minutes = Math.ceil(left / MINUTE);
  return { gap, hours: Math.floor(minutes / 60), minutes: minutes % 60 };
}

/** 複数の枠が同時に尽きたら、全部の更新予定を過ぎるまで待つ。 */
export function fullUntil(limits: Limit[] | undefined, now: number, source: LimitSource = "claude", cliProfile?:string) {
  let until = 0;
  for (const limit of limits ?? []) {
    if (limit.cliProfile !== cliProfile || (limit.source ?? "claude") !== source || limit.utilization !== 1 || limit.resetsAt <= now) continue;
    if (!limitView(limit, now)) return 0;
    until = Math.max(until, limit.resetsAt);
  }
  return until;
}

const leadConnection = (office:Office) => office.staff.find(s=>s.lead)?.cliProfile;

export function limitSource(office: Office): LimitSource | undefined {
  const provider = office.staff.find((s) => s.lead)?.provider;
  return provider === "claude" || provider === "codex" ? provider : undefined;
}

/** 「更新待ち」の案内に出す、枠が戻る時刻。案内を出さないときは 0。次に渡す指示が残っていても、時刻は見せる。 */
export function noticeUntil(office: Office, run: OfficeRun, now: number) {
  const source = limitSource(office);
  const until = source && canSeparate({ ...run, pending: undefined }) ? fullUntil(run.limits, now, source, leadConnection(office)) : 0;
  const wait = run.limitWait;
  // 前の予約の結果を出している間は、新しい時刻は出ない
  return !wait || !wait.send && wait.until === until ? until : 0;
}

export type LimitWait = {
  source: LimitSource;
  cliProfile?: string;
  id: string;
  at: number;
  until: number;
  // 待つだけのときは、送信する文も承認の記録も持たない。
  send?: { text: string; target: RoutineTarget; team: string; anchor: string };
  claimedAt?: number;
};

export function validFollowUp(text: unknown): text is string {
  return typeof text === "string" && text.length <= 4000 && !!text.trim() && !findHiddenChars(text).length;
}

export function readLimitWait(value: unknown): LimitWait | undefined {
  if (!value || typeof value !== "object") return;
  const { id, at, until, send, claimedAt, cliProfile } = value as LimitWait;
  if (cliProfile !== undefined && !validProfile(cliProfile)) return;
  const account = cliProfile === undefined ? {} : {cliProfile};
  const source = (value as LimitWait).source === undefined ? "claude" : (value as LimitWait).source;
  if (source !== "claude" && source !== "codex") return;
  if (typeof id !== "string" || !id || !Number.isSafeInteger(at) || at <= 0 ||
      !Number.isSafeInteger(until) || until <= at || until > at + 7 * 86400000 + MINUTE || until >= 8640000000000000) return;
  if (send === undefined) return { id, source, at, until, ...account };
  if (!send || !validFollowUp(send.text) || !isRoutineTarget(send.target) || typeof send.team !== "string" ||
      !send.team || typeof send.anchor !== "string" || !send.anchor) return;
  if (claimedAt !== undefined && (!Number.isSafeInteger(claimedAt) || claimedAt < until)) return;
  return { id, source, at, until, send, claimedAt, ...account };
}

function anchor(office: Office, run: OfficeRun) {
  const lead = office.staff.find((s) => s.lead);
  const rt = lead && run.staff[lead.id];
  const message = run.log.at(-1);
  if (!lead || !limitSource(office) || !message?.id || !rt?.cliSessionId ||
      rt.sessionKey !== agentSessionKey(office, lead)) return "";
  return JSON.stringify([message.id, message.at, shortHash(rt.cliSessionId)]);
}

export function canContinue(office: Office, run: OfficeRun, auth: string) {
  return !run.usage.forGoal && !run.usage.budgetStopped && run.officeId === office.id && auth === "subscription" && !!targetOf(office) &&
    canSeparate(run) && !!workflowTeam(office, auth) && !!anchor(office, run);
}

export function planLimitWait(office: Office, run: OfficeRun, auth: string, now: number, text?: string): LimitWait | undefined {
  const source = limitSource(office);
  if (!source) return;
  const until = fullUntil(run.limits, now, source, leadConnection(office));
  if (!until || run.limitWait || office.id !== run.officeId || !canSeparate(run)) return;
  const wait: LimitWait = { id: crypto.randomUUID(), source, at: now, until };
  const profile = leadConnection(office);
  if (profile !== undefined) wait.cliProfile = profile;
  if (text === undefined) return wait;
  const target = targetOf(office);
  if (!target || !canContinue(office, run, auth) || !validFollowUp(text)) return;
  wait.send = { text: text.trim(), target, team: workflowTeam(office, auth), anchor: anchor(office, run) };
  return wait;
}

export function waitStatus(wait: LimitWait, office: Office, run: OfficeRun, auth: string, now: number) {
  if (wait.cliProfile !== leadConnection(office)) return "changed";
  if (!wait.send) return now >= wait.until ? "ready" : "resting";
  if (wait.claimedAt !== undefined) return "claimed";
  if (now < wait.at || !canContinue(office, run, auth) || !sameTarget(wait.send.target, targetOf(office)) ||
      wait.send.team !== workflowTeam(office, auth) || wait.send.anchor !== anchor(office, run) ||
      limitSource(office) !== wait.source || fullUntil(run.limits, wait.at, wait.source, wait.cliProfile) !== wait.until || !validFollowUp(wait.send.text)) return "changed";
  if (now >= wait.until + GRACE_MINUTES * MINUTE) return "expired";
  return now >= wait.until ? "due" : "scheduled";
}

// 呼び出し側が定期実行の窓間ロックを持つ。記録に失敗したら指示を渡さない。
export function claimLimitWait(expected: string, office: Office, run: OfficeRun, saved: Office | undefined,
  auth: string, savedAuth: string, opened: readonly string[] | undefined, now: number,
  persist: (next: OfficeRun) => boolean) {
  const wait = run.limitWait;
  if (!saved || !wait?.send || expected !== wait.id || waitStatus(wait, office, run, auth, now) !== "due" ||
      waitStatus(wait, saved, run, savedAuth, now) !== "due") return "changed";
  if (opened?.filter((id) => id === office.id).length !== 1) return "windows";
  const next = { ...run, limitWait: { ...wait, claimedAt: now } };
  if (!persist(next)) return "unsaved";
  return "claimed";
}
