"use client";

import { AgentIcon } from "./AgentIcon";
import { agentName, stampedName } from "@/lib/office/agents";
import { memberAt, requestSender } from "@/lib/office/assigned-work";
import { useMemo, useRef, useState } from "react";
import { History, Trash2, X } from "lucide-react";
import { useOfficeT } from "@/lib/office/i18n";
import { deleteLegacyRecords, legacyConversations, legacyHistory } from "@/lib/office/store";
import { askUser } from "@/lib/ask-user";
import { showToast } from "@/lib/toast";

export function ProjectHistory({ active }: { active?: string }) {
  const { t } = useOfficeT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [revision, setRevision] = useState(0);
  const list = useMemo(() => { void revision; return legacyConversations(); }, [revision]);
  const entry = list.find((o) => o.id === id) ?? list[0];
  const record = useMemo(() => open && entry ? legacyHistory(entry) : null, [open, entry]);
  const remove = async () => {
    // 本人が確かめてから消す。いまの会話が読んでいる記録は store 側で残す
    if (!await askUser(t("project.deleteConfirm"))) return;
    const result = deleteLegacyRecords();
    if (!result) return showToast(t("project.deleteFailed"), "error");
    dialog.current?.close();
    setRevision((n) => n + 1);
    if (!result.removed) return showToast(t("project.deletedNone", { n: result.kept }));
    showToast(result.kept ? t("project.deletedKept", { n: result.kept }) : t("project.deleted"));
  };
  if (!entry) return null;
  return <>
    <button type="button" className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:text-indigo-700"
      onClick={() => { setId(active ?? ""); setOpen(true); dialog.current?.showModal(); }}>
      <History size={14} />{t("project.history")}
    </button>
    <dialog ref={dialog} onClose={() => setOpen(false)} aria-label={t("project.history")}
      className="m-auto max-h-[85vh] w-[680px] max-w-[95vw] rounded-xl bg-white p-5 text-sm text-slate-900 backdrop:bg-black/40">
      <header className="flex items-center justify-between">
        <h2 className="text-base font-bold">{t("project.history")}</h2>
        <button type="button" aria-label={t("staff.close")} onClick={() => dialog.current?.close()}><X size={18} /></button>
      </header>
      <p className="my-2 text-xs text-slate-600">{t("project.readOnly")}</p>
      <button type="button" data-delete-records="" onClick={() => void remove()}
        className="mb-3 inline-flex items-center gap-1.5 rounded-md border border-red-300 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50">
        <Trash2 size={13} aria-hidden />{t("project.deleteRecords")}
      </button>
      <select className="mb-3 w-full rounded border p-2" aria-label={t("project.source")} value={entry.id} onChange={(e) => setId(e.target.value)}>
        {list.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.workspace || t("company.workspaceNone")}</option>)}
      </select>
      {open && <div key={entry.id} className="space-y-2">
        <h3 className="font-bold">{t("board.title")}</h3>
        {entry.staff.map((s) => {
          const rt = record?.staff[s.id];
          const lines = record?.threads?.[s.id] ?? [];
          return <details key={s.id} className="rounded-lg border p-2">
            <summary className="cursor-pointer break-words"><AgentIcon provider={s.provider} />{agentName(entry, s)} {rt && t(`board.${rt.status}`)} {typeof rt?.task === "string" && rt.task}</summary>
            {lines.map((line) => <p key={line.id} className="mt-2 whitespace-pre-wrap break-words rounded bg-slate-50 p-2">
              <b><AgentIcon provider={line.role === "out" ? line.agent?.provider : line.sender?.provider} />{line.role === "out" ? memberAt(line, agentName(entry, s)) : line.role === "direct" ? t("boss.you") : line.role === "in" ? requestSender(line) ?? "—" : t(line.role === "tool" ? "assign.tools" : "side.notices")}</b> {line.text}
            </p>)}
          </details>;
        })}
        {record?.inbox.map((q) => <p key={q.id} className="whitespace-pre-wrap break-words">{typeof q.text === "string" && q.text} {typeof q.reply === "string" && q.reply}</p>)}
        {record?.deliveries.map((d) => <p key={d.id} className="break-all">{typeof d.artifact.target === "string" && d.artifact.target}</p>)}
        {record?.log.map((m) => <article key={m.id} className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3">
          <strong className="block text-xs"><AgentIcon provider={m.agent?.provider} />{m.kind === "boss" ? t("boss.title") : m.agent ? stampedName(m.agent) : agentName(entry, entry.staff.find((s) => s.id === m.staffId))}</strong>
          {m.text}
          {m.work?.tools.map((tool, i) => <p key={i} className="text-xs">{tool.text}</p>)}
        </article>)}
        {!record && <p>{t("project.noRecord")}</p>}
      </div>}
    </dialog>
  </>;
}
