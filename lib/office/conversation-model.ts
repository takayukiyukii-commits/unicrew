import { loadSettings } from "../storage";
import type { AppSettings, ModelId } from "../types";
import { sameConversations } from "../worktree-cleanup";
import { isRunCurrent, loadOffices, saveOffices } from "./store";
import { isModelChoice, sameModel, type ModelChoice } from "./model-options";
import { turnChoice, withTurnModel } from "./turn-model";
import type { Office, OfficeRun } from "./types";

// 「この1回」の選択ではここを通らない。予定に記録した名簿や、動作中の接続も書き換えない。
// current は、run を読んだ後に別の窓が会話を進めていないか。画面に出していない会話では、読んだ側が照合する。
export function saveConversationModel(office: Office, run: OfficeRun, list: Office[], settings: AppSettings, model: ModelId | ModelChoice, staffId?: string,
  current: (id: string) => boolean = isRunCurrent) {
  const now = Date.now();
  const recipients = office.staff.filter((s) => staffId === undefined ? s.lead : s.id === staffId);
  const recipient = recipients[0];
  const selection = typeof model === "string" ? { model } : model;
  if (recipients.length !== 1 || !recipient || !isModelChoice(selection, recipient.provider) || selection.ultrathink || !current(office.id) || list.find((o) => o.id === office.id) !== office ||
      office.staff.filter((s) => s.lead).length !== 1) return null;
  for (const active of [settings, loadSettings()]) {
    const choice = turnChoice(office, run, active, now, recipient.id);
    if (!choice || sameModel(choice.normal, selection)) return null;
  }
  if (!sameConversations(loadOffices(), list)) return null;
  const next = { ...withTurnModel(office, selection, recipient), updatedAt: now };
  const revised = list.map((item) => item.id === office.id ? next : item);
  return saveOffices(revised) ? { next, revised } : null;
}
