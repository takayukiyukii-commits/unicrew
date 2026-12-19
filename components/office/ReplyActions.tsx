"use client";

import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Components } from "react-markdown";
import { FileText, PenLine } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { skillList } from "@/lib/agent-skills";
import { appendReplyAction, replyAction, type ReplyAction } from "@/lib/office/reply-actions";
import type { Office } from "@/lib/office/types";
import { isTauri } from "@/lib/tauri";
import { showToast } from "@/lib/toast";
import { chatLinks, FileLink } from "./WebLinks";

type Target = {
  office: Office;
  id?: string;
  provider?: string;
  here: boolean;
  box: RefObject<HTMLTextAreaElement | null>;
  set: (draft: string) => void;
  max: number;
};
type Action = Exclude<ReplyAction,{kind:"file"}>;
type Insert = (element: HTMLButtonElement, action: Action, text: string) => Promise<string>;
const key = (target: Target) => JSON.stringify([target.office.id, target.office.workspace,
  target.office.folderVisit, target.id, target.provider, target.here]);

function allowed(target: Target, action: Action) {
  if (action.kind === "follow") return true;
  if (target.provider !== "codex" || !target.here || !target.office.workspace || !isTauri()) return false;
  const hidden = skillList(target.office, "codex");
  return !!hidden && !hidden.some(s => s.toLowerCase() === action.skill.toLowerCase());
}

function DraftAction({ action, insert }: { action: Action; insert: Insert }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const creating = action.kind === "template";
  const title = creating ? t("replyAction." + action.output) : "";
  const text = creating ? t("replyAction.request", { kind: title, skill: "$" + action.skill }) : action.prompt;
  return <span data-reply-action={action.kind} className="my-1 inline-flex max-w-full flex-col gap-1 rounded-xl border border-current/15 p-3 align-top text-sm [overflow-wrap:anywhere]">
    <span className="flex flex-wrap items-center gap-2 font-medium">
      {creating ? <FileText size={15} aria-hidden /> : <PenLine size={15} aria-hidden />}
      <bdi>{action.label}</bdi>
    </span>
    <span className="whitespace-pre-wrap text-xs opacity-85">{text}</span>
    <button type="button" disabled={busy} className="self-start rounded-lg px-2 py-1.5 text-xs font-semibold underline underline-offset-2 hover:bg-current/5 disabled:opacity-60"
      onClick={async e => {
        if (lock.current) return;
        const button=e.currentTarget;
        lock.current=true;
        setBusy(true);
        try {
          const message=await insert(button, action, text);
          if (message && button.isConnected) showToast(t(message), "error");
        } catch {
          if (button.isConnected) showToast(t("replyAction.missing"), "error");
        } finally { lock.current=false; setBusy(false); }
      }}>
      {t(busy ? "replyAction.check" : "replyAction.draft")}
    </button>
  </span>;
}

// 読み終わった返事だけに付ける。下書きを変えるときに表示中の相手・作業場所・入力欄をもう一度確かめる。
export function useReplyActions(target: Target): Components {
  const current=useRef<Target|null>(target);
  useLayoutEffect(() => {
    current.current=target;
    return () => { current.current=null; };
  });
  return useMemo(() => {
    const insert:Insert=async (button, action, text) => {
      const before=current.current;
      const area=before?.box.current;
      if (!before || !area || !area.isConnected || area.readOnly || area.disabled) return "replyAction.changed";
      if (!allowed(before,action)) return "replyAction.missing";
      const snapshot=key(before);
      const draft=area.value;
      const next=appendReplyAction(draft,text,before.max);
      if(next===null)return "replyAction.limit";
      if (action.kind === "template") {
        const { invoke }=await import("@tauri-apps/api/core");
        const ok=await invoke<boolean>("artifact_skill_matches",{
          workspace:before.office.workspace, skill:action.skill, directory:action.directory,
        });
        if(ok!==true)return "replyAction.missing";
      }
      const latest=current.current;
      if(!latest || !button.isConnected || !area.isConnected || area.disabled || area.readOnly || latest.box.current!==area ||
          key(latest)!==snapshot || area.value!==draft || !allowed(latest,action)) return "replyAction.changed";
      if(next!==draft)latest.set(next);
      area.focus();
      return "";
    };
    return { ...chatLinks, span({ node, children, ...props }) {
      const raw=node?.properties?.dataUcReply;
      const action=typeof raw==="string" ? replyAction(raw) : null;
      if (!action) return <span {...props}>{children}</span>;
      if (action.kind==="file") return <FileLink path={action.path} as="span">
        {action.label}{action.line ? ":" + action.line + (action.last ? "–" + action.last : "") : ""}
      </FileLink>;
      return <DraftAction action={action} insert={insert}/>;
    } };
  },[]);
}
