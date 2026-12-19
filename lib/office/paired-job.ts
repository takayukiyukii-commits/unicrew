// 本人が照合した端末・アプリから頼む仕事を、別の会話で始める。元の担当の指示と追加接続は渡さない。
import { mcpSession } from "../agent-mcp";
import { t } from "../i18n";
import { workflowTeam } from "../workflow-schedule";
import { autoLevelOf, leadOf } from "./engine";
import { setStaffChoice, staffChoice } from "./model-options";
import { publicText, type OwnerContext } from "./owner-view";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { containsManual } from "./shareable";
import type { Office } from "./types";

export function visible(raw:unknown,office:Office,limit:number):raw is string {
  // 一部を切り出す前に元の発言全体を検査する。端末の場所や個別指示も外へ出さない。
  if(!publicText(raw,limit) || /(?:[a-z]:[\\/]|\\\\|\/(?:Users|home|private|root|var)\/)/iu.test(raw))return false;
  const clean=(value:string)=>value.normalize("NFKC").replace(/\s+/gu,"").toLowerCase();
  const normalized=clean(raw);
  const path=clean(office.workspace??"");
  return !(path&&normalized.includes(path)) && !containsManual(office,raw);
}

export function newOffice(context:OwnerContext,id:string,existing?:Office,taskTitle?:string) {
  const {office}=context;
  const lead=leadOf(office);
  if(!lead||office.staff.some(s=>s.cliProfile!==undefined)||!office.workspace||office.worktree||!context.launch||!(lead.provider==="claude"||lead.provider==="codex"))return;
  const choice=staffChoice(lead);
  if(!choice)return;
  // 本人が見た会話を使う。作り直すと担当ごとの番号が変わる。
  if(existing) {
    if(existing.id!==id||existing.workspace!==office.workspace||autoLevelOf(existing)!=="ask"||
      existing.staff.some(s=>!!s.manual)||mcpSession(existing,lead.provider)?.extra.length!==0)return;
    return existing;
  }
  const base=OFFICE_TEMPLATES[0];
  const template=taskTitle?{...base,departments:[],staff:base.staff.filter(s=>s.lead),tagline:""}:base;
  const other=buildOffice({name:taskTitle??(t("outside.newTitle")+" "+id.slice(-6)),provider:lead.provider,
    workspace:office.workspace,template});
  other.id=id;
  other.autoMode=false;
  other.autoLevel="ask";
  if(office.localBranch)other.localBranch={...office.localBranch};
  other.staff=other.staff.map(s=>({...(s.lead?setStaffChoice(s,choice):s),manual:""}));
  if(!workflowTeam(other,"subscription")||mcpSession(other,lead.provider)?.extra.length!==0)return;
  return other;
}
