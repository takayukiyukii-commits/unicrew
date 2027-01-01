import { preservePreference } from "./preference-repair";
import type { Provider } from "../types";
import { isPermissionLevel, resolvePermission, type PermissionLevel } from "../project-settings";
import { preferenceKey, preferencesChanged, preferencesPrefix, readProjectRaw, sameProjectTarget, type ProjectTarget } from "../project-preferences";
import { knownAgent, numberAgents } from "./agents";
import { isModelChoice, isModelProvider, namedProvider, selectable, setStaffChoice, type ModelChoice, type ModelRow } from "./model-options";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { AutoLevel, Office } from "./types";

export interface StartAgent { provider: Provider; choice?: ModelChoice }
export interface StartDefaults { agent?: StartAgent; permission?: PermissionLevel }
export interface StartSnapshot { folder: string | null; shared: string | null | undefined; project: string | null | undefined }
export const sharedStartKey = preferencesPrefix + "newChat";
export const projectStartKey = (root?: string | null) => {
  const key = preferenceKey(root);
  return key ? sharedStartKey + "." + key.slice(preferencesPrefix.length) : null;
};
export const permissions: Record<AutoLevel, PermissionLevel> = { ask: "ask", tools: "mostlyAuto", full: "fullAuto" };
const modes: Record<PermissionLevel, AutoLevel> = { ask: "ask", mostlyAuto: "tools", fullAuto: "full" };

export function initialAgent(provider: Provider): StartAgent {
  if (provider === "claude") return { provider, choice: { model: "sonnet" } };
  if (provider === "codex") return { provider, choice: { model: "codex-default" } };
  if (namedProvider(provider)) return { provider, choice: { model: `${provider}:` } };
  return { provider };
}

function only(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key) => keys.includes(key));
}

export function validStartAgent(value: unknown): value is StartAgent {
  if (!only(value, ["provider", "choice"]) || !knownAgent(value.provider)) return false;
  if (!isModelProvider(value.provider)) {
    if (value.choice === undefined) return true;
    if (!namedProvider(value.provider)) return false;
  }
  return only(value.choice, ["model", "effort", "contextWindow", "thinking"]) && isModelChoice(value.choice, value.provider);
}

export function startDefaults(raw: string | null | undefined): StartDefaults | null {
  if (raw === null) return {};
  if (!raw) return null;
  try {
    const prefs: unknown = JSON.parse(raw);
    if (!only(prefs, ["agent", "permission"]) ||
      (prefs.agent !== undefined && !validStartAgent(prefs.agent)) ||
      (prefs.permission !== undefined && !isPermissionLevel(prefs.permission))) return null;
    return prefs as StartDefaults;
  } catch { return null; }
}

export function startSnapshot(folder: string | null): StartSnapshot {
  return { folder, shared: readProjectRaw(sharedStartKey), project: readProjectRaw(projectStartKey(folder)) };
}

export function currentSnapshot(snapshot: StartSnapshot) {
  const latest = startSnapshot(snapshot.folder);
  return latest.shared === snapshot.shared && latest.project === snapshot.project;
}

export function startSelection(snapshot: StartSnapshot, once?: StartAgent, ceiling?: PermissionLevel) {
  const shared = startDefaults(snapshot.shared);
  const project = startDefaults(snapshot.project);
  if (!shared || !project || (once && !validStartAgent(once))) return null;
  const { level } = resolvePermission({ project: project.permission, global: shared.permission, ceiling });
  return { agent: once ?? project.agent ?? shared.agent ?? initialAgent("claude"), level: modes[level] };
}

/** この場所で始める会話の度合い。本人が PC で決めた設定（プロジェクト → 共通）を、most までに抑える。読めなければ、毎回聞く。 */
export const startLevel = (folder: string | null, most: AutoLevel = "full"): AutoLevel =>
  startSelection(startSnapshot(folder), undefined, permissions[most])?.level ?? "ask";

type Setting = { key: "agent"; value?: StartAgent } | { key: "permission"; value?: PermissionLevel };
type Scope = { shared: true } | { target: ProjectTarget; offices: Office[] };

export function changeStart(snapshot: StartSnapshot, scope: Scope, setting: Setting, confirmed?: AutoLevel) {
  const local = "target" in scope;
  const key = local ? projectStartKey(snapshot.folder) : sharedStartKey;
  if (!key || (local && (scope.target.root !== snapshot.folder || !sameProjectTarget(scope.target, scope.offices)))) return "missing";
  const before = startDefaults(local ? snapshot.project : snapshot.shared);
  if (!before) return "invalid";
  const after = { ...before };
  if (setting.value === undefined) delete after[setting.key];
  else if (setting.key === "permission") after.permission = setting.value;
  else after.agent = setting.value;
  const raw = JSON.stringify(after);
  if (!startDefaults(raw)) return "invalid";
  if (setting.key === "permission") {
    // 共通に戻す場合でも、確認を省く設定に変わるなら同じ注意を出す。
    const permission = local ? startDefaults(snapshot.shared)?.permission : undefined;
    if (local && !startDefaults(snapshot.shared)) return "invalid";
    const next = modes[after.permission ?? permission ?? "ask"];
    if (next !== "ask" && confirmed !== next) return "confirm";
  }
  if (!currentSnapshot(snapshot)) return "conflict";
  try {
    if (raw === "{}") localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  } catch { return "failed"; }
  window.dispatchEvent(new Event(preferencesChanged));
  return "saved";
}

/** 読み取れない設定は原文を退避できた場合だけ戻す。共通設定から高い権限を継がせない。 */
export function repairStart(snapshot: StartSnapshot, scope: Scope) {
  const local = "target" in scope;
  const key = local ? projectStartKey(snapshot.folder) : sharedStartKey;
  const raw = local ? snapshot.project : snapshot.shared;
  if (!key || (local && (scope.target.root !== snapshot.folder || !sameProjectTarget(scope.target, scope.offices)))) return "missing";
  if (typeof raw !== "string" || startDefaults(raw)) return "invalid";
  if (!currentSnapshot(snapshot)) return "conflict";
  try {
    if (!preservePreference(key, raw)) return "repairFailed";
    if (!currentSnapshot(snapshot)) return "conflict";
    if (local) localStorage.setItem(key, JSON.stringify({ permission: "ask" }));
    else localStorage.removeItem(key);
  } catch { return "repairFailed"; }
  window.dispatchEvent(new Event(preferencesChanged));
  return "saved";
}

/** 担当1人から始まる会話の形。 */
export function soloOffice(name: string, workspace: string, agent: StartAgent, level: AutoLevel): Office {
  const basic = buildOffice({ name, workspace, provider: agent.provider, template: OFFICE_TEMPLATES[0] });
  const first = basic.staff.find((s) => s.lead)!;
  const lead = agent.choice ? setStaffChoice(first, agent.choice) : first;
  return numberAgents({ ...basic, agentNumbers: {}, tagline: "", departments: [], staff: [lead],
    autoLevel: level, autoMode: level === "full" });
}

/** 既存の会話や分岐、予約や別の作業場所を作る処理からは呼ばない。 */
export async function newConversation(input: {
  name: string; snapshot: StartSnapshot; rows: readonly ModelRow[]; once?: StartAgent; ceiling?: PermissionLevel;
  confirm: (level: AutoLevel, agent: StartAgent) => boolean | Promise<boolean>;
}) {
  const { snapshot, once, rows, name, ceiling } = input;
  const workspace = snapshot.folder;
  const resolved = startSelection(snapshot, once, ceiling);
  if (!workspace || !workspace.trim() || !resolved) return "invalid";
  if (!currentSnapshot(snapshot)) return "conflict";
  const { agent, level } = resolved;
  if (agent.choice && !namedProvider(agent.provider) && !selectable(rows, agent.choice)) return "model";
  if (level !== "ask" && await input.confirm(level, agent) !== true) return "cancelled";
  if (!currentSnapshot(snapshot)) return "conflict";
  return soloOffice(name, workspace, agent, level);
}
