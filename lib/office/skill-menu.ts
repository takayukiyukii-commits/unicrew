// T3 Code 64fe9a63 packages/client-runtime/src/providerSkills.ts の一覧化と同名コマンド優先を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { composerCommands } from "./composer-command";
import { referenceChoices, type ReferenceList } from "./composer-reference";

export function skillsForMenu(list: ReferenceList, disabled: string[] | null): ReferenceList {
  const hidden = new Set(disabled?.map((v) => v.toLowerCase()));
  return { ...list, entries: !disabled ? [] : list.entries.filter((v) =>
    typeof v?.name === "string" && v.userInvocable !== false && !hidden.has(v.name.toLowerCase())) };
}

export function skillQuery(value: string, show: boolean, provider?: string) {
  if (!show || (provider !== "claude" && provider !== "codex")) return;
  // 空白を含む本文や絶対パス、途中の / を巻き込まない。
  return /^[ \t]*\/([\p{L}_-][\p{L}\p{M}\p{N}._-]*|)$/u.exec(value)?.[1];
}

export function slashSkills(list: ReferenceList, disabled: string[] | null, query: string | undefined) {
  if (query === undefined) return [];
  const skills = skillsForMenu(list, disabled);
  skills.entries = skills.entries.filter((v) => !composerCommands.some((cmd) => cmd === v.name.toLowerCase()));
  return referenceChoices(skills, { kind: "codex", directory: "", query, start: 0, end: 0 });
}
