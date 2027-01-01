"use client";

import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { draftLimit } from "@/lib/office/prompt-link";
import { ArrowLeftToLine, Search } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import { followOutsideLinks } from "@/lib/outside-links";
import { keepDroppedFiles } from "@/lib/file-drop";
import { useOfficeT } from "@/lib/office/i18n";
import { canRunChatKey } from "@/lib/office/navigation";
import { copyReference } from "./copy-reference";
import { agentName } from "@/lib/office/agents";
import { conversationWindowKey, ConversationWindows, resolveConversationWindow, type ConversationWindow } from "@/lib/office/conversation-window";
import { draftKey } from "@/lib/office/composer-drafts";
import { displayHistory, needsWindow } from "@/lib/office/side-history";
import { memberAt, requestSender } from "@/lib/office/assigned-work";
import { openThreadFind } from "@/lib/office/thread-find";
import { RUN_SAVED, savedConversation } from "@/lib/office/store";
import { matchShortcut, shortcutFor } from "@/lib/shortcuts";
import { useShortcuts } from "@/lib/use-shortcuts";
import { handleComposerKey, openOverlay, type ComposerOptions } from "@/lib/office/composer-shortcut";
import { registerNoticeWindow } from "@/lib/notice-window";
import { showToast } from "@/lib/toast";
import type { Office, Staff, ThreadLine } from "@/lib/office/types";
import { UserMessage } from "@/components/UserAvatar";
import { AgentIcon } from "./AgentIcon";
import { ChatButton } from "./ChatHint";
import { HeaderSlot, ProjectCrumb } from "./ChatHeader";
import { currentJobTitle, listTitle } from "@/lib/office/conversation-list";
import { ChatTimeline } from "./ChatTimeline";

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener(RUN_SAVED, update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener(RUN_SAVED, update);
  };
}

function readRows(raw: string | null | undefined, office: Office, member: Staff) {
  if (member.lead) return displayHistory(raw, office.id);
  if (raw === null) return [];
  if (!raw) return null;
  try {
    const record = JSON.parse(raw);
    if (record?.officeId !== office.id) return null;
    const list: ThreadLine[] = record.threads?.[member.id] ?? [];
    if (!Array.isArray(list)) return null;
    const lead = office.staff.find((s) => s.lead);
    return list.slice(-100).flatMap((line) => {
      if (!line || !["direct", "in", "out", "system"].includes(line.role) ||
          typeof line.text !== "string" || typeof line.id !== "string") return [];
      const assigned = line.role === "in";
      return [{
        id: line.id, user: line.role === "direct", system: line.role === "system", text: line.text, unconfirmed: false, ...needsWindow(line),
        agent: assigned ? requestSender(line) ?? agentName(office, lead) : memberAt(line, agentName(office, member)),
        provider: assigned ? line.sender?.provider ?? lead?.provider : line.agent?.provider ?? member.provider,
      }];
    });
  } catch {
    return null;
  }
}

// 元の窓でほかの会話を選んでも、この窓は同じ宛先の履歴と下書きだけを扱う。
function Parked({ office, member, draft, edit }: {
  office: Office; member: Staff; draft: string; edit: (value: string) => void;
}) {
  const { t } = useOfficeT();
  const raw = useSyncExternalStore(subscribe, () => savedConversation(office), () => null);
  const rows = useMemo(() => readRows(raw, office, member), [raw, office, member]);
  const log = useRef<HTMLDivElement>(null);
  return <section className="flex min-h-0 flex-1 flex-col">
    <ChatTimeline log={log} threadKey={"parked-" + draftKey(office, member)} mine={rows?.findLast((line) => line.user)?.id} last={rows?.at(-1)?.id}>
      {!rows && <p role="alert">{t("pop.history")}</p>}
      {rows?.map((line, i) => <div key={line.id + i} data-timeline-row={line.id}>
        {line.user ? <>
          {line.unconfirmed && <p className="text-right text-xs">{t("pair.record")}</p>}
          <UserMessage>{line.text}</UserMessage>
        </> : <>
          {!line.system && <div className="mb-1 text-xs text-[var(--crew-muted)]">
            <AgentIcon provider={line.provider ?? member.provider} />{line.agent ?? agentName(office, member)}
          </div>}
          <div data-agent-body={line.system ? undefined : ""} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{line.text}</div>
          {line.card && <p className="mt-1 text-xs">{t("pop.card")}</p>}
        </>}
      </div>)}
    </ChatTimeline>
    <footer className="unicrew-chat-footer">
      <textarea aria-label={t("pop.draft")} placeholder={t("pop.draft")} value={draft} rows={2}
        className="block w-full resize-none rounded-xl bg-[var(--crew-panel)] p-3 text-sm"
        onChange={(e) => edit(e.target.value)} maxLength={member.lead ? undefined : draftLimit(draft.length)} />
    </footer>
  </section>;
}

interface Props {
  manager: ConversationWindows;
  offices: Office[];
  current: string | null;
  canSwitch: boolean;
  options: ComposerOptions;
  stopOnEscape: (event: KeyboardEvent, owner: Document) => void;
  blocked: boolean;
  activate: (key: string) => boolean;
  drafts: Record<string, string>;
  edit: (key: string, text: string) => void;
  standard: boolean;
  width: string;
  contrast: boolean;
  /** 本体で開いている会話の、いまの仕事の題（保存を待たずに別窓の見出しへ出す） */
  liveJob?: { officeId: string; job?: string } | null;
  children: ReactNode;
}

function Frame({ item, manager, offices, current, canSwitch, blocked, options, stopOnEscape, activate, drafts, edit, standard, width, contrast, liveJob, children }:
  Props & { item: ConversationWindow }) {
  const { t } = useOfficeT();
  const { t: tr } = useTranslation();
  const target = useMemo(() => resolveConversationWindow(item.key, offices), [item, offices]);
  // 見出しは本体の一覧・見出しと同じ題（本人が付けた題 > いまの仕事の題 > 前からの題）。
  // 本体で開いている会話は本体の題をそのまま使い、ほかの会話は保存した記録から読む
  const savedRun = useSyncExternalStore(subscribe, () => target ? savedConversation(target.office) : null, () => null);
  const heading = useMemo(() => {
    if (!target) return "";
    if (liveJob && liveJob.officeId === target.office.id) return listTitle(target.office, { job: liveJob.job }) ?? t("project.new");
    let job: string | undefined;
    try {
      const record = savedRun ? JSON.parse(savedRun) : null;
      if (record?.officeId === target.office.id) job = currentJobTitle(record);
    } catch { /* 読めない記録は仕事の題なしとして扱う */ }
    return listTitle(target.office, { job }) ?? t("project.new");
  }, [savedRun, target, t, liveJob]);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const active = current === item.key;
  const [failed, setFailed] = useState(false);
  const { bindings, system } = useShortcuts(target?.office.worktree?.source ?? target?.office.workspace ?? null);
  const locked = blocked;
  useLayoutEffect(() => registerNoticeWindow(item.view), [item]);
  useLayoutEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const owner = item.chat.ownerDocument;
      if (!event.shiftKey && !event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "w") {
        if (!openOverlay(owner)) {
          event.preventDefault();
          manager.close(item.key, item.view);
        }
        return;
      }
      if (locked || !target || document.querySelector("dialog[open]")) return;
      if (active && event.key === "Escape") return stopOnEscape(event, owner);
      const action = matchShortcut(bindings, event, "office", system);
      if (action === "copyReference" && !openOverlay(owner) && canRunChatKey(event, action)) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) copyReference(target.office, target.member, t);
        return;
      }
      if (action && (active || action === "threadFind")) handleComposerKey(owner, event, action, options);
    };
    item.view.addEventListener("keydown", key);
    return () => item.view.removeEventListener("keydown", key);
  }, [item, manager, bindings, system, options, active, stopOnEscape, target, locked, t]);

  useEffect(() => isTauri() ? followOutsideLinks(item.view) : undefined, [item]);
  useEffect(() => keepDroppedFiles(item.view), [item]);

  const front = (close: boolean) => {
    setFailed(false);
    void manager.bringBack(item, close).catch((error) => {
      console.warn("元の画面を開けませんでした", error);
      setFailed(true);
    });
  };
  const ready = !!target && !locked && (active || canSwitch);
  const leave = () => {
    if (!target || active || ready && activate(item.key)) front(true);
    else front(false);
  };
  return <div className="crew-shell relative flex min-h-0 flex-1" data-popout-chat=""
    data-crew-default={standard} data-chat-width={width} data-high-contrast={contrast}>
    <main className="crew-main flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="crew-header">
        <div className="crew-breadcrumb">
          {target && <>
            {target.office.workspace && <span className="crew-crumb-folder" title={target.office.workspace}>
              <ProjectCrumb office={target.office} /> /</span>}
            <h1 className="truncate"><bdi>{heading}</bdi></h1>
            <h2 className="crew-recipient"><AgentIcon provider={target.member.provider} size={16} />
              <bdi>{agentName(target.office, target.member)}</bdi></h2>
          </>}
        </div>
        <div className="crew-header-actions">
          <div ref={setSlot} className="crew-header-items" inert={locked} />
          {target && <ChatButton label={tr("find.chat")} hint={shortcutFor(bindings, "threadFind", "office")} data-find-thread="" disabled={locked}
            onClick={() => openThreadFind(item.view.document)}><Search size={16} aria-hidden /></ChatButton>}
          <ChatButton label={t(!active && !ready && target ? "pop.front" : "pop.back")} data-pop-back="" onClick={leave}>
            <ArrowLeftToLine size={16} aria-hidden />
          </ChatButton>
        </div>
      </header>
      {failed && <p role="alert" className="p-3 text-sm">{t("pop.error")}</p>}
      {!target ? <p className="m-auto p-4 text-sm" role="status">{t("pop.changed")}</p> : <>
        {(!active || locked) && <div className="flex flex-wrap items-center justify-center gap-2 px-3 py-2 text-xs">
          <span role="status">{t(ready ? "pop.read" : "pop.locked")}</span>
          {ready ? <button type="button" className="font-semibold underline" onClick={() => {
            if (!activate(item.key)) front(false);
          }}>{t("pop.use")}</button> : <button type="button" className="underline" onClick={() => front(false)}>{t("pop.front")}</button>}
        </div>}
        <div className="flex min-h-0 flex-1 flex-col" inert={locked}>
          <HeaderSlot.Provider value={slot}>
            {active ? children :
              <Parked office={target.office} member={target.member}
                draft={drafts[draftKey(target.office, target.member)] ?? ""} edit={(value) => edit(item.key, value)} />}
          </HeaderSlot.Provider>
        </div>
      </>}
    </main>
  </div>;
}

// 本体の確認画面を別窓から飛び越えない。窓の数にかかわらず監視は一つ。
function observeDialogs(update: () => void) {
  const watcher = new MutationObserver((changes) => {
    if (changes.some((change) => change.type === "attributes" ||
      [...change.addedNodes, ...change.removedNodes].some((n) =>
        n instanceof Element && (n.matches("dialog") || n.querySelector("dialog"))))) update();
  });
  watcher.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
  return () => watcher.disconnect();
}
const noWindows = () => () => {};
const dialogOpen = () => !!document.querySelector("dialog[open]");

export function WindowHost(props: Props) {
  const { manager } = props;
  const items = useSyncExternalStore(manager.subscribe, manager.snapshot, manager.snapshot);
  const modal = useSyncExternalStore(items.length ? observeDialogs : noWindows, dialogOpen, () => false);
  useEffect(() => {
    window.addEventListener("pagehide", manager.closeAll);
    return () => {
      window.removeEventListener("pagehide", manager.closeAll);
      manager.closeAll();
    };
  }, [manager]);
  return items.map((item) => createPortal(<Frame {...props} blocked={props.blocked || modal} item={item} />, item.chat, item.id));
}

export function useConversationWindows(office: Office | null, member: Staff | null | undefined) {
  const { t } = useOfficeT();
  const [manager] = useState(() => new ConversationWindows());
  const current = office && member ? conversationWindowKey(office, member) : null;
  const open = current ? () => {
    void manager.open(current).then((ready) => {
      if (!ready) showToast(t("pop.error"), "error");
    }, (error) => {
      console.warn("会話用の窓を準備できませんでした", error);
      showToast(t("pop.error"), "error");
    });
  } : undefined;
  return { manager, open, current };
}
