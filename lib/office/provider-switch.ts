import { PROVIDER_LABELS, type AppSettings, type Provider } from "../types";
import { knownAgent, numberAgents } from "./agents";
import { modelKey } from "./composer-drafts";
import { autoLevelOf } from "./engine";
import type { OfficeKey } from "./i18n";
import { acpProvider, copyModelChoice, isModelChoice, modelTitle, namedProvider, restorablePick, setStaffChoice, staffChoice, type ChatModel, type ModelChoice } from "./model-options";
import { initialAgent } from "./new-chat";
import type { Office, Staff } from "./types";

export type ProviderSelection = { choice: ModelChoice; keep: boolean };

type Translate = (key: OfficeKey, vars?: Record<string, string | number>) => string;

export function pickerTitle(id: ChatModel, t: Translate) {
  const provider = id.slice(0, -1);
  return id.endsWith(":") && namedProvider(provider)
    ? t(acpProvider(provider) ? "model.session" : "model.titleDefault", { name: PROVIDER_LABELS[provider] })
    : modelTitle(id);
}

export function pickerLabel(choice: ModelChoice, t: Translate, bars = false) {
  return [pickerTitle(choice.model, t), !bars && choice.effort && t(`picker.level.${choice.effort}`),
    choice.ultrathink && t("picker.ultrathink"), choice.contextWindow && t(`picker.context.${choice.contextWindow}`),
    choice.thinking === undefined ? null : t(choice.thinking ? "picker.thinkingOn" : "picker.thinkingOff"),
  ].filter(Boolean).join(" · ");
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
  let picked = null;
  if (selection) {
    const { choice, keep } = selection;
    if (!isModelChoice(choice, provider) || (provider === "claude" && settings.authMode !== "subscription")) return null;
    if (keep) {
      if (choice.ultrathink) return null;
      updated = setStaffChoice(updated, choice);
    } else {
      if (!restorablePick(provider, switching || autoLevelOf(office) === "ask", staffChoice(updated), choice)) return null;
      picked = copyModelChoice(choice);
    }
  }
  // AI の変更で宛先の番号が変わるため、今回の指定は採番後の宛先に結び付ける。
  const next = numberAgents({ ...office, ...(switching ? { autoLevel: "ask" as const, autoMode: false } : {}),
    staff: office.staff.map(member => member === recipient ? updated : member), updatedAt: Date.now() });
  return { next, picked, key: modelKey(next, next.staff[office.staff.indexOf(recipient)]) };
}
