import type { Office, OfficeRun } from "./types";

// 保留中の確認・実行許可・委任・次の指示を質問への答えとして扱わない。
export function ordinaryQuestion(office: Office, run: OfficeRun) {
  const leads = office.staff.filter((s) => s.lead);
  if (leads.length !== 1 || run.officeId !== office.id || run.busy || run.approval || run.permissions.length ||
      run.pending?.length || run.awaiting.length || run.reports.length || run.interruption || run.limitWait ||
      run.rewind?.files === "pending" || run.rewind?.files === "unknown" ||
      ["running","waiting"].includes(run.routineResults?.[0]?.state ?? "")) return;
  const lead = leads[0].id;
  const items = run.log.filter((m) => m.kind === "question" && !m.answered);
  const item = items[0];
  if (items.length !== 1 || item.staffId !== lead || !item.id || !item.text.trim() || item.workOnly || item.publication ||
      item.stopped || run.log.filter((m) => m.id === item.id).length !== 1 || !run.staff[lead] ||
      Object.entries(run.staff).some(([id,s]) => s.status === "working" || (id !== lead && s.status === "waiting"))) return;
  return item;
}
