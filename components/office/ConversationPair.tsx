"use client";

import { MessageCopyButton } from "./MessageCopyButton";
import { UserMessage } from "../UserAvatar";
import { AgentIcon } from "./AgentIcon";
import { agentName } from "@/lib/office/agents";
import { ChatButton, ChatHint } from "./ChatHint";
import { HeaderItems } from "./ChatHeader";
import { ChatTimeline } from "./ChatTimeline";
import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowLeftRight, Columns2, Maximize2, Quote } from "lucide-react";
import { useOfficeT } from "@/lib/office/i18n";
import { adjacentConversations, displayHistory } from "@/lib/office/side-history";
import { useQuoteSelection } from "./useQuoteSelection";
import { RUN_SAVED, savedConversation } from "@/lib/office/store";
import type { Office } from "@/lib/office/types";

function listen(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(RUN_SAVED, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(RUN_SAVED, refresh);
  };
}

// 並べている相手は履歴の閲覧だけ。接続、送信、承認は操作中の会話だけが受け持つ。
function History({ other, onQuote }: { other: Office; onQuote: (value: string) => boolean }) {
  const { t } = useOfficeT();
  const raw = useSyncExternalStore(listen, () => savedConversation(other), () => null);
  const rows = useMemo(() => displayHistory(raw, other.id), [raw, other.id]);
  const log = useRef<HTMLDivElement>(null);
  const selection = useQuoteSelection(log);
  return (
    <section aria-label={t("pair.history", { name: other.name })}
      className="unicrew-companion flex min-h-0 min-w-0 flex-col gap-2 border-slate-200 bg-slate-50 py-2">
      <p className="break-words px-4 text-xs font-semibold text-slate-600">{t("pair.readOnly", { name: other.name })}</p>
      <ChatTimeline log={log} threadKey={JSON.stringify(["pair", other.id, other.workspace])}
        mine={rows?.findLast((m) => m.user)?.id} last={rows?.at(-1)?.id} className="select-text text-[13px] leading-relaxed text-slate-800">
        {rows?.map((m, index) => (
          <div key={m.id + ":" + index} data-timeline-row={m.id}>
            {m.user ? <>
              {m.unconfirmed && <p className="text-right text-xs text-amber-800">{t("pair.record")}</p>}
              <UserMessage quotable>{m.text}</UserMessage>
            </> : <>
              {!m.system && <span className="mb-1.5 block select-none text-xs font-medium text-slate-500">
                <AgentIcon provider={m.provider ?? other.staff.find((s) => s.lead)?.provider} />
                {m.agent ?? agentName(other, other.staff.find((s) => s.lead))}
              </span>}
              <div data-quote-text="" data-agent-body={m.system ? undefined : ""}
                className={m.system ? "whitespace-pre-wrap text-xs text-slate-600" : "whitespace-pre-wrap"}>{m.text}</div>
            </>}
            {!m.system && <div className={"unicrew-message-tools" + (m.user ? " justify-end" : "")}>
              <MessageCopyButton text={m.text} />
            </div>}
          </div>
        ))}
        {!rows?.some((m) => !m.system) && <p role="status" className="text-slate-600">{t(rows ? "pair.empty" : "pair.failed")}</p>}
      </ChatTimeline>
      {selection.value && <button type="button"
        className="inline-flex items-center justify-center gap-1 rounded-lg border border-indigo-200 bg-white py-1 text-xs font-bold text-indigo-700"
        onMouseDown={(e) => e.preventDefault()} onClick={() => {
          if (!selection.current() || savedConversation(other) !== raw || !onQuote(selection.value)) return;
          window.getSelection()?.removeAllRanges();
        }}>
        <Quote size={14} aria-hidden="true" />{t("boss.quote")}
      </button>}
    </section>
  );
}

interface PairProps {
  office: Office;
  initial?: string;
  onSelect?: (id: string) => void;
  list: Office[];
  children: ReactNode;
  open?: (id: string) => void;
  onQuote: (value: string) => boolean;
}

// 元の仕事を左、相談を右に置く。入力欄を付け替えず、切替中も元の下書きを保つ。
export function ConversationPair({ office, initial, onSelect, list, open, onQuote, children }: PairProps) {
  const { t } = useOfficeT();
  const choices = useMemo(() => adjacentConversations(office, list), [office, list]);
  const [selected, setLocal] = useState(() => initial ?? choices.find((choice) => choice.origin)?.other.id ?? "");
  const setSelected = (id: string) => {
    setLocal(id);
    onSelect?.(id);
  };
  const pair = choices.find((choice) => choice.other.id === selected);
  const other = pair?.other;
  return (
    <div className="crew-pair flex min-h-0 min-w-0 flex-1 flex-col [container-type:inline-size]">
      {!!choices.length && !other && <HeaderItems>
        {choices.length === 1 ? <ChatButton label={t("pair.show")} hint={choices[0].other.name}
          onClick={() => setSelected(choices[0].other.id)}><Columns2 size={16} aria-hidden /></ChatButton>
          : <ChatHint text={t("pair.show")}>
            <label className="crew-icon-button crew-select">
              <Columns2 size={16} aria-hidden />
              <select value="" onChange={(e) => setSelected(e.target.value)} aria-label={t("pair.show")}>
                <option value="">{t("pair.show")}</option>
                {choices.map(({ other }) => <option key={other.id} value={other.id}>{other.name}</option>)}
              </select>
            </label>
          </ChatHint>}
      </HeaderItems>}
      {other && <div className="crew-pair-tools flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs">
        {other && <span className="min-w-0 flex-1 truncate font-semibold text-indigo-700" title={office.name}>
          {t("pair.active", { name: office.name })}
        </span>}
        {choices.length > 1 ? <label className="flex min-w-0 items-center gap-1">
          <Columns2 size={14} aria-hidden="true" />
          <select value={other?.id ?? ""} onChange={(e) => setSelected(e.target.value)} aria-label={t("pair.show")}
            className="min-w-0 max-w-44 rounded border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] p-1">
            <option value="">{t("pair.show")}</option>
            {choices.map(({ other }) => <option key={other.id} value={other.id}>{other.name}</option>)}
          </select>
        </label> : null}
        {other && <>
          <button type="button" className="flex items-center gap-1 py-1 font-semibold text-indigo-700 disabled:opacity-50"
            title={t(open ? "pair.open" : "pair.busy", { name: other.name })} disabled={!open}
            onClick={() => open?.(other.id)}><ArrowLeftRight size={14} aria-hidden="true" />{t("pair.switch")}</button>
          <button type="button" className="flex items-center gap-1 py-1 font-semibold text-indigo-700" onClick={() => setSelected("")}>
            <Maximize2 size={14} aria-hidden="true" />{t("pair.only")}
          </button>
        </>}
      </div>}
      <div className="unicrew-conversation-pair flex min-h-0 flex-1 flex-col" data-other={pair?.origin ? "original" : "side"}>
        {other && <History key={other.id} other={other} onQuote={onQuote} />}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </div>
    </div>
  );
}
