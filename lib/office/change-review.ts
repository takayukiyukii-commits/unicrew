import type { workspaceStatus } from "../tauri";
import type { Locale } from "../i18n";
import { officeT } from "./i18n";
import type { ReviewRequest } from "./line-review";

export type ChangeStatus=Awaited<ReturnType<typeof workspaceStatus>>;

/** 押した時点の比較元とブランチを保つ。ステージした後にも編集した場合は両方を順番に見られる。 */
export function changeRequests(workspace:string,status:ChangeStatus,locale:Locale):ReviewRequest[] {
  const history=status.history;
  if(!history)return [];
  const root={workspace,branch:history.branch,head:history.commits[0]?.id??null};
  const items:ReviewRequest[]=[];
  for(const row of status.paths){
    const file=row.file;
    if(row.staged)items.push({...root,file,comparison:"staged",label:officeT("review.staged",locale)});
    if(row.working)items.push({...root,file,comparison:row.staged?"unstaged":"head",
      label:officeT(row.staged?"review.unstaged":"review.head",locale)});
  }
  return items;
}

export type ChangeSequence={items:ReviewRequest[];index:number};
