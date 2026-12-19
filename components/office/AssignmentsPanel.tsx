"use client";

import { LiveAnswer } from "./LiveAnswer";
import type { AppSettings } from "@/lib/types";
import { useClock } from "@/components/TimeFormat";
import { AgentIcon } from "./AgentIcon";
import { agentName } from "@/lib/office/agents";
import { staffDisplayName } from "@/lib/office/job-name";
import { useState } from "react";
import { ArrowRight, ChevronDown, PanelLeftOpen } from "lucide-react";
import { useOfficeT } from "@/lib/office/i18n";
import type { Office, OfficeRun, ThreadLine } from "@/lib/office/types";
import { assignedWork, memberAt, requestSender } from "@/lib/office/assigned-work";

export function AssignmentsPanel({ office, run, onOpen, center, settings }: {
  settings: AppSettings;
  center: boolean;
  office: Office;
  run: OfficeRun;
  onOpen: (id: string) => void;
}) {
  const { t, names, locale } = useOfficeT();
  const clock = useClock();
  const [expanded, setExpanded] = useState<string | null>(null);
  const work = assignedWork(office, run);
  const sender = (line: ThreadLine) =>
    line.role === "direct" ? t("boss.you") : requestSender(line) ?? agentName(office, office.staff.find((s) => s.lead));
  if (!work.length) return <p className="py-5 text-center text-xs text-slate-600">{t("assign.empty")}</p>;
  return (
    <div className="space-y-2 text-xs text-slate-800">
      <details className="text-slate-600">
        <summary className="cursor-pointer">{t("assign.help")}</summary>
        <p className="mt-1">{t(center ? "assign.centerHint" : "assign.hint")}</p>
      </details>
      {work.map(({ member, request, lines, state, live, failed }) => {
        const name = staffDisplayName(office, run, member, locale);
        const original = memberAt(request, agentName(office, member));
        const open = expanded === member.id;
        const toggle = () => setExpanded(open ? null : member.id);
        return (
          <section key={member.id} className="rounded-xl bg-white">
            <button type="button" className="w-full rounded-xl p-2.5 text-left hover:bg-slate-50"
              aria-expanded={center ? undefined : open} onClick={(event) => {
                const alternate = event.ctrlKey || event.metaKey;
                if (center !== alternate) return onOpen(member.id);
                toggle();
              }}>
              <span className="flex items-center gap-1 font-bold">
                {request && <>
                  <span className="max-w-[42%] truncate">{request.role === "in" && <AgentIcon provider={request.sender?.provider} size={14} />}{sender(request)}</span>
                  <ArrowRight size={13} className="shrink-0 text-slate-400" aria-hidden="true" />
                  <span className="sr-only">{t("assign.to")}</span>
                </>}
                <span className="min-w-0 flex-1 truncate"><AgentIcon provider={request?.agent?.provider ?? member.provider} size={14} />{original}</span>
                {center ? <PanelLeftOpen size={14} aria-hidden="true" /> :
                  <ChevronDown size={14} className={open ? "rotate-180" : ""} aria-hidden="true" />}
              </span>
              {original !== name && <span className="block break-words text-slate-600">
                <AgentIcon provider={member.provider} size={14} />{t("assign.current", { name })}
              </span>}
              <span className="mt-1 flex flex-wrap items-center gap-2 text-slate-600 [overflow-wrap:anywhere]">
                {names.member && <bdi>{names.member}</bdi>}
                <span className={failed ? "font-semibold text-red-700" : live ? "font-semibold text-indigo-700" : ""}>
                  {t(failed ? "assign.failed" : state?.status === "working" ? "board.working" : state?.status === "waiting" ? "board.waiting"
                    : state?.status === "done" ? "board.done" : "board.idle")}
                </span>
              </span>
              {request && <span className="mt-1 line-clamp-2 break-words leading-relaxed">{request.text}</span>}
            </button>
            {center && <button type="button" aria-expanded={open} onClick={toggle}
              className="flex w-full items-center gap-1 p-2 font-semibold text-indigo-700 hover:bg-slate-50">
              <ChevronDown size={14} className={open ? "rotate-180" : ""} aria-hidden="true" />
              {t(open ? "assign.collapse" : "assign.expand", { name })}
            </button>}
            {open && <div className="px-2.5 py-2">
              {!center && <button type="button" className="flex items-center gap-1 font-semibold text-indigo-700"
                onClick={() => onOpen(member.id)}>
                <PanelLeftOpen size={14} aria-hidden="true" />{t("assign.open")}
              </button>}
              {live && <div role="status" className="mt-2 min-w-0 break-words px-2 py-1">
                <div className="font-semibold text-indigo-700">{state?.bubble || t("crew.working")}</div>
                <LiveAnswer conversation={office.id} member={member.id} state={state} settings={settings} />
              </div>}
              <ol className="mt-2 divide-y divide-slate-100">
                {lines.slice().reverse().map((line) => (
                  <li key={line.id} className="break-words py-2">
                    <div className="mb-1 flex items-start justify-between gap-1 font-semibold text-slate-500">
                      <span>
                        {(line.role === "in" || line.role === "direct") && <>
                          {line.role === "in" && <AgentIcon provider={line.sender?.provider} size={14} />}{sender(line)} →{" "}
                        </>}
                        {line.role === "out" || line.role === "in" || line.role === "direct"
                          ? <><AgentIcon provider={line.agent?.provider ?? member.provider} size={14} />{memberAt(line, name)}</>
                          : t(line.role === "tool" ? "assign.tools" : "side.notices")}
                      </span>
                      <time className="shrink-0 font-normal">{clock.message(line.at)}</time>
                    </div>
                    <div className="whitespace-pre-wrap leading-relaxed">{line.text}</div>
                  </li>
                ))}
              </ol>
            </div>}
          </section>
        );
      })}
    </div>
  );
}
