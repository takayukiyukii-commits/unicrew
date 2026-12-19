"use client";

import { useMemo, useSyncExternalStore } from "react";
import { chatPreferenceKey, type ToolOffice, type ProjectTarget, readProjectRaw, sectionPreferenceKey, subscribePreferences } from "./project-preferences";
import { effectiveSkills, skillPreferences } from "./agent-skills";

export function useSkillRules(root?: string | null, target?: ProjectTarget | ToolOffice) {
  const shared = useSyncExternalStore(subscribePreferences, () => readProjectRaw(skillPreferences), () => null);
  const project = useSyncExternalStore(subscribePreferences, () => readProjectRaw(sectionPreferenceKey(root, "skills")), () => null);
  const chat = useSyncExternalStore(subscribePreferences, () => readProjectRaw(chatPreferenceKey(target,"skills")), () => null);
  return useMemo(() => ({ shared, project, chat, disabled: effectiveSkills({ shared, project, chat }) }), [shared, project, chat]);
}
