// 参照先の番号は一回の手動依頼だけで有効。フォルダ名、保存用ID、個別の指示は返さない。
import { shareable } from "./shareable";
export { shareable };
import { sameConversations } from "../worktree-cleanup";
import { currentProject } from "./project-tools";
import { loadOffices } from "./store";
import type { Office, OfficeRun } from "./types";
import type { AttendedTool, ToolResult } from "./tool-review";
import { refused, shareData } from "./tool-review";

export type WorkspaceScope = {
  lastFailure?: { name: string; at: number };
  reportTried?: boolean;
  privateAsked?: boolean;
  links?: {host:string;peers:Map<string,import("./owner-link").LinkedPC>};
  linkAsked?: boolean;
  groups?:Map<string,import("./topic-tools").GroupThread>;
  github?: Map<string,import("./github-tool-data").ReadStamp>;
  servers?: import("./server-tools").ServerSnapshot;
  devices?: string[];
  emulator?: { key:string; target:import("../android-preview").AndroidTarget };
  question?: import("./pending-request").PendingQuestion;
  models?: Map<string, import("./launch-tools").Available>;
  uploads?: Map<string, import("./attachments").Attachment>;
  points?: Map<string, import("./types").BossMessage>;
  threads: Map<string, Office>; queue?: string[];
  schedules?: Map<string, import("../routines").Routine>;
  workflow?: import("../workflow").WorkflowRun;
};
export type AfterRequest = { label: string; success: string; failure: string; apply: (current: () => boolean) => Promise<boolean> };
export const newScope = (): WorkspaceScope => ({ threads: new Map() });
export type WorkspaceTool = AttendedTool & {
  scope: WorkspaceScope;
  preview?: () => import("./preview-desk").PreviewDesk | undefined;
  launch?: () => import("./launch-tools").LaunchHost | undefined;
  observe?: (office: Office) => { run: OfficeRun; interrupt: () => boolean; answer?: (id: string,text: string) => boolean } | undefined;
  send?: (office: Office, expected: string | null, text: string, files: readonly import("./attachments").Attachment[], question?: string) => boolean;
  afterRequest?: (office: Office, request: AfterRequest) => boolean;
  save: (before: OfficeRun, next: OfficeRun) => boolean;
};
export function threadHandle(scope: WorkspaceScope, target: Office, current: Office) {
  if (target.id === current.id) return "current";
  for (const [key, seen] of scope.threads) if (sameConversations([seen], [target])) return key;
  return crypto.randomUUID();
}
export function threadTarget(tool: WorkspaceTool, key: unknown, members: Office[]) {
  if (typeof key !== "string") return;
  const target = key === "current" ? tool.office : tool.scope.threads.get(key);
  const found = members.find((o) => o.id === target?.id);
  return found && target && sameConversations([found], [target]) ? found : undefined;
}

export function sameMembers(tool: WorkspaceTool, before: Office[]) {
  const current = currentProject(tool.office, loadOffices());
  return !!current && sameConversations(current, before) && tool.current();
}
export const integer = (v: unknown, low: number, high: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= low && v <= high;
export const only = (args: Record<string, unknown>, names: string[]) =>
  !!args && typeof args === "object" && !Array.isArray(args) && Object.keys(args).every((key) => names.includes(key));

export function visibleName(value: unknown) {
  return shareable(value, 240) ? value.slice(0, 120) : "[withheld]";
}

export async function offerRows(tool: WorkspaceTool, title: string, data: object,
    members: Office[], handles: [string, Office][], unchanged: () => boolean = () => true): Promise<ToolResult> {
  const answer = await shareData(tool, title, data);
  if (!answer[0] || !sameMembers(tool, members) || !unchanged()) return refused();
  for (const [key, target] of handles) if (key !== "current") tool.scope.threads.set(key, target);
  return answer;
}
