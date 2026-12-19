import { t } from "../i18n";
import { cloneSource } from "../repository-start";
import { commonChoice, parseProjectChanges, preferenceKey, projectChoices, projectTarget, readProjectRaw,
  saveProjectChanges, type ProjectChoice } from "../project-preferences";
import { sameConversations } from "../worktree-cleanup";
import { currentProject, projectProposal } from "./project-tools";
import { loadOffices } from "./store";
import { dataAnswer, invalid, refused, shareData, type AttendedTool, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { only, shareable } from "./workspace-scope";

const aliases = { thread_import:"import", thread_update:"rename", project_create:"register",
  project_update:"label", project_delete:"close", project_clone:"register" } as const;
export const PROJECT_ACTIONS = ["project_read","project_propose", ...Object.keys(aliases)];

export function projectCommand(office: Office, members: Office[], name: string, args: Record<string,unknown>) {
  if (args.title !== undefined && !shareable(args.title,40)) return null;
  if (name === "project_propose") return projectProposal(office,members,args);
  if (!Object.hasOwn(aliases,name)) return null;
  const action = aliases[name as keyof typeof aliases];
  if (action === "close") return only(args,[]) ? projectProposal(office,members,{action}) : null;
  if (!only(args,name === "project_clone" ? ["url","title"] : ["title"])) return null;
  const proposal = projectProposal(office,members,{action,title:args.title});
  if (!proposal || name !== "project_clone") return proposal;
  const clone = shareable(args.url,2048) && cloneSource(args.url,false);
  return clone ? { ...proposal,cloneUrl:clone.url } : null;
}

// 実行権限や外部への書き込み、個別の指示は扱わない。表示に関する選択だけを返す。
const keys: ProjectChoice[] = ["chatIdleDays","chatSettleMerged","chatKeepPulls","keepWorkspaceVisible",
  "responseStreamingMode","reviewLayout","reviewColors","reviewIgnore","reviewExpand","reviewGuide"];
export type ProjectRead = { projectSeen?: Office[]; preferenceSeen?: string };
export async function projectOptions(tool: AttendedTool, members: Office[], state: ProjectRead): Promise<ToolResult> {
  const { arguments:args, action } = tool.call;
  const target = projectTarget(tool.office);
  if (!target) return invalid();
  function snapshot(root:string) {
    const raw = readProjectRaw(preferenceKey(root));
    const saved = parseProjectChanges(raw);
    if (!saved || raw === undefined) return;
    const common = tool.settings();
    const fields = Object.fromEntries(keys.map((key) => [key, { choices:projectChoices[key],
      current:saved[key] ?? commonChoice(common,key), shared:commonChoice(common,key), inherited:saved[key] === undefined }]));
    return { raw, saved, fields, stamp:JSON.stringify([raw,fields]) };
  }
  const before = snapshot(target.root);
  if (!before) return invalid();
  const valid = () => tool.current() && sameConversations(currentProject(tool.office,loadOffices()) ?? [],members) &&
    snapshot(target.root)?.stamp === before.stamp;
  if (action === "project_read") {
    delete state.preferenceSeen;
    if (!only(args,["preferences"]) || args.preferences !== true) return invalid();
    const reply = await shareData(tool,t("toolReview.projectRead",undefined,tool.locale),before.fields);
    if (!reply[0] || !valid()) return refused();
    state.preferenceSeen = before.stamp;
    state.projectSeen = members;
    return reply;
  }
  if (action !== "project_update" || !only(args,["changes"]) || !shareable(args.changes,2000) ||
      state.preferenceSeen !== before.stamp || !sameConversations(state.projectSeen ?? [],members)) return invalid();
  delete state.preferenceSeen;
  let update:unknown;
  try { update = JSON.parse(args.changes); } catch { return invalid(); }
  if (!update || typeof update !== "object" || Array.isArray(update) || !Object.keys(update).length) return invalid();
  const next = {...before.saved};
  const selected = [];
  for (const [name,value] of Object.entries(update)) {
    const key = name as ProjectChoice;
    if (!keys.includes(key) || (value !== null && !projectChoices[key].some((option) => option === value))) return invalid();
    if (value === null) delete next[key];
    else Object.assign(next,{[key]:value});
    selected.push({ field:name, before:before.fields[key].current,
      after:value ?? before.fields[key].shared, inherit:value === null });
  }
  if (!await tool.review("change",t("toolReview.projectChange",undefined,tool.locale),
      JSON.stringify({project:target.root,changes:selected},null,2)) || !valid()) return refused();
  const saved = saveProjectChanges(target,loadOffices(),before.raw,next);
  return saved === "saved" ? dataAnswer({ saved:true,changes:selected }) : invalid();
}
