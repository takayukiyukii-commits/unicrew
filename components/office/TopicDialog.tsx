"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { changeTopic, topicIdentity, uniqueTopic } from "@/lib/office/topic-group";
import { tagKey, validTopic, type Arrangement, type ConversationRow, type Revision } from "@/lib/office/conversation-list";
import { nameSearchKey } from "@/lib/display-names/store";
import { useTranslation } from "@/lib/i18n";
import { useOfficeT } from "@/lib/office/i18n";
import type { Office } from "@/lib/office/types";
import { ChatButton } from "./ChatHint";
import { folderLabel } from "./ChatHeader";

export const control = "rounded-lg px-2.5 py-2 text-start hover:underline disabled:opacity-50";
export const field = "mt-1 block w-full rounded-lg bg-[var(--color-panel,var(--color-bg))] px-2.5 py-2 text-[var(--color-text)]";

/** 話題の名前と、入れる会話をまとめて直す。変えるのは話題だけで、未読・タグ・置き場所には触らない。 */
export function TopicDialog({ name, identity, rows, labelOf, save, onNew, close }: {
  name: string; identity?:string; rows: ConversationRow[]; labelOf: (office: Office) => string | null | undefined;
  save: (changes: { before: Revision; value: Arrangement }[]) => boolean;
  onNew?: (folder?: string, topic?: string, fresh?:boolean, source?:string) => unknown; close: () => void;
}) {
  const { t: tr } = useTranslation();
  const { t } = useOfficeT();
  const dialog = useRef<HTMLDialogElement>(null);
  const original = identity ?? tagKey(name);
  const topicKey = (row: ConversationRow) => topicIdentity(row.revision.value);
  // 開いた時点の状態と照合して保存するので、開いている間の変化で差し替えない。
  const [opened] = useState(() => [...rows].sort((a, b) => Number(topicKey(b) === original) - Number(topicKey(a) === original)));
  const members = opened.filter((row) => topicKey(row) === original);
  const [title, setTitle] = useState(name);
  const [chosen, setChosen] = useState(() => new Set(members.map((row) => row.revision.key)));
  const [query, setQuery] = useState("");
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  const topic = title.trim();
  const own = members[0]?.revision.value.group;
  const pcs = [...new Set(members.flatMap(r=>r.revision.value.group?.pcs??[]))];
  const merging = tagKey(topic) !== tagKey(name) && opened.some(row=>tagKey(row.revision.value.topic??"")===tagKey(topic));
  const destination = merging ? uniqueTopic(opened.map(o=>o.revision.value),topic) : own && {id:own.id};
  const changes = opened.flatMap(({revision:before})=>{
    if (!chosen.has(before.key)) return topicIdentity(before.value)===original ? [{before,value:changeTopic(before.value)}] : [];
    const target = destination && destination.id===before.value.group?.id ? before.value.group : destination??undefined;
    return topic===before.value.topic && before.value.group?.id===target?.id ? [] : [{before,value:changeTopic(before.value,topic,target)}];
  });
  const dirty = topic !== name || chosen.size !== members.length || members.some((row) => !chosen.has(row.revision.key));
  const blocked = !onNew ? "keys.busy" : dirty ? "topic.saveFirst" : undefined;
  const apply = (next: typeof changes) => {
    if (!next.length || save(next)) close();
    else setProblem("sort.changed");
  };
  const needle = nameSearchKey(query);
  const shown = opened.filter((row) => !needle || [row.office.name, labelOf(row.office), row.folder, row.revision.value.topic]
    .some((v) => v && nameSearchKey(v).includes(needle)));
  return createPortal(<dialog ref={dialog} data-topic-dialog="" aria-label={tr("topic.edit", { name })}
    className="fixed inset-0 m-auto max-h-[87dvh] w-[26rem] max-w-[94vw] overflow-auto rounded-2xl bg-[var(--color-surface)] p-4 text-[13px] text-[var(--color-text)] shadow-xl backdrop:bg-black/30 [overflow-wrap:anywhere]"
    onCancel={(e) => { e.stopPropagation(); close(); }} onKeyDown={(e) => e.stopPropagation()}>
    <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault();
      if (!validTopic(topic)) return setProblem("sort.problem");
      if (destination===null) return setProblem("topic.ambiguous");
      if (chosen.size) apply(changes);
    }}>
      <div className="flex items-center gap-2">
        <strong className="min-w-0 flex-1 text-sm"><bdi>{name}</bdi></strong>
        <ChatButton label={tr("common.close")} onClick={close}><X size={16} aria-hidden /></ChatButton>
      </div>
      {own && <div className="text-xs break-words" data-group-info="">
        {tr("topic.number",{id:own.id.slice(0,8)})}
        {!!pcs.length && <div>{tr("topic.pc",{names:pcs.join(", ")})}</div>}
        <p>{tr("topic.local")}</p>
      </div>}
      {problem && <p role="alert">{tr(problem)}</p>}
      <label className="block">{tr("sort.name")}
        <input type="text" autoComplete="off" className={field} data-topic-name="" value={title}
          onChange={(e) => { setTitle(e.target.value); setProblem(undefined); }} />
      </label>
      {merging && <p role="status">{tr("topic.merge", { name: topic })}</p>}
      <fieldset className="min-w-0">
        <legend>{tr("topic.members")}</legend>
        <input type="search" autoComplete="off" className={field} aria-label={tr("topic.find")} placeholder={tr("topic.find")}
          value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(); }} />
        <div className="mt-1 max-h-[36dvh] overflow-y-auto">
          {shown.map((row) => {
            const { key, failed, value } = row.revision;
            const unreadable = !!failed || !!row.activity.unknown;
            const place = labelOf(row.office) || folderLabel(row.folder) || t("company.workspaceNone");
            return <label key={key} className="flex items-start gap-2 rounded-lg px-1 py-1.5" title={unreadable ? tr("sort.unknown") : row.folder ?? undefined}>
              <input type="checkbox" className="mt-1 shrink-0" data-topic-member={row.office.id} disabled={unreadable}
                checked={chosen.has(key)} onChange={(e) => {
                  const next = new Set(chosen);
                  if (e.target.checked) next.add(key);
                  else next.delete(key);
                  setChosen(next);
                }} />
              <span className="min-w-0 flex-1">
                <bdi className="block">{row.office.name}</bdi>
                <bdi className="block text-xs text-[var(--color-secondary-text)]">
                  {[place, value.topic && topicKey(row) !== original && value.topic].filter(Boolean).join(" · ")}
                </bdi>
              </span>
            </label>;
          })}
          {!shown.length && <p className="px-1 py-1.5 text-xs">{t("crew.noneFound")}</p>}
        </div>
      </fieldset>
      {!chosen.size && <p role="status">{tr("topic.empty")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={control} onClick={close}>{tr("common.cancel")}</button>
        <button type="submit" disabled={!topic || !chosen.size}
          className={control + " bg-[var(--color-text)] text-[var(--color-surface)]"}>{tr("common.save")}</button>
      </div>
      <div className="space-y-1 border-t border-[var(--color-border)] pt-2">
        {/* 直しかけの内容を黙って捨てないよう、保存してから使ってもらう。 */}
        <button type="button" data-topic-new="" className={control} disabled={!!blocked} aria-describedby={blocked && "topic-new-blocked"}
          onClick={() => {
            const folder=members.find((row) => row.folder)?.folder ?? undefined;
            const chosenGroup=own||uniqueTopic(opened.map(o=>o.revision.value),name)===null;
            const ready=chosenGroup?onNew?.(folder,name,undefined,members[0]?.office.id):onNew?.(folder,name);
            if (ready === false) setProblem("keys.busy");
            else close();
          }}>{tr("topic.new")}</button>
        {blocked && <p id="topic-new-blocked" className="px-2.5 text-xs text-[var(--color-secondary-text)]">{tr(blocked)}</p>}
        <button type="button" data-topic-remove="" className={control + " block"}
          onClick={() => apply(members.map(({ revision: before }) => ({ before, value: changeTopic(before.value) })))}>{tr("topic.remove")}</button>
        <p className="px-2.5 text-xs text-[var(--color-secondary-text)]">{tr("topic.removeHint")}</p>
      </div>
    </form>
  </dialog>, document.body);
}
