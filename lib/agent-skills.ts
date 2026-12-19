// T3 Code 64fe9a63 packages/shared/src/projectSettings.ts と agentTools.ts に基づく。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { chatPreferenceKey, sameProjectTarget, type ToolScope, type ToolOffice, saveSharedSection, preferencesPrefix, projectRoot, readProjectRaw, saveProjectSection, sectionPreferenceKey,
  type ProjectTarget } from "./project-preferences";
import type { Office } from "./office/types";

export const skillPreferences = preferencesPrefix + "skills.all";
export type SkillRules = Record<string, boolean>; // true で隠す。false はこのプロジェクトでは CLI の指定に任せる。
type Raw = string | null | undefined;
export type SkillSnapshot = { shared: Raw; project: Raw; chat?: Raw };
export type SkillState = "inherit" | "cli" | "off";
const size = (name: string) => new TextEncoder().encode(name).length;

export function validSkillName(name: string) {
  return name.length <= 128 && size(name) <= 128 && /^[\p{L}\p{N}_-][\p{L}\p{N}._:-]*$/u.test(name) &&
    !/[.:]$|::/u.test(name) && !["constructor", "__proto__", "prototype"].includes(name.toLowerCase());
}

export function parseSkillRules(raw: Raw): SkillRules | null {
  if (raw === null) return {};
  if (!raw || raw.length > 16384) return null;
  try {
    const obj: unknown = JSON.parse(raw);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    const names = Object.keys(obj);
    if (names.length > 64 || new Set(names.map((n) => n.toLowerCase())).size !== names.length ||
      !Object.entries(obj).every(([n, v]) => validSkillName(n) && typeof v === "boolean") ||
      names.reduce((sum, n) => sum + size(n), 0) > 2048) return null;
    return obj as SkillRules;
  } catch { return null; }
}

export function disabledSkills(shared: SkillRules, project: SkillRules, chat: SkillRules = {}) {
  const off = new Map<string, string>();
  for (const [name, hidden] of [...Object.entries(shared), ...Object.entries(project), ...Object.entries(chat)]) {
    const lower = name.toLowerCase();
    if (hidden) off.set(lower, off.get(lower) ?? name);
    else off.delete(lower);
  }
  const names = [...off.values()].sort();
  return names.length <= 64 && names.reduce((sum, n) => sum + size(n), 0) <= 2048 ? names : null;
}

export function skillSnapshot(root?: string | null): SkillSnapshot {
  return { shared: readProjectRaw(skillPreferences), project: readProjectRaw(sectionPreferenceKey(root, "skills")) };
}

export function effectiveSkills(snap: SkillSnapshot) {
  const shared = parseSkillRules(snap.shared);
  const project = parseSkillRules(snap.project);
  const chat = parseSkillRules("chat" in snap ? snap.chat : null);
  return shared && project && chat ? disabledSkills(shared, project, chat) : null;
}

export function skillList(office: ToolOffice, provider: string): string[] | null {
  if (provider !== "claude" && provider !== "codex") return [];
  return effectiveSkills({ ...skillSnapshot(projectRoot(office)), chat:readProjectRaw(chatPreferenceKey(office,"skills")) });
}

export function skillKey(office: ToolOffice, provider: string) {
  const list = skillList(office, provider);
  return list === null ? null : list.length ? JSON.stringify(list) : undefined;
}

export function skillChoice(rules: SkillRules, name: string): SkillState {
  const entry = Object.entries(rules).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return entry ? entry[1] ? "off" : "cli" : "inherit";
}

export function setSkillChoice(rules: SkillRules, name: string, choice: SkillState) {
  if (!validSkillName(name)) return null;
  const rows = Object.entries(rules).filter(([key]) => key.toLowerCase() !== name.toLowerCase());
  if (choice !== "inherit") rows.push([name, choice === "off"]);
  return parseSkillRules(JSON.stringify(Object.fromEntries(rows)));
}

// どちらの範囲も最後に見た値と一致した時だけ書く。読めない記録を直す場合は元を退避する。
export function saveSkills(scope: ToolScope, target: ProjectTarget | undefined, offices: Office[],
  before: SkillSnapshot, changes: SkillRules, repair = false) {
  const current = skillSnapshot(target?.root);
  const key = chatPreferenceKey(target,"skills");
  if ("chat" in before && before.chat !== readProjectRaw(key)) return "conflict";
  if (before.shared !== current.shared || before.project !== current.project) return "conflict";
  const raw = JSON.stringify(changes);
  const previous = before[scope];
  if (previous === undefined || !parseSkillRules(raw)) return "invalid";
  const broken = !parseSkillRules(previous);
  if (broken && (!repair || raw !== "{}")) return "invalid";
  if (scope === "chat") {
    if (!key || !target || !sameProjectTarget(target,offices)) return "missing";
    if (raw !== "{}" && !effectiveSkills({ ...before, chat:raw })) return "limit";
    return saveSharedSection(key,parseSkillRules,previous,changes,repair);
  }
  const other = parseSkillRules(before[scope === "shared" ? "project" : "shared"]);
  if (other && !effectiveSkills({ ...before, [scope]: raw })) return "limit";
  if (scope === "project") return target ? saveProjectSection("skills", parseSkillRules, target, offices, previous, changes, repair) : "missing";
  if (Object.values(changes).some((v) => !v)) return "invalid";
  return saveSharedSection(skillPreferences, parseSkillRules, previous, changes, repair);
}
