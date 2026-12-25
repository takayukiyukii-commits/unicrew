import { agentAddress, taskKind } from "./agents";
import { isExtraModel, namedModel, staffChoice } from "./model-options";
import { findStaffByAddress } from "./protocol";
import { taskSnapshot, maxWait, taskRoles } from "./delegated-task";
import type { Office, OfficeRun, Staff } from "./types";

// この会話の依頼先だけを返す。個別の指示・自由記述のモデル名・他の会話の情報は含めない。
export function delegationOptions(office: Office, run: OfficeRun, caller: Staff, args: Record<string, unknown>) {
  if (office.id !== run.officeId || !caller.lead || !office.staff.includes(caller) ||
      !run.staff[caller.id]?.started || run.staff[caller.id].status !== "working" ||
      !args || typeof args !== "object" || Array.isArray(args) ||
      Object.keys(args).some(k => k !== "search" && k !== "offset")) return null;
  const { search = "", offset = 0 } = args;
  if (typeof search !== "string" || search.length > 100 || typeof offset !== "number" ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > office.staff.length) return null;
  const needle = search.trim().toLowerCase();
  const targets = office.staff.flatMap(s => {
    const address = agentAddress(s);
    const state = run.staff[s.id];
    if (!state || !address || address.length > 256 || findStaffByAddress(office, address) !== s) return [];
    const choice = staffChoice(s);
    const model = !choice ? "unknown" : namedModel(choice.model)
      ? (choice.model === s.provider + ":" ? "session-default" : "custom")
      : isExtraModel(choice.model) ? "custom" : choice.model;
    const job = taskKind(s);
    if (![s.provider, model, job, address].some(v => v.toLowerCase().includes(needle))) return [];
    return [{ address, provider: s.provider, configuredModel: model, effort: choice?.effort,
      job, status: state.status, task: taskSnapshot(office, run, s) ?? undefined,
      awaitingReport: run.awaiting.includes(s.id) && !run.reports.some(r => r.staffId === s.id && !r.uncertain) }];
  });
  const end = offset + 10;
  return JSON.stringify({ scope: "current-conversation", availabilityChecked: false,
    delegation: "[[依頼:address]]…[[/依頼]]", reports: "automatic",
    delegate_task: { roles: taskRoles, modes: ["async","wait"], maxTimeoutMs: maxWait,
      runtimeModes: ["inherit","approval-required"], canElevate: false },
    targets: targets.slice(offset, end), nextOffset: targets.length > end ? end : null });
}
