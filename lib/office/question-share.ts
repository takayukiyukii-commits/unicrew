// T3 Code 64fe9a63 apps/server/src/mcp/toolkits/thread/tools.ts の質問と許可の分離を参考にした。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { agentName, agentSessionKey } from "./agents";
import { canQuoteLine } from "./shareable";
import { loadOffices, savedConversation } from "./store";
import type { BossMessage, Office, OfficeRun, Staff } from "./types";
import type { ConversationCall } from "./conversation-tools";

// 窓をまたいで権限を持ち越さない。回答は原稿に使えるだけで、元の会話には書き込まない。
type Share = {
  id: string; source: string; sourceKey: string; question: BossMessage;
  target: string; targetKey: string; label: string; answer?: string;
};
let pending: Share | null = null;
const listeners = new Set<() => void>();
export function watchShare(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const currentShare = () => pending;
function update(value: Share | null) {
  pending = value;
  listeners.forEach((fn) => fn());
}
export function stopShare(id?: string) {
  if (pending && (!id || pending.id === id)) update(null);
}
function identity(o: Office) {
  const leads = o.staff.filter((s) => s.lead);
  return leads.length === 1 ? JSON.stringify([o.id, o.createdAt, o.name, agentSessionKey(o, leads[0])]) : "";
}
export function destination(o: Office) {
  const lead = o.staff.find((s) => s.lead);
  if (!lead || !["claude", "codex"].includes(lead.provider) || !identity(o)) return null;
  return { key: identity(o), label: o.name + " · " + agentName(o, lead) };
}
function valid(s: Share) {
  const offices = loadOffices();
  const source = offices.filter((o) => o.id === s.source);
  const target = offices.filter((o) => o.id === s.target);
  if (source.length !== 1 || target.length !== 1 || s.source === s.target ||
      identity(source[0]) !== s.sourceKey || destination(target[0])?.key !== s.targetKey) return false;
  try {
    const run: OfficeRun = JSON.parse(savedConversation(source[0]) ?? "null");
    if (run?.officeId !== s.source || run.approval || run.permissions?.length) return false;
    const matches = run.log.filter((m) => m.id === s.question.id);
    const q = matches[0];
    return matches.length === 1 && q.kind === "question" && !q.answered && canQuoteLine(source[0],q,8000) && q.text === s.question.text &&
      q.staffId === s.question.staffId && q.at === s.question.at;
  } catch { return false; }
}
export function shareQuestion(source: Office, question: BossMessage, target: Office) {
  const dest = destination(target);
  if (pending && !valid(pending)) stopShare();
  if (pending || !dest || question.kind !== "question" || question.answered || !question.text.trim() ||
      !canQuoteLine(source,question,8000) || !identity(source)) return false;
  const share = { id: crypto.randomUUID(), source: source.id, sourceKey: identity(source), question: { ...question },
    target: target.id, targetKey: dest.key, label: dest.label };
  if (!valid(share)) return false;
  update(share);
  return true;
}
export function requestForTurn(office: Office, staff: Staff) {
  return pending && !pending.answer && staff.lead && pending.target === office.id &&
    pending.targetKey === identity(office) && valid(pending) ? pending.id : undefined;
}
export function takeAnswer(id: string) {
  if (!pending || pending.id !== id || !pending.answer || !valid(pending)) return null;
  const answer = pending.answer;
  stopShare(id);
  return answer;
}
export function questionTool(call: Pick<ConversationCall, "action" | "arguments">,
  turn: { sharedId?: string; readId?: string }, office: Office, staff: Staff): [boolean, string] {
  const unavailable: [boolean, string] = [false, "No shared question available for this turn."];
  const s = pending;
  if (!s || turn.sharedId !== s.id || requestForTurn(office, staff) !== s.id) return unavailable;
  const args = call.arguments;
  if (call.action === "question_read" && !Object.keys(args).length) {
    turn.readId = s.id;
    return [true, JSON.stringify({ requestId: s.id, question: s.question.text })];
  }
  if (call.action !== "question_answer" || Object.keys(args).length !== 2 || turn.readId !== s.id ||
      args.requestId !== s.id || typeof args.answer !== "string" || !args.answer.trim() ||
      args.answer.length > 4000 || args.answer.includes("\0")) return unavailable;
  update({ ...s, answer: args.answer });
  return [true, "Draft returned for the user to review. No message was sent or permission granted."];
}
