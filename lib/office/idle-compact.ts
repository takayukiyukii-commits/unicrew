import { canCompact } from "./engine";
import { LONG_INPUT, validSample } from "./context-sample";
import { handoffWindow } from "./conversation-fork";
import { canSeparate } from "./projects";
import type { Office, OfficeRun } from "./types";

export const COMPACT_WARNING_MS = 20_000;

/** 実際の最後の入力だけを見る。1回の作業の累積や、古い/失敗した返事は使わない。 */
export function idleReply(office: Office, run: OfficeRun) {
  const lead = office.staff.find(s => s.lead);
  const rt = lead && run.staff[lead.id];
  const sample = rt?.context;
  const reply = run.log.at(-1);
  const request = run.log.at(-2);
  if (lead?.provider !== "claude" || !canCompact(run,office) || !canSeparate(run) ||
      run.importedChat || run.pausedRequests?.length || run.reviewRoster ||
      !validSample(sample) || sample.tokens < LONG_INPUT ||
      reply?.kind !== "lead" || reply.staffId !== lead.id || reply.workOnly || reply.stopped || reply.publication ||
      request?.kind !== "boss" || !request.instruction || request.manualAttachment || request.steering ||
      sample.turns.at(-1)?.reply !== reply.id || sample.turns.at(-1)?.question !== request.id ||
      request.text.trim().toLowerCase() === "/compact" || Object.values(run.staff).some(s => s.providerTasks?.length)) return;
  return { id: reply.id, window: handoffWindow(office,run) };
}

export function dueForIdleCompact(office: Office, run: OfficeRun, now: number, before: number) {
  const window = idleReply(office, run)?.window;
  return !!window && before === window.end && now >= Math.max(window.start,window.received) && now < before;
}
