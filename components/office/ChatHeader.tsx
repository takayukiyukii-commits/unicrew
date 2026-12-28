"use client";

import { labelRaw, parseProjectLabel } from "@/lib/project-label";
import { projectRoot, subscribePreferences } from "@/lib/project-preferences";
import { createContext, useContext, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { ariaBinding } from "@/lib/shortcuts";
import { openThreadFind } from "@/lib/office/thread-find";
import { ExternalLink, Search, Files, FolderClosed, Globe, PanelBottom, PanelLeftOpen, PanelRight } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { useOfficeT } from "@/lib/office/i18n";
import { staffDisplayName } from "@/lib/office/job-name";
import { chatTitle, readChatTitles } from "@/lib/office/chat-titles";
import type { Office, Staff } from "@/lib/office/types";
import { currentJobTitle, listTitle } from "@/lib/office/conversation-list";
import { AgentIcon } from "./AgentIcon";
import { ChatButton } from "./ChatHint";
import { windowRow } from "@/lib/window-frame";

export interface ChatNavigation {
  phoneHeader?: Ref<HTMLSpanElement>;
  menu: ReactNode;
  tools: ReactNode;
  hint?: (action: import("@/lib/shortcuts").ShortcutAction) => string | undefined;
  findKey?: string;
  projectFindKey?: string;
  onProjectFind?: () => void;
  sidebar: Ref<() => void>;
  explorer: boolean;
  onExplorer: () => void;
  below: boolean;
  onTerminal?: () => void;
  onRoutines?: () => void;
  pickFolder: () => void;
}

// 会話と個別の依頼で操作は異なる。入力や確認の状態は各会話に持たせ、見出しだけ共用する。
export const HeaderSlot = createContext<HTMLDivElement | null | undefined>(undefined);

export function HeaderItems({ children }: { children: ReactNode }) {
  const slot = useContext(HeaderSlot);
  return slot === undefined ? children : slot ? createPortal(children, slot) : null;
}

export function folderLabel(path: string | null | undefined) {
  return path?.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

export function useProjectLabel(root: string | null) {
  const raw = useSyncExternalStore(subscribePreferences, () => labelRaw(root), () => null);
  return parseProjectLabel(raw)?.label;
}

export function ProjectCrumb({ office }: { office: Office }) {
  const name = useProjectLabel(projectRoot(office));
  return <bdi className="truncate">{name || folderLabel(office.workspace)}</bdi>;
}

export function ChatHeader({ office, recipient, run, navigation, left, right, toggleLeft, toggleSide, slot, sideRef, leftRef, browser, onPopOut, details }: {
  details?: ReactNode;
  onPopOut?: () => void;
  office: Office; recipient: Staff | null | undefined; navigation?: ChatNavigation;
  /** 仕事名を出すための「いま」（無ければ AI の名前だけ） */
  run?: { staff: Record<string, { job?: string } | undefined>; usage?: { title?: string; titlePrivate?: boolean } } | null;
  browser?: { showing: boolean; toggle: () => void };
  left: boolean; right: boolean; toggleLeft: () => void; toggleSide: () => void;
  slot: Ref<HTMLDivElement>; sideRef: Ref<HTMLButtonElement>; leftRef: Ref<HTMLButtonElement>;
}) {
  const { t, names, locale } = useOfficeT();
  const { t: tr } = useTranslation();
  const role = recipient?.lead ? names.lead : names.member;
  const name = staffDisplayName(office, run, recipient, locale, t("staff.unset"));
  // 一覧の行と同じ題（本人が付けた題 > いまの仕事の題 > 前からの題）
  const heading = listTitle(office, { job: currentJobTitle(run) }) ?? t("project.new");
  // 本人が付けたチャット名は見出しの先に出し、AI の名前（と仕事名）を役目の位置に残す
  const titles = useSyncExternalStore(subscribePreferences, () => readChatTitles(office.id) ?? null, () => null);
  const custom = chatTitle(titles, recipient?.id);
  return <header className="crew-header" ref={windowRow} data-window-grab="">
    <div className="crew-breadcrumb">
      {!left && <>
        <ChatButton ref={leftRef} label={tr("sidebar.expandShort")} aria-expanded={false} aria-keyshortcuts={ariaBinding(navigation?.hint?.("sidebar"))} hint={navigation?.hint?.("sidebar")}
          onClick={toggleLeft}><PanelLeftOpen size={16} aria-hidden /></ChatButton>
        <span className="crew-compact-brand">{navigation?.menu}</span>
      </>}
      {office.workspace && <span className="crew-crumb-folder" title={office.workspace}>
        <FolderClosed size={15} aria-hidden /><ProjectCrumb office={office} /><span aria-hidden>/</span>
      </span>}
      <h1 className="truncate" title={heading}><bdi>{heading}</bdi></h1>
      <h2 className="crew-recipient" title={[custom, name, role].filter(Boolean).join(" · ")}>
        <AgentIcon provider={recipient?.provider} size={16} /><bdi>{custom ?? name}</bdi>
        {custom ? <bdi className="crew-role truncate">{name}</bdi> : recipient && role && <bdi className="crew-role truncate">{role}</bdi>}
      </h2>
    </div>
    <div className="crew-header-actions" role="group" aria-label={t("crew.layoutMore")}>
      <div className="crew-header-items" ref={slot} />
      {onPopOut && <ChatButton label={t("pop.open")} data-pop-chat="" onClick={onPopOut}>
        <ExternalLink size={15} aria-hidden />
      </ChatButton>}
      {!browser?.showing && <ChatButton data-find-thread="" label={tr("find.chat")} aria-keyshortcuts={ariaBinding(navigation?.findKey)} hint={navigation?.findKey}
        onClick={() => openThreadFind()}><Search size={15} aria-hidden /></ChatButton>}
      {navigation && <>
        <ChatButton data-toggle-files="" label={tr(navigation.explorer ? "palette.explorer.close" : "palette.explorer.open")}
          aria-pressed={navigation.explorer} onClick={navigation.onExplorer}><Files size={16} aria-hidden /></ChatButton>
        {navigation.onTerminal && (navigation.below || !recipient || recipient.lead) && <ChatButton label={tr(navigation.below ? "terminalDock.hide" : "sidebar.terminal")}
          hint={navigation.below ? undefined : tr("terminalDock.below")} aria-pressed={navigation.below} onClick={navigation.onTerminal}>
          <PanelBottom size={17} aria-hidden />
        </ChatButton>}
      </>}
      {browser && <ChatButton label={tr("web.title")} aria-pressed={browser.showing} data-toggle-web=""
        onClick={browser.toggle}><Globe size={16} aria-hidden /></ChatButton>}
      {navigation?.phoneHeader && <span className="contents" ref={navigation.phoneHeader} />}
      {details}
      <ChatButton ref={sideRef} data-toggle-side="" onClick={toggleSide} aria-expanded={right}
        label={t(right ? "crew.sideClose" : "crew.sideOpen")} hint={right ? t("crew.sideOpen") : undefined}>
        <PanelRight size={17} aria-hidden />
      </ChatButton>
    </div>
  </header>;
}
