"use client";

import { useMemo, useSyncExternalStore } from "react";
import { readProjectRaw, sectionPreferenceKey, subscribePreferences } from "./project-preferences";
import { effectiveSkills, skillPreferences } from "./agent-skills";

export function useSkillRules(root?: string | null) {
  const shared = useSyncExternalStore(subscribePreferences, () => readProjectRaw(skillPreferences), () => null);
  const project = useSyncExternalStore(subscribePreferences, () => readProjectRaw(sectionPreferenceKey(root, "skills")), () => null);
  return useMemo(() => ({ shared, project, disabled: effectiveSkills({ shared, project }) }), [shared, project]);
}
