import type { AppSettings, Provider } from "../types";
import { agentName, agentTitle, knownAgent, numberAgents } from "./agents";
import { modelKey } from "./composer-drafts";
import type { OfficeKey } from "./i18n";
import { acpProvider, isModelChoice, modelTitle, namedProvider, setStaffChoice, type ChatModel, type ModelChoice } from "./model-options";
import { initialAgent } from "./new-chat";
import type { Office, Staff } from "./types";

export type ProviderSelection = { choice: ModelChoice; keep: boolean };

type Translate = (key: OfficeKey, vars?: Record<string, string | number>) => string;

export function pickerTitle(id: ChatModel, t: Translate) {
  const provider = id.slice(0, -1);
  return id.endsWith(":") && namedProvider(provider)
    ? t(acpProvider(provider) ? "model.session" : "model.titleDefault", { name: agentTitle(provider) })
    : modelTitle(id);
}

export function pickerLabel(choice: ModelChoice, t: Translate, bars = false) {
  return [pickerTitle(choice.model, t), !bars && choice.effort && t(`picker.level.${choice.effort}`),
    choice.ultrathink && t("picker.ultrathink"), choice.contextWindow && t(`picker.context.${choice.contextWindow}`),
    choice.thinking === undefined ? null : t(choice.thinking ? "picker.thinkingOn" : "picker.thinkingOff"),
  ].filter(Boolean).join(" · ");
}

export function providerChangeText(office: Office, recipient: Staff, provider: Provider, profileName: string | undefined, t: Translate) {
  const agent = agentTitle(recipient.provider);
  const next = agentTitle(provider) + (profileName !== undefined || recipient.cliProfile ? " · " + (profileName ?? t("profile.default")) : "");
  if (provider === recipient.provider) return t("model.changeProvider", { name: office.name, agent, next });
  const message = t("picker.changeProvider", { agent, next });
  return recipient.lead ? message : agentName(office, recipient) + "\n" + message;
}

export function switchProvider(office: Office, recipient: Staff, provider: Provider, profile: string | undefined,
  settings: Pick<AppSettings, "authMode" | "codexWsl">, selection?: ProviderSelection) {
  if (!knownAgent(provider) || !office.staff.includes(recipient) ||
      (provider === recipient.provider && profile === recipient.cliProfile)) return null;
  if (profile && (settings.authMode !== "subscription" || (provider === "codex" && settings.codexWsl !== undefined))) return null;
  const switching = profile !== undefined || recipient.cliProfile !== undefined;
  let updated: Staff = { ...recipient, provider, cliProfile: profile };
  if (provider !== recipient.provider) {
    updated.modelChoice = undefined;
    const initial = initialAgent(provider).choice;
    if (initial) updated = setStaffChoice(updated, initial);
  }
  if (selection) {
    const { choice } = selection;
    if (!selection.keep || !isModelChoice(choice, provider) || choice.ultrathink ||
        (provider === "claude" && settings.authMode !== "subscription")) return null;
    updated = setStaffChoice(updated, choice);
  }
  // AI を替えたら、採番後の宛先にも前の一時指定を残さない。
  const next = numberAgents({ ...office, ...(switching ? { autoLevel: "ask" as const, autoMode: false } : {}),
    staff: office.staff.map(member => member === recipient ? updated : member), updatedAt: Date.now() });
  return { next, picked: null, key: modelKey(next, next.staff[office.staff.indexOf(recipient)]) };
}
