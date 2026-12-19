// T3 Code 64fe9a63 の apps/web/src/components/CommandPalette.logic.ts（最近の会話を先頭に出し、打つと全部から探す）を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { projectLabel } from "../project-label";
import { projectPreferences, projectRoot } from "../project-preferences";
import { agentName } from "./agents";
import { activity, arrangement, foldedSections, orderChats, storedActivity, type ListSettings } from "./conversation-list";
import { leadOf } from "./engine";
import type { Office, OfficeRun } from "./types";

export interface ChatChoice {
  id: string;
  name: string;
  /** プロジェクト名。付けていなければフォルダ名。 */
  place?: string;
  agent?: string;
  /** 画面には出さず、探すときだけ使う名前。 */
  also: string[];
  /** 打つ前の一覧に出す、最近の会話。 */
  recent: boolean;
}

/** OfficeView が page に渡す、会話の一覧と開く操作。開けなければ false。 */
export interface ChatJump {
  list: () => ChatChoice[];
  open: (id: string, staffId?: string) => boolean;
}

export const RECENT_CHATS = 5;

const folderName = (path: string | null | undefined) => path?.split(/[\\/]/).filter(Boolean).pop();

/** 最後のやり取りが新しい順。いま開いている会話は入れない。 */
export function chatChoices(offices: Office[], current: string | null, run: OfficeRun | null, settings: ListSettings,
  now: number, locale: string): ChatChoice[] {
  const rows = orderChats(offices, (office) => ({
    revision: arrangement(office), overrides: projectPreferences(office),
    activity: office.id === current ? activity(office, run) : storedActivity(office),
  }), settings, now, locale).filter(({ office }) => office.id !== current)
    .sort((a, b) => b.activity.latest - a.activity.latest);
  let left = RECENT_CHATS;
  return rows.map(({ office, section }) => {
    const lead = leadOf(office);
    const root = projectRoot(office);
    const label = projectLabel(root);
    const folders = [folderName(root), folderName(office.workspace)];
    const place = label || folders[0];
    // しまった会話と後での会話は、打ったときだけ出す。
    const recent = !foldedSections.some((folded) => folded === section) && left-- > 0;
    return {
      id: office.id, name: office.name, place, agent: lead ? agentName(office, lead) : undefined, recent,
      also: Array.from(new Set([...folders, office.worktree?.branch, office.localBranch?.current]))
        .filter((value): value is string => !!value && value !== place),
    };
  });
}
