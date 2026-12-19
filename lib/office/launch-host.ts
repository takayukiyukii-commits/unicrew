import { canQuoteLine } from "./shareable";
import type { Locale } from "../i18n";
import type { AppSettings } from "../types";
import { withRoutineTurn } from "../routine-delivery";
import { sameConversations } from "../worktree-cleanup";
import { saveConversationModel } from "./conversation-model";
import { forkConversation } from "./conversation-fork";
import type { Launch, LaunchHost } from "./launch-tools";
import { canSeparate } from "./projects";
import { isRunCurrent, loadOffices, needsRecoverySave, savedConversation, saveFork, saveOffices, saveRun } from "./store";
import type { Office, OfficeRun } from "./types";

export function makeLaunchHost(actions: {
  current:(owner:Office)=>boolean; run:()=>OfficeRun | null; list:()=>Office[];
  settings:()=>AppSettings; locale:()=>Locale;
  canConfigure:(owner:Office)=>boolean;
  publish:(list:Office[],active?:Office)=>void;
  start:(job:Launch)=>boolean;
  draft:(next:Office,text:string)=>boolean;
  separate:LaunchHost["separate"]; move:LaunchHost["move"];
}):LaunchHost {
  const ready = (owner:Office) => {
    const run=actions.run();
    return actions.current(owner) && run?.officeId===owner.id && isRunCurrent(owner.id) && !needsRecoverySave(run) &&
      sameConversations(loadOffices(),actions.list()) ? run : null;
  };
  return {
    create(owner,entries) {
      if (!ready(owner) || !entries.length || entries.length > 4 || entries.some(({office}) =>
          office.workspace !== owner.workspace || office.worktree || office.autoLevel !== "ask" || savedConversation(office) !== null)) return;
      const list=[...actions.list(),...entries.map((item)=>item.office)];
      if (new Set(list.map((o)=>o.id)).size !== list.length || !saveOffices(list)) return;
      actions.publish(list);
      // 先に全件を登録し、開始できたものだけに印を付ける。途中で始めた仕事を巻き戻さない。
      return entries.map((job) => {
        try { return actions.start(job); }
        catch (error) { console.warn("新しい会話を開始できませんでした", error instanceof Error ? error.name : "start"); return false; }
      });
    },
    configure:(owner,choice,current)=>withRoutineTurn((opened)=>{
      const run = ready(owner);
      if (!run || !current() || !canSeparate(run) || !actions.canConfigure(owner) ||
          opened?.filter((id)=>id===owner.id).length!==1) return false;
      const saved=saveConversationModel(owner,run,actions.list(),actions.settings(),choice);
      if (!saved) return false;
      actions.publish(saved.revised,saved.next);
      return true;
    }),
    fork:(owner,replyId,current)=>withRoutineTurn((opened)=>{
      const run=ready(owner);
      if (!run || !current() || !canSeparate(run) || opened?.filter((id)=>id===owner.id).length!==1 || !saveRun(run)) return false;
      const list=loadOffices();
      const id=crypto.randomUUID().replaceAll("-","").slice(0,24);
      const fork=forkConversation(owner,run,replyId,id,Date.now(),actions.locale(),list);
      if (!fork) return false;
      // AI から依頼された分岐には、利用者が担当ごとに書いた指示を持ち込まない。
      fork.office.staff = fork.office.staff.map(member => ({...member, manual:""}));
      // 個別の手順を引き継がないため、写した履歴からもその引用を省く。元の記録は変えない。
      fork.state.log = fork.state.log.filter(row => row.kind === "system" || canQuoteLine(owner,row));
      if (!saveFork(owner.id,list,fork.office,fork.state)) return false;
      actions.publish([...actions.list(),fork.office]);
      return actions.draft(fork.office,fork.draft);
    }),
    separate: actions.separate,
    move: actions.move,
  };
}
