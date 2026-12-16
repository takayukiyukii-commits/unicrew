import { stampedName } from "./agents";
import type { Office, OfficeRun, ThreadLine } from "./types";

// 旧記録の fromLead・memberName の値は氏名なので表示・再送に使わない。
export function requestSender(line: ThreadLine) {
  return line.role === "in" && line.sender ? stampedName(line.sender) : null;
}

export function memberAt(line: ThreadLine | undefined, current: string) {
  return line?.agent ? stampedName(line.agent) : current;
}

export function assignedWork(office: Office, run: OfficeRun) {
  if (run.officeId !== office.id) return [];
  return office.staff.flatMap((member) => {
    if (member.lead) return [];
    const state = run.staff[member.id];
    const lines = run.threads?.[member.id] ?? [];
    const live = state?.status === "working" || state?.status === "waiting";
    if (!live && !lines.length) return [];
    const request = [...lines].reverse().find((line) => line.role === "in" || line.role === "direct");
    const failed = !live && lines.at(-1)?.role === "system";
    return [{ member, state, lines, request, live, failed }];
  }).sort((a, b) => Number(b.live) - Number(a.live) || (b.lines.at(-1)?.at ?? 0) - (a.lines.at(-1)?.at ?? 0));
}
