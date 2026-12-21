import type { AppSettings, ModelId } from "../types";
import { agentAddress } from "./agents";
import { fullUntil } from "./limit-wait";
import { claudeAliases, isAlias, isModelProvider, namedProvider, setStaffChoice, staffChoice, type ModelChoice } from "./model-options";
import { canSeparate } from "./projects";
import type { Office, OfficeRun, Staff } from "./types";

export const turnModels = claudeAliases;
export type TurnPick = ModelChoice & { suggestion?: ModelId; address?: string };
export const validTurnModel = isAlias;

export function limitFallback(staff: Staff, normal: ModelChoice | null, settings: AppSettings) {
  const alternate = settings.limitFallbackModel;
  return staff.lead && staff.provider === "claude" && normal && isAlias(alternate) && alternate !== normal.model
    ? alternate : undefined;
}

// 返答を待つ間の追記や予約を、別モデルの一通に変更しない。
export function turnChoice(office: Office, run: OfficeRun, settings: AppSettings, now: number, staffId?: string) {
  const staff = office.staff.find((s) => staffId === undefined ? s.lead : s.id === staffId);
  if (!office.workspace || run.officeId !== office.id || !staff || (!isModelProvider(staff.provider) && !namedProvider(staff.provider)) ||
      (staff.provider === "claude" && settings.authMode !== "subscription") || !canSeparate(run) || !run.staff[staff.id] ||
      (run.limitWait && !run.limitWait.claimedAt)) return;
  const normal = staffChoice(staff);
  const alternate = limitFallback(staff, normal, settings);
  const common = { normal, usual: normal?.model, address: agentAddress(staff) };
  if (alternate) {
    const until = fullUntil(run.limits, now, "claude", staff.cliProfile);
    if (until) return { ...common, suggested: alternate, until };
  }
  return { ...common, suggested: normal?.model, until: 0 };
}

export function turnPick(choice: ReturnType<typeof turnChoice>, picked: ModelChoice | null): TurnPick | undefined {
  if (!choice) return;
  if (picked) return { ...picked, address: choice.address };
  if (choice.until && isAlias(choice.suggested)) {
    return { model: choice.suggested, suggestion: choice.suggested, address: choice.address };
  }
}

/** 送る瞬間の名簿だけを変える。ほかの AI や次の返答に持ち越さない。 */
export function withTurnModel(office: Office, model: ModelChoice | ModelId, recipient?: Staff): Office {
  const choice = typeof model === "string" ? { model } : model;
  return { ...office, staff: office.staff.map((s) => (recipient ? s === recipient : s.lead) ? setStaffChoice(s, choice) : s) };
}
