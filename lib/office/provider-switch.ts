import type { AppSettings, Provider } from "../types";
import type { CliEntry } from "../tauri";
import { loadRoutines } from "../routines";
import { finished, readWorkflows } from "../workflow";
import { agentName, agentTitle, knownAgent, numberAgents } from "./agents";
import { modelKey } from "./composer-drafts";
import type { OfficeKey } from "./i18n";
import { acpProvider, copyModelChoice, isModelChoice, modelTitle, namedProvider, setStaffChoice, staffChoice, type ChatModel, type ModelChoice } from "./model-options";
import { initialAgent } from "./new-chat";
import { limitFallback } from "./turn-model";
import type { Office, Staff } from "./types";

export type ProviderSelection = { choice: ModelChoice; keep: boolean };

export const GLIMMER_NAME = "muse-glimmer-1.5";
export const GLIMMER_ID = `opencode:ollama/${GLIMMER_NAME}` as const;

type Translate = (key: OfficeKey, vars?: Record<string, string | number>) => string;

// 割り当て直すと宛先の番号は変わるため、担当の固定 ID を使う。
function connectionKey(staff: Staff, provider: Provider, profile?: string) {
  return JSON.stringify([staff.id, provider, profile]);
}

export function previousModel(office: Office, staff: Staff, provider: Provider, profile?: string) {
  const choice = office.previousModels?.[connectionKey(staff, provider, profile)];
  return isModelChoice(choice, provider) && !choice.ultrathink ? copyModelChoice(choice) : undefined;
}

export function pickerTitle(id: ChatModel, t: Translate, compact = false) {
  if (id === GLIMMER_ID) return t("picker.glimmer");
  const provider = id.slice(0, -1);
  return id.endsWith(":") && namedProvider(provider)
    ? t(acpProvider(provider) ? "model.session" : "model.titleDefault", { name: agentTitle(provider) })
    : modelTitle(id, compact);
}

export function pickerLabel(choice: ModelChoice, t: Translate, bars = false) {
  return [pickerTitle(choice.model, t), !bars && choice.effort && t(`picker.level.${choice.effort}`),
    choice.ultrathink && t("picker.ultrathink"), choice.contextWindow && t(`picker.context.${choice.contextWindow}`),
    choice.thinking === undefined ? null : t(choice.thinking ? "picker.thinkingOn" : "picker.thinkingOff"),
  ].filter(Boolean).join(" · ");
}

export function connectionName(provider: Provider, profileName?: string) {
  return agentTitle(provider) + (profileName ? " · " + profileName : "");
}

export function switchLabel(provider: Provider, profileName: string | undefined, model: ChatModel | undefined, t: Translate) {
  const name = connectionName(provider, profileName);
  if (!model) return t("picker.switch", { name });
  // Glimmer は、押して何が使えるようになるかが分かるよう、モデルの名前を先に出す（第7回 監査 R7-15）
  if (model === GLIMMER_ID) return t("picker.switchGlimmer", { name, model: t("picker.glimmer") });
  if (model === "codex-default" || model === "live:default" || model === provider + ":")
    return t("picker.switch", { name: t(acpProvider(provider) ? "model.session" : "model.titleDefault", { name }) });
  return t("picker.switchModel", { name, model: pickerTitle(model, t, true) });
}

function scheduleNote(id: string, t: Translate) {
  const scheduled = loadRoutines().some(r => r.target?.id === id && r.reviewedTeam && r.enabled &&
    !(r.schedule.type === "once" && r.schedule.lastFiredAt !== undefined));
  try {
    if (scheduled || readWorkflows().some(r => !finished(r) && r.target.id === id && r.approved?.target.id === id))
      return "\n" + t("model.scheduleNote");
  } catch {
    // 手順の保存が読めない場合は、予約があると断定しない。
  }
  return "";
}

export function modelChangeText(office: Office, staff: Staff, choice: ModelChoice, settings: AppSettings, t: Translate) {
  const agent = staff.lead ? agentTitle(staff.provider) : agentName(office, staff);
  const alternate = limitFallback(staff, choice, settings);
  return t("model.confirm", { name: office.name, model: pickerLabel(choice, t), agent }) +
    (alternate ? "\n" + t("model.limitNote", { model: pickerTitle(alternate, t) }) : "") + scheduleNote(office.id, t);
}

export function providerChangeText(office: Office, recipient: Staff, provider: Provider, entry: CliEntry | undefined,
  t: Translate, previousName?: string, selection?: ProviderSelection) {
  const agent = connectionName(recipient.provider, recipient.cliProfile ? previousName ?? t("profile.missing") : undefined);
  const next = connectionName(provider, entry?.name ?? (provider === recipient.provider ? t("profile.default") : undefined));
  const model = selection ? "\n" + t("picker.changeKeep", { model: pickerLabel(selection.choice, t) }) : "";
  const details = model + scheduleNote(office.id, t);
  if (provider === recipient.provider) return t("model.changeProvider", { name: office.name, agent, next }) + details;
  const hint = recipient.cliProfile && !previousName ? "" :
    t(previousModel(office, recipient, provider, entry?.id) ? "picker.switchLater" : "picker.switchBack", { agent });
  const message = t("picker.changeProvider", { next, hint }) + details;
  return recipient.lead ? message : agentName(office, recipient) + "\n" + message;
}

export function switchProvider(office: Office, recipient: Staff, provider: Provider, profile: string | undefined,
  settings: Pick<AppSettings, "authMode" | "codexWsl">, selection?: ProviderSelection) {
  if (!knownAgent(provider) || !office.staff.includes(recipient) ||
      (provider === recipient.provider && profile === recipient.cliProfile)) return null;
  if (profile && (settings.authMode !== "subscription" || (provider === "codex" && settings.codexWsl !== undefined))) return null;
  if (selection && (!selection.keep || !isModelChoice(selection.choice, provider) || selection.choice.ultrathink ||
      (provider === "claude" && settings.authMode !== "subscription"))) return null;
  const switching = profile !== undefined || recipient.cliProfile !== undefined;
  // 使用中の設定は名簿だけに持ち、今回だけの指定や上限時の代替は記録しない。
  const previousModels = { ...office.previousModels };
  const normal = staffChoice(recipient);
  if (normal) previousModels[connectionKey(recipient, recipient.provider, recipient.cliProfile)] = copyModelChoice(normal);
  delete previousModels[connectionKey(recipient, provider, profile)];
  let updated: Staff = { ...recipient, provider, cliProfile: profile, modelChoice: undefined };
  const choice = selection?.choice ?? initialAgent(provider).choice;
  if (choice) updated = setStaffChoice(updated, choice);
  // AI を替えたら、採番後の宛先にも前の一時指定を残さない。
  const next = numberAgents({ ...office, previousModels, ...(switching ? { autoLevel: "ask" as const, autoMode: false } : {}),
    staff: office.staff.map(member => member === recipient ? updated : member), updatedAt: Date.now() });
  return { next, picked: null, key: modelKey(next, next.staff[office.staff.indexOf(recipient)]) };
}
