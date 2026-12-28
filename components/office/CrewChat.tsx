"use client";

/**
 * 束ね役のチャット（2026-12-13 段3・計画 4.12／4.6）。オフィスの絵の画面の代わり。
 *
 * - 左：会話の一覧。いちばん上が取りまとめ役（親の会話）、その下に社員（子の会話）を
 *   「あなたの番／作業中／手が空いている／終わった」に分けて並べる（前の案件ボードの4列と同じ分け方）
 * - 真ん中：選んだ会話。取りまとめ役なら指示の欄（BossDesk）、社員ならその人の会話（渡された仕事・道具・返事）
 * - 右：納品・知らせ・相談の受け箱（OfficeSide）
 */
import { useClock } from "@/components/TimeFormat";
import { MessageCopyButton } from "./MessageCopyButton";
import { ReadReplyButton } from "./ReadReplyButton";
import { WorkNotes } from "./WorkDetails";
import { UserMessage } from "../UserAvatar";
import { AgentIcon } from "./AgentIcon";
import { UsagePopup } from "./UsagePopup";
import { findChatReference, isChatReference } from "@/lib/office/chat-reference";
import { ariaBinding } from "@/lib/shortcuts";
import { destination, type ConversationTrail, type Direction } from "@/lib/office/navigation";
import { groupProjects, type Project } from "@/lib/office/projects";
import { listProjects, projectTitle, readScope, saveScope, scopedProject, subscribeScope } from "@/lib/office/project-list";
import { closedProjects } from "@/lib/office/store";
import { catalogRaw } from "@/lib/project-catalog";
import { subscribePreferences } from "@/lib/project-preferences";
import { ProjectsDialog, type ProjectActions } from "./ProjectsDialog";
import { ChatButton, ChatHint } from "./ChatHint";
import { ConversationList, useChoiceLabel } from "./ConversationList";
import { ListTitleDialog } from "./ListTitleDialog";
import { markRead, type ListSettings } from "@/lib/office/conversation-list";
import { HeaderItems, useProjectLabel, type ChatNavigation } from "./ChatHeader";
import { useTranslation } from "@/lib/i18n";
import { AndroidButton } from "@/components/AndroidPreview";
import { androidContext } from "@/lib/android-preview";
import { composerEnter, type SendSetting } from "@/lib/office/composer-enter";
import { ComposerWorkspace, type OpenWorkspace } from "./ComposerWorkspace";
import { ChatComposer } from "./ChatComposer";
import { captureFeedback } from "@/lib/office/capture-feedback";
import { AttachmentButton } from "./AttachmentButton";
import type { Attachment } from "@/lib/office/attachments";
import { memberAt, requestSender } from "@/lib/office/assigned-work";
import type { TurnPick } from "@/lib/office/turn-model";
import { modelLabel, type ModelChoice } from "@/lib/office/model-options";
import type { AppSettings } from "@/lib/types";
import { historyDraft, providerQuote } from "@/lib/office/provider-quote";
import type { ChangeProvider } from "./ComposerProvider";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { useTurnModel, type KeepModel } from "./ModelPicker";
import { LiveAnswer } from "./LiveAnswer";
import { WorkTime, lastActivity } from "./WorkStatus";
import { canResumeTask, canStopTask, lastDelegation } from "@/lib/office/delegated-task";
import { workSince } from "@/lib/office/work-view";
import { ChatTimeline, followLatest } from "./ChatTimeline";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ARCHIVE_JUMP, takeArchiveRequest } from "@/lib/office/archive-jump";
import { Archive, ArrowLeft, ArrowRight, CornerUpLeft, FileSearch, FolderKanban, FolderOpen, GitBranch, Hammer, List, PanelLeftClose, Pencil, Search, Settings2, SquarePen, SquareTerminal, UserPlus } from "lucide-react";
import { ResultInChat } from "./ResultInChat";
import { Markdown } from "@/components/Markdown";
import { useReplyActions } from "./ReplyActions";
import { activeMsOf, boardOf, canDirect, leadOf, waitingForBoss, type BoardColumn } from "@/lib/office/engine";
import { useComposerCommands } from "./useComposerCommands";
import { useComposerReferences } from "./useComposerReferences";
import { useComposerFocus } from "./useComposerFocus";
import { usePromptHistory } from "./usePromptHistory";
import { usePttTarget } from "./usePttTarget";
import { useOfficeT } from "@/lib/office/i18n";
import type { TerminalActivity } from "@/lib/office/terminal-link";
import type { Office, OfficeRun, Staff, ThreadLine } from "@/lib/office/types";
import { mayOrganize, ORGANIZE, sectionFor, type Choice } from "@/lib/office/organize";
import { updateSettings } from "@/lib/settings-store";
import { showToast } from "@/lib/toast";
import { usageView, defaultUsage } from "@/lib/office/usage-options";
import { useUsageOptions } from "@/lib/office/use-usage-options";
import { usePrices } from "@/lib/office/use-prices";
import { showUsd, usageDays } from "@/lib/office/pricing";
import { limitView } from "@/lib/office/limit-wait";
import { TokenAmounts } from "./TokenAmounts";
import { totalTokens } from "@/lib/office/token-budget";
import { recentUsage } from "@/lib/office/usage";
import { codexPlaceFor } from "@/lib/office/codex-place";
import { taskNameId } from "@/lib/display-names/catalog";
import { nameSearchKey } from "@/lib/display-names/store";
import { agentName, agentTitle, knownAgent, taskKind, taskLabel } from "@/lib/office/agents";
import { jobTitle } from "@/lib/office/job-name";
import { chatTitle, readChatTitles, saveChatTitle } from "@/lib/office/chat-titles";

const ORDER: BoardColumn[] = ["waiting", "working", "idle", "done"];
const DOT: Record<BoardColumn, string> = {
  waiting: "bg-amber-400",
  working: "bg-indigo-500",
  idle: "bg-slate-300",
  done: "bg-emerald-500",
};

function DailyUsage({ rows, days, now }: { rows: OfficeRun["history"]; days: number; now: number }) {
  const { t } = useOfficeT();
  const prices = usePrices();
  const [selected, setSelected] = useState("");
  const daily = useMemo(() => usageDays(rows, now, days, prices ?? {}), [rows, now, days, prices]);
  const providers = [...new Set(daily.map((d) => d.provider ?? "unknown"))];
  const provider = providers.find((name) => name === selected) ??
    providers.find((name) => name !== "unknown") ?? providers[0];
  if (!provider) return <p>{t("usage.none")}</p>;
  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-center"><AgentIcon provider={provider} /><select className="min-w-0 flex-1 rounded border bg-white p-1" aria-label={t("usage.provider")}
        value={provider} onChange={(e) => setSelected(e.target.value)}>
        {providers.map((id) => <option key={id} value={id}>
          {id === "unknown" ? t("usage.legacy") : agentTitle(id)}
        </option>)}
      </select></div>
      <p>{t("usage.dailyHint")}</p>
      {daily.filter((d) => (d.provider ?? "unknown") === provider).map((d) =>
        <div key={d.day} className="border-t py-1 tabular-nums">
          <time dateTime={d.day} className="font-semibold">{d.day}</time>
          <TokenAmounts counts={d} />
          {d.reported !== null && <p>{t("usage.reported", { amount: showUsd(d.reported) })}</p>}
          {d.estimated !== null && <p>{t("usage.estimated", { amount: showUsd(d.estimated) })}</p>}
          {!!d.unknown && <p>{t("usage.unknown", { n: d.unknown })}</p>}
        </div>)}
    </div>
  );
}

/** この仕事で使った量と、選択中の会話の履歴。 */
function UsageLine({ office, run, spent, hide, codexInWsl }: { office: Office; run: OfficeRun; spent?: boolean; hide?: boolean; codexInWsl?: boolean }) {
  const { t, locale } = useOfficeT();
  const clock = useClock();
  const [days, setDays] = useState(7);
  const [showDays, setShowDays] = useState(false);
  const remaining = spent !== true;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), run.busy ? 1000 : 30000);
    return () => clearInterval(id);
  }, [run.busy, run.history]);
  const secs = Math.floor(activeMsOf(run.usage, now) / 1000);
  const m = Math.floor(secs / 60);
  const time = locale === "ja" ? (m > 0 ? `${m}分${secs % 60}秒` : `${secs}秒`) : m > 0 ? `${m}m ${secs % 60}s` : `${secs}s`;
  const tokens = totalTokens(run.usage);
  const used = !!(run.usage.leadTurns || run.usage.staffTurns || tokens || secs);
  const currentJob = (
    <div data-current-usage="">
      <div className="font-bold text-slate-600">{t("top.usage")}</div>
      <div>
        {t("top.leadTurns")} {t("top.times", { n: run.usage.leadTurns })}・{t("top.staffTurns")} {t("top.times", { n: run.usage.staffTurns })}
      </div>
      <div>
        {t("top.tokens")} {tokens.toLocaleString()}・{t("top.time")} {time}
      </div>
    </div>
  );
  const {options,invalid} = useUsageOptions();
  const usageRows = useMemo(() => defaultUsage(options) ? run.history : usageView(run.history ?? [],now,options),
    [run.history,now,options]);
  const total = recentUsage(usageRows, now, days);
  const limits = (run.limits ?? []).flatMap((limit) => {
    const view = limit.source === "codex" && codexInWsl ? null : limitView(limit, now);
    if (!view) return [];
    const provider = limit.source ?? "claude";
    const members = office.staff.filter(s => s.provider === provider && s.cliProfile === limit.cliProfile);
    if (limit.cliProfile && !members.length) return [];
    const label = limit.cliProfile ? members.map(s => agentName(office,s)).join(", ") :
      office.staff.some(s=>s.provider===provider && s.cliProfile) ? t("usage.defaultConnection") : "";
    return [{ ...limit, ...view, label }];
  });
  const when = (at: number) => clock.date(at, "short");
  return (
    <div className="px-3 py-2 text-[11.5px] leading-relaxed text-slate-500" title={t("top.tokensHint")}>
      {!hide && <details className="mb-2 max-h-[40vh] overflow-y-auto text-slate-700">
        <summary className="cursor-pointer py-1 text-[13px] font-bold text-indigo-700">{t("usage.title")}</summary>
        {!used && currentJob}
        {invalid?<p role="alert">{t("usageView.error")}</p>:!defaultUsage(options)&&<p>{t("usageView.adjusted")}</p>}
        <select className="my-1 w-full rounded border bg-white p-1" value={days} aria-label={t("usage.period")} onChange={(e) => setDays(Number(e.target.value))}>
          {[1, 7, 30, 90].map((n) => <option key={n} value={n}>{n === 1 ? t("usage.hours") : t("usage.days", { n })}</option>)}
        </select>
        <TokenAmounts counts={total} />
        <p>{t("usage.cost")} {total.usd === null ? t("usage.none") : showUsd(total.usd)}</p>
        <details className="mt-2" onToggle={(e) => setShowDays(e.currentTarget.open)}>
          <summary className="cursor-pointer font-semibold text-indigo-700">{t("usage.daily")}</summary>
          {showDays && <DailyUsage rows={usageRows} days={days} now={now} />}
        </details>
        <p className="mt-1 text-slate-500">{t("usage.note")}</p>
        <h4 className="mt-2 font-bold">{t("usage.limits")}</h4>
        {codexInWsl && <p>{t("codexPlace.limits")}</p>}
        {!limits.length ? !codexInWsl && t("usage.noData") : <label><input type="checkbox" checked={remaining} onChange={(e) => {
          if (!updateSettings({ usageSpent: e.target.checked ? undefined : true }).ok) showToast(t("usage.saveFailed"), "error");
        }} /> {t("usage.left")}</label>}
        {limits.map((l) => {
          const value = Math.round((remaining ? 1 - l.utilization : l.utilization) * 1000) / 10;
          const period = t(l.source === "codex" ? `usage.codex.${l.window}` : `usage.${l.window}`);
          const label = l.label ? l.label + " · " + period : period;
          return <div key={[l.source,l.window,l.cliProfile].join(".")} data-limit-row="" className="mt-2">
            <div><AgentIcon provider={l.source ?? "claude"} />{label} · {t(remaining ? "usage.remaining" : "usage.spent")} {value}%</div>
            <progress className="block w-full accent-indigo-600" aria-label={label} max={100} value={value} />
            <div>{t("usage.reset", { time: when(l.resetsAt) })}</div>
            <div>{t("limit.countdown", { hours: l.hours, minutes: l.minutes })}</div>
            <div>{t(l.gap > 0 ? "limit.fast" : l.gap < 0 ? "limit.slow" : "limit.even", { gap: Math.abs(l.gap) })}</div>
            <div>{t("usage.at", { time: when(l.at) })}</div>
          </div>;
        })}
      </details>}
      {!!run.usage.tokenBudget && <div className={run.usage.budgetStopped ? "font-bold text-[var(--crew-ink)]" : ""}>
        {t(run.usage.budgetStopped ? "budget.halted" : "budget.active", {
          total: run.usage.tokenBudget.toLocaleString(), left: Math.max(0, run.usage.tokenBudget - tokens).toLocaleString(),
        })}
      </div>}
      {!hide && used && currentJob}
    </div>
  );
}

export function CrewList({
  navigation, visible, inactive, onCollapse, onNew, projectActions,
  spent,
  listSettings = {}, gitHub,
  directIdleDays = listSettings.chatIdleDays,
  office,
  offices,
  run,
  selected,
  runGoals,
  activities,
  canEnterRun,
  onEnterRun,
  onSelect,
  readOnly,
  onSwitchOffice, onDeleteConversation, onDeleteMany, onRenameConversation, draftIds,
  trail,
  onNavigate,
  listKeys,
  onReference,
  onEditCompany,
  onEditStaff,
  onAddStaff,
  onOpenRun,
}: {
  navigation?: ChatNavigation;
  visible: boolean;
  inactive: boolean;
  onCollapse: () => void;
  onNew?: (folder?: string, topic?: string, fresh?: boolean) => unknown;
  projectActions?: ProjectActions;
  office: Office;
  offices: Office[];
  spent?: boolean;
  listSettings?: ListSettings;
  gitHub?: React.ReactNode;
  directIdleDays?: number;
  run: OfficeRun;
  /** 選んでいる会話（社員の id。null＝取りまとめ役） */
  selected: string | null;
  /** 動いている RUNner の仕事の数 */
  runGoals: number;
  /** ターミナルと RUNner で動いている作業（見るだけ。答えるのはターミナル・UNIHUB 側） */
  activities: TerminalActivity[];
  /** RUNner の仕事に人が入れるか（返事待ち・終わったばかり）。入れるときは、その行を「この仕事に入る」のボタンにする */
  canEnterRun?: (activity: TerminalActivity) => boolean;
  onEnterRun?: (key: string) => void;
  onSelect: (staffId: string | null) => void;
  readOnly?: boolean;
  onDeleteConversation?: (office: Office, next?: string) => void;
  onDeleteMany?: (offices: Office[], next?: string) => Promise<boolean>;
  onRenameConversation?: (office: Office, name: string) => Promise<boolean>;
  draftIds?: ReadonlySet<string>;
  onSwitchOffice: (id: string) => boolean | void;
  trail: ConversationTrail;
  onNavigate?: (direction: Direction) => void;
  /** 一覧の番号のキーを使えるか。作業中も、行を押したときと同じく確かめてから移る。 */
  listKeys?: boolean;
  onReference?: (link: string) => boolean;
  onEditCompany: () => void;
  /** 社員（取りまとめ役を含む）の設定を開く */
  onEditStaff: (staffId: string) => void;
  onAddStaff: () => void;
  onOpenRun: () => void;
}) {
  const { t, locale, names } = useOfficeT();
  const clock = useClock();
  const { t: tr } = useTranslation();
  const projects = useMemo(() => groupProjects(offices), [offices]);
  const catalog = useSyncExternalStore(subscribePreferences, catalogRaw, () => null);
  // catalog が変わったら名前を読み直す。
  const named = useMemo(() => { void catalog; return listProjects(offices, closedProjects()); }, [offices, catalog]);
  const filled = named.filter((p) => p.conversations.length);
  const picked = useSyncExternalStore(subscribeScope, readScope, () => "");
  const scope = scopedProject(named, picked)?.key ?? "";
  const [managing, setManaging] = useState(false);
  // 名前を変える窓を開いた時の、会話・行・保存の文字。保存の時にどれかが変わっていたら上書きしない
  const [renaming, setRenaming] = useState<{ officeId: string; id: string; raw: string | null | undefined } | null>(null);
  const titles = useSyncExternalStore(subscribePreferences, () => readChatTitles(office.id) ?? null, () => null);
  const chatTitleOf = (s: Staff) => chatTitle(titles, s.id);
  const lead = leadOf(office);
  const cols = useMemo(() => boardOf(run, office), [run, office]);
  const waiting = waitingForBoss(run);
  const [query, setQuery] = useState("");
  // 設定の「対応済みの会話」から来たら、絞り込みの文字を消す（探している間は束の見出しが出ない）
  useEffect(() => {
    const clear = () => { if (takeArchiveRequest("search")) setQuery(""); };
    clear();
    window.addEventListener(ARCHIVE_JUMP, clear);
    return () => window.removeEventListener(ARCHIVE_JUMP, clear);
  }, []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const groups = ["waiting", "working", "pinned", "idle", "done", "later", "archived"] as const;
  const needle = nameSearchKey(query);
  const reference = useMemo(() => findChatReference(query, offices), [query, offices]);
  const displayTask = (s: Staff) => {
    const kind = taskKind(s);
    return kind && (names[taskNameId(kind)] ?? taskLabel(s, locale));
  };
  // 取りまとめ役が付けた仕事名。無ければ見本で決めた仕事の区分。どちらも無ければ作らない（AI の名前だけ）
  const jobOf = (s: Staff) => s.id === lead?.id ? "" : run.staff[s.id]?.job || displayTask(s) || "";
  const entries = ORDER.flatMap((col) => cols[col].map((x) => ({ ...x, col })))
    .filter(({ staff: s, col }) => s.id !== lead?.id && (!needle || col === "waiting" ||
      [chatTitleOf(s) ?? "", agentName(office, s), taskKind(s), taskLabel(s, "en"), displayTask(s), jobOf(s), ...(names.member ? [names.member, "担当", "Assignee"] : [])]
        .some((v) => nameSearchKey(v).includes(needle)) ||
      run.threads?.[s.id]?.some((l) => l.text.toLowerCase().includes(query.trim().toLowerCase()))))
    .map((x) => ({ ...x, group: sectionFor(run, x.staff.id, now, directIdleDays) ?? x.col }))
    .sort((a, b) => (run.threads?.[b.staff.id]?.at(-1)?.at ?? 0) - (run.threads?.[a.staff.id]?.at(-1)?.at ?? 0));
  const showLead = lead && (!needle || waiting > 0 ||
    [chatTitleOf(lead) ?? "", agentName(office, lead), displayTask(lead), taskKind(lead), taskLabel(lead, "en"), names.lead, t("crew.leadSection")]
      .some((title) => title && nameSearchKey(title).includes(needle)) ||
    run.log.some((m) => m.text.toLowerCase().includes(query.trim().toLowerCase())));
  const row = (s: Staff, col: BoardColumn, note: string | null) => {
    const isLead = s.id === lead?.id;
    const role = isLead ? names.lead : names.member;
    const active = isLead ? selected === null : selected === s.id;
    const job = jobOf(s);
    const aiName = agentName(office, s, t("staff.unset"));
    const fromKind = !!job && job === displayTask(s);
    // 本人が付けたチャット名があれば1行目に出し、仕事名と AI の名前は2行目に残す（どの AI か分からなくならないように）
    const custom = chatTitleOf(s);
    const full = job ? (locale === "en" ? `${jobTitle(job, locale)} (${aiName})` : `${jobTitle(job, locale)}（${aiName}）`) : aiName;
    const shown = custom ?? (job ? jobTitle(job, locale) : aiName);
    const rename = !readOnly ? () => setRenaming({ officeId: office.id, id: s.id, raw: readChatTitles(office.id) }) : undefined;
    return (
      <div key={s.id} className="crew-agent-item">
        <button
          type="button"
          onClick={() => onSelect(isLead ? null : s.id)}
          onKeyDown={(e) => { if (e.key === "F2" && rename) { e.preventDefault(); rename(); } }}
          aria-current={active ? "true" : undefined}
          aria-keyshortcuts={rename ? "F2" : undefined}
          className="crew-agent-row flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left"
        >
          <span className={`mx-1 h-2 w-2 shrink-0 rounded-full ${DOT[col]}`} aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span data-agent-title="" className="block truncate text-[13px] font-bold text-slate-800" title={custom ? `${custom} · ${full}` : full}>
              <AgentIcon provider={s.provider} /><bdi>{shown}</bdi></span>
            {custom ? <bdi data-agent-ai="" className="block truncate text-[11.5px] text-slate-600">{full}</bdi>
              : job ? <bdi data-agent-ai="" className="block truncate text-[11.5px] text-slate-600">{aiName}</bdi>
              : role && <bdi className="block text-[11.5px] text-slate-600 [overflow-wrap:anywhere]">{role}</bdi>}
            <span className="block truncate text-[11.5px] text-slate-500" title={(!fromKind && displayTask(s)) || undefined}>
              {[!fromKind && displayTask(s), note ?? t(`board.${col}`)].filter(Boolean).join(" · ")}
            </span>
          </span>
        </button>
        {rename && <button type="button" data-rename-chat="" className="crew-agent-rename" onClick={rename}
          aria-label={t("crew.renameChatOf", { name: custom ? `${custom} · ${full}` : full })} title={t("crew.renameChat") + " (F2)"}>
          <Pencil size={13} aria-hidden />
        </button>}
      </div>
    );
  };
  // 会話を移ると一覧ごと作り直す（OfficeView の key）ので窓は閉じ、どちらの会話にも保存しない。
  // 保存の時にも会話と相手を照合し、合わなければ保存せずに知らせる（ListTitleDialog の知らせ）
  const renameOffice = renaming ? offices.find((o) => o.id === renaming.officeId) : undefined;
  const renameTarget = renameOffice?.staff.find((x) => x.id === renaming?.id);
  const renameSaved = renaming && renameTarget ? chatTitle(renaming.raw ?? null, renameTarget.id) : null;
  return (
    <aside data-key-region="sidebar" className="crew-list" aria-label={t("crew.listTitle")} hidden={!visible} inert={inactive}>
      <div className="crew-list-top" data-window-grab="">
        <ChatButton label={tr("chatMenu.closeList")} data-collapse-list="" aria-expanded={visible}
          aria-keyshortcuts={ariaBinding(navigation?.hint?.("sidebar"))} hint={navigation?.hint?.("sidebar")} onClick={onCollapse}><PanelLeftClose size={16} aria-hidden /></ChatButton>
        {navigation?.menu}
        <span className="flex-1" />
        {offices.length > 1 && ([
          ["back", ArrowLeft], ["forward", ArrowRight], ["worktree", GitBranch],
        ] as const).map(([direction, Icon]) => {
          const key = navigation?.hint?.(direction);
          const target = destination(trail, offices, direction);
          const label = t(("navigate." + direction) as "navigate.back" | "navigate.forward" | "navigate.worktree");
          if (direction === "worktree" && !target) return null;
          return <ChatButton key={direction} label={label} aria-keyshortcuts={ariaBinding(key)} data-navigate={direction}
            hint={[target?.office.name, key].filter(Boolean).join(" · ")}
            disabled={!onNavigate || !target} onClick={() => onNavigate?.(direction)}>
            <Icon size={15} aria-hidden />
          </ChatButton>;
        })}
      </div>
      <div className="crew-list-search">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5">
          <Search size={15} className="shrink-0" aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("crew.search")}
            aria-label={t("board.search")} title={t("board.search")} className="w-full min-w-0" />
        </label>
        {navigation?.onProjectFind && <ChatButton data-find-project="" label={tr("find.project")}
          aria-keyshortcuts={ariaBinding(navigation.projectFindKey)} hint={navigation.projectFindKey} onClick={navigation.onProjectFind}><FileSearch size={16} aria-hidden /></ChatButton>}
        {navigation && <ChatButton label={t("crew.folder")} onClick={navigation.pickFolder}><FolderOpen size={16} aria-hidden /></ChatButton>}
        <ChatButton label={tr("palette.thread.new")} onClick={() => onNew?.()} disabled={!onNew || readOnly}
          hint={!onNew ? tr("keys.busy") : undefined}><SquarePen size={15} aria-hidden /></ChatButton>
      </div>
      {(gitHub || listSettings.chatHideUsage !== true) && <div className="max-h-[30%] shrink-0 overflow-y-auto border-b border-[var(--color-border)] px-2 py-1">
        {gitHub}
        {listSettings.chatHideUsage !== true && <UsagePopup office={office} run={run}
          codexInWsl={office.staff.some(s => !!codexPlaceFor(s.provider, listSettings.codexWsl))} />}
      </div>}
      <div className="unipilot-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-2">
        <div>
          <div className="crew-project-actions">
            {filled.length > 1 ? <select data-project-scope="" aria-label={t("crew.scope")} title={t("crew.scope")} value={scope}
              className="crew-project-scope" onChange={(e) => saveScope(e.target.value)}>
              <option value="">{t("crew.allProjects")}</option>
              {filled.map((p) => <option key={p.key} value={p.key}>{projectTitle(p, filled)}</option>)}
            </select> : <span className="min-w-0 flex-1 truncate" title={t("list.title")}>{t("crew.allProjects")}</span>}
            {projectActions && <ChatButton label={t("projects.title")} data-open-projects="" aria-haspopup="dialog"
              onClick={() => setManaging(true)}><FolderKanban size={14} aria-hidden /></ChatButton>}
            {offices.length > 1 && <ChatHint text={t("crew.allChats")}>
              <label className="crew-icon-button crew-select"><List size={14} aria-hidden />
                <select aria-label={t("list.title")} value={office.id} onChange={(e) => {
                  const target = offices.find((o) => o.id === e.target.value);
                  if (!target || onSwitchOffice(target.id) === false || readOnly) return;
                  if (!markRead(target)) showToast(tr("sort.changed"), "error");
                }}>
                  {projects.map((p) => <ProjectOptions key={p.id} project={p} empty={t("company.workspaceNone")} />)}
                </select>
              </label>
            </ChatHint>}
            <ChatButton label={t("crew.companySettings")} disabled={readOnly} onClick={onEditCompany}><Settings2 size={14} aria-hidden /></ChatButton>
          </div>
          {isChatReference(query) ? <div data-reference-result="" className="my-2 text-xs [overflow-wrap:anywhere]">
            {reference ? <button type="button" className="flex w-full flex-col gap-1 rounded-md p-2 text-left hover:bg-black/5"
              disabled={!onReference || readOnly} onClick={() => { if (onReference?.(query)) setQuery(""); }}>
              <span className="font-semibold">{t("ref.open")}</span>
              <bdi>{reference.office.name}</bdi>
              <span><AgentIcon provider={reference.member.provider} /> <bdi>{agentName(reference.office, reference.member)}</bdi></span>
            </button> : <p role="status">{t("ref.missing")}</p>}
          </div> : <ConversationList offices={offices} run={run} current={office.id} scope={scope} query={needle} draftIds={draftIds}
            settings={listSettings} now={now} noResults={!!needle && !entries.length && !showLead}
            showCurrent={!!showLead} keys={!!listKeys && !inactive} readOnly={readOnly}
            onDelete={onDeleteConversation} onDeleteMany={onDeleteMany} onRename={onRenameConversation}
            choose={(id) => id === office.id ? onSelect(null) : onSwitchOffice(id)} onNew={onNew} />}
        </div>
        {renaming && renameTarget && <ListTitleDialog
          initial={renameSaved ?? (renameOffice === office && jobOf(renameTarget) ? jobTitle(jobOf(renameTarget), locale) : agentName(renameOffice!, renameTarget, t("staff.unset")))}
          label={t("crew.renameChat")} note={t("crew.renameNote")}
          reset={renameSaved ? t("crew.renameReset") : undefined}
          close={() => setRenaming(null)}
          save={(name) => renaming.officeId === office.id && office.staff.some((x) => x.id === renaming.id) &&
            saveChatTitle(renaming.officeId, renaming.id, name, renaming.raw) === "saved"} />}
        {managing && projectActions && <ProjectsDialog offices={offices} actions={projectActions} onNew={readOnly ? undefined : onNew} close={() => setManaging(false)} />}
        {lead && showLead ? (
          <div>
            <div className="mb-1 flex items-center px-1 text-[11.5px] font-bold text-slate-500">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t("crew.leadSection")}</span>
              {waiting > 0 ? <span className="rounded-full bg-amber-100 px-1.5 text-[11px] text-amber-900">{t("crew.yourTurn", { n: waiting })}</span> : null}
              <button type="button" disabled={readOnly} onClick={() => onEditStaff(lead.id)} title={t("crew.leadSettings")} aria-label={t("crew.leadSettings")} className="ml-1 rounded-md p-1 text-slate-500 hover:bg-slate-200">
                <Settings2 size={13} aria-hidden="true" />
              </button>
            </div>
            {row(lead, ORDER.find((c) => cols[c].some((x) => x.staff.id === lead.id)) ?? "idle", null)}
          </div>
        ) : null}
        {groups.map((col) => {
          const items = entries.filter((x) => x.group === col);
          if (items.length === 0) return null;
          return (
            <div key={col}>
              <div className="mb-1 px-1 text-[11.5px] font-bold text-slate-500">{t(`board.${col}`)}（{items.length}）</div>
              <div className="space-y-0.5">{items.map((x) => row(x.staff, x.col, col === "later" ? (run.staff[x.staff.id].placement?.until ? clock.date(run.staff[x.staff.id].placement!.until!) : t("board.forever")) : x.note))}</div>
            </div>
          );
        })}
        {activities.length > 0 ? (
          <div>
            <div className="mb-1 px-1 text-[11.5px] font-bold text-slate-500">{t("crew.activitySection")}</div>
            <ul className="space-y-0.5">
              {activities.map((a) => {
                const k = a.source === "runner" ? "run" : "term";
                const label = a.status === "waiting" ? t(`${k}.waiting`, { n: a.pane }) : a.status === "done" ? t(`${k}.done`, { n: a.pane }) : a.instruction ? t(`${k}.instruction`, { n: a.pane, text: a.instruction.replace(/\s+/g, " ").slice(0, 40) }) : t(`${k}.working`, { n: a.pane });
                return (
                  <li key={`${a.source}:${a.key ?? a.pane}`} className="flex items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-slate-600">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${a.status === "waiting" ? "bg-amber-400" : a.status === "done" ? "bg-emerald-500" : "bg-indigo-500"}`} aria-hidden="true" />
                    {onEnterRun && a.key && canEnterRun?.(a) ? (
                      <button type="button" data-enter-run={a.key} onClick={() => onEnterRun(a.key!)} title={t("run.enterHint")}
                        className="min-w-0 flex-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-left font-bold text-indigo-900 hover:bg-indigo-100 [overflow-wrap:anywhere]">
                        {t(a.status === "waiting" ? "run.enterWaiting" : "run.enterDone", { title: (a.instruction ?? a.key).replace(/\s+/g, " ").slice(0, 24) })}
                      </button>
                    ) : <span className="min-w-0 truncate" title={label}>{label}</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        <div className="flex items-center gap-1">
          <button type="button" disabled={readOnly} onClick={onAddStaff} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] font-bold text-indigo-600 hover:bg-indigo-50">
            <UserPlus size={15} className="shrink-0" aria-hidden /> <span className="[overflow-wrap:anywhere]">{t("crew.addStaff")}</span>
          </button>
        </div>
        <UsageLine office={office} run={run} spent={spent} hide={listSettings.chatHideUsage === true}
          codexInWsl={office.staff.some((s) => !!codexPlaceFor(s.provider, listSettings.codexWsl))} />
      {runGoals > 0 ? (
        <button type="button" onClick={onOpenRun} title={t("run.openHint")} className="m-2 rounded-lg bg-emerald-50 px-3 py-2 text-left text-[12px] font-bold text-emerald-900 ring-1 ring-emerald-200 hover:bg-emerald-100">
          {t("run.chip", { n: runGoals })}
        </button>
      ) : null}
      </div>
      {navigation?.tools}
    </aside>
  );
}

/** 社員1人の会話（子の会話）。渡された仕事・使った道具・返事を、古いものから並べる */
export function StaffThread({
  office,
  run,
  staff,
  onEdit,
  onBackToLead,
  onTerminal,
  stopping,
  onStop,
  stopKey,
  onTask,
  onDirect,
  settings, picked, setPicked, onKeepModel, onProvider, onPrepareAi,
  onAttach,
  onOrganize,
  draft,
  setDraft,
  ctrlEnter,
  onOpenWorkspace,
}: {
  office: Office;
  run: OfficeRun;
  staff: Staff;
  onEdit: () => void;
  onBackToLead: () => void;
  onTerminal?: () => void;
  ctrlEnter?: SendSetting;
  onOpenWorkspace?: OpenWorkspace;
  draft: string;
  setDraft: (value: string) => void;
  onOrganize: (choice: Choice) => void;
  settings: AppSettings;
  picked: ModelChoice | null;
  setPicked: (value: ModelChoice | null) => void;
  onKeepModel?: KeepModel;
  onProvider?: ChangeProvider;
  onPrepareAi?: () => void;
  onAttach?: (text: string, files: readonly Attachment[], pick?: TurnPick) => boolean;
  stopping?: boolean;
  /** 止める。確かめるのは受け取る側。 */
  onStop?: () => void;
  /** いま Esc でも止められるか */
  stopKey?: boolean;
  onTask?: (action: "task_stop" | "task_resume", taskId: string) => void;
  onDirect: (text: string, pick?: TurnPick) => boolean;
}) {
  const { t } = useOfficeT();
  const task = onTask ? lastDelegation(run, staff.id) : null;
  const taskAction = task && (canStopTask(run, staff, task) ? "task_stop"
    : canResumeTask(office, run, staff, task, "user") ? "task_resume" : null);
  const clock = useClock();
  const box = useRef<HTMLTextAreaElement | null>(null);
  const draftNow = useRef(draft);
  draftNow.current = draft;
  const insertFromScreen = (value: string) => {
    if (draftNow.current.trim()) return false;
    setDraft(value);
    return true;
  };
  useComposerFocus(box, office.id + "/" + staff.id);
  const history = usePromptHistory({ box, run, staffId: staff.id, value: draft, setValue: setDraft });
  const references = useComposerReferences({ box, office, staff, value: draft, setValue: setDraft });
  const control = useTurnModel(office, run, settings, staff, picked);
  const replyLinks = useReplyActions({ office, id: staff.id, provider: staff.provider,
    here: !control.place.name, box, set: setDraft, max: 4000 });
  const commands = useComposerCommands({ text: draft, box, onlySkills: true,
    skills: { workspace: office.workspace, provider: staff.provider, enabled: settings.showSkillsInSlashMenu !== false && !control.place.name,
      disabled: references.disabled, key: JSON.stringify([office.id, office.folderVisit, staff.id]), select: setDraft },
  });
  const name = agentName(office, staff, t("staff.unset"));
  const ready = canDirect(run, office, staff.id);
  const send = () => {
    if (commands.intercept()) return;
    if (!stopping && ready && !control.blocked && draft.trim() && onDirect(draft.trim(), control.pick)) {
      followLatest(logRef.current);
      setDraft("");
      setPicked(null);
    }
  };
  const pttFrame = usePttTarget({
    mark: JSON.stringify([office.id, office.workspace, office.folderVisit, staff.id, staff.provider]),
    name,
    ready: !!office.workspace,
    insertOnly: !!stopping || !ready || control.blocked,
    text: draft, setText: setDraft,
    send: (words) => {
      if (stopping || !ready || control.blocked || !onDirect(words, control.pick)) return false;
      followLatest(logRef.current);
      setPicked(null);
      return true;
    },
  });
  const lines: ThreadLine[] = run.threads?.[staff.id] ?? [];
  const rt = run.staff[staff.id];
  const lead = leadOf(office);
  const choiceLabel = useChoiceLabel(settings.chatReminders);
  const live = rt && (rt.status === "working" || rt.status === "waiting");
  const liveTools = rt ? Object.values(rt.tools) : [];
  const logRef = useRef<HTMLDivElement | null>(null);
  return (
    <section ref={pttFrame} data-ptt-id="office" className="flex min-h-0 w-full min-w-0 flex-1 flex-col bg-[var(--crew-canvas)] text-[var(--crew-ink)]" aria-label={t("crew.threadOf", { name })}>
      <HeaderItems>
        {lead && <ChatButton label={t("crew.parentBar", { lead: agentName(office, lead) })} onClick={onBackToLead}>
          <CornerUpLeft size={16} aria-hidden />
        </ChatButton>}
        <ChatHint text={t("board.organize") + " · " + t(mayOrganize(run, staff.id) ? "board.laterHint" : "board.sleepNote")}
          disabled={!mayOrganize(run, staff.id)}>
          <label className="crew-icon-button crew-select"><Archive size={16} aria-hidden />
            <select aria-label={t("board.organize")} value="" disabled={!mayOrganize(run, staff.id)}
              onChange={(e) => onOrganize(e.target.value as Choice)}>
              <option value="" disabled>{t("board.organize")}</option>
              {ORGANIZE.map((c) => <option key={c} value={c}>{choiceLabel(c)}</option>)}
            </select>
          </label>
        </ChatHint>
        <ChatButton onClick={onEdit} label={t("crew.staffSettings")}><Settings2 size={16} aria-hidden /></ChatButton>
        {lead && onTerminal && <ChatButton data-member-terminal="" onClick={onTerminal}
          hint={t("crew.terminalHint")} label={t("crew.terminal")}><SquareTerminal size={16} aria-hidden /></ChatButton>}
      </HeaderItems>
      <ChatTimeline log={logRef} threadKey={JSON.stringify(["direct", office.id, office.workspace, staff.id])}>
        {lines.length === 0 && !live ? <p className="text-[13px] text-slate-500">{t("crew.threadEmpty")}</p> : null}
        {lines.map((l) => {
          const historyName = memberAt(l, name);
          if (l.role === "in" || l.role === "direct") {
            return (
              <div key={l.id} data-timeline-row={l.id} className={l.role === "direct" ? "flex flex-col items-end" : ""}>
                <div className="mb-0.5 text-[11.5px] font-medium text-slate-500">{l.role === "in" && <AgentIcon provider={l.sender?.provider ?? lead?.provider} />}{l.role === "direct" ? settings.userDisplayName?.trim() || t("crew.fromYou") : t("crew.fromLead", { lead: requestSender(l) ?? agentName(office, lead) })}
                  {historyName !== name && <> → <AgentIcon provider={l.agent?.provider} size={14} />{historyName}</>}</div>
                {l.role === "in" && (l.delegation?.role || l.delegation?.approvalRequired) &&
                  <div data-task-limits="" className="mb-1 text-xs font-medium text-slate-600">
                    {[l.delegation.role && t(`task.role.${l.delegation.role}`),
                      l.delegation.approvalRequired && t("task.requireApproval")].filter(Boolean).join(" · ")}
                  </div>}
                {l.role === "direct" ? <UserMessage>{l.text}</UserMessage> :
                  <div data-agent-body="" className="whitespace-pre-wrap">{l.text}</div>}
                <div className="unicrew-message-tools mt-0.5 text-[11.5px] text-slate-500">
                  <MessageCopyButton text={l.text} /><time>{clock.message(l.at)}</time>
                </div>
              </div>
            );
          }
          if (l.role === "tool") {
            return (
              <details key={l.id} data-timeline-row={l.id} className="rounded-lg bg-slate-50 px-3 py-1.5 text-[12px] text-slate-600">
                <summary className="cursor-pointer select-none font-bold">
                  <Hammer size={12} className="mr-1 inline" aria-hidden="true" />
                  {t("crew.toolsUsed", { n: l.text.split("\n").length })}
                </summary>
                <ul data-chat-searchable="" className="mt-1 list-disc space-y-0.5 pl-5">
                  {l.text.split("\n").map((x, i) => <li key={i}>{x}</li>)}
                </ul>
                <WorkNotes details={l.details} />
              </details>
            );
          }
          if (l.role === "system") {
            return <div key={l.id} data-timeline-row={l.id} data-chat-searchable="" className="whitespace-pre-wrap rounded-lg bg-amber-50 px-3 py-2 text-[12px] text-amber-900">{l.text}</div>;
          }
          return (
            <div key={l.id} data-timeline-row={l.id} className="min-w-0">
              <div className="mb-1.5 text-xs font-medium text-slate-500"><AgentIcon provider={l.agent?.provider ?? staff.provider} />{historyName}
                {l.stopped && <span data-stopped="" className="ml-1.5 font-normal">{t("work.stopped")}</span>}</div>
              <div data-agent-body="" className="office-md">
                {l.publication ? <ResultInChat publication={l.publication} text={l.text} format={settings}
                  place={{ staffId: staff.id, insert: insertFromScreen }} />
                  : <Markdown openFiles actions format={settings} components={replyLinks}>{l.text}</Markdown>}
              </div>
              <div className="unicrew-message-tools mt-0.5 text-[11.5px] text-slate-500">
                  <MessageCopyButton text={l.text} />
                  {settings.readAloud === true && l.text.trim() && <ReadReplyButton id={l.id} />}
                  <time>{clock.message(l.at)}</time>
                </div>
            </div>
          );
        })}
        {live ? (
          <div className="py-2 text-[12.5px] text-slate-600">
            <div className="text-xs font-medium text-slate-500">
              <AgentIcon provider={staff.provider} />{name} · {rt?.bubble ?? t("crew.working")}
              <WorkTime activity={lastActivity(run, staff)} since={workSince(lines.findLast((l) => l.role === "in" || l.role === "direct")?.at, lines.findLast((l) => l.role === "out" && !l.publication)?.at, rt?.turnAt)} />
            </div>
            {liveTools.length > 0 ? <div className="mt-1 text-[12px] text-slate-500">{t("crew.toolsSoFar", { n: liveTools.length })}</div> : null}
            <LiveAnswer conversation={office.id} member={staff.id} state={rt} settings={settings} />
          </div>
        ) : null}
      </ChatTimeline>
      <footer className="unicrew-chat-footer relative text-xs text-slate-500">
        {commands.menu}
        {references.menu}
        {task && taskAction && <button type="button" disabled={stopping} data-delegated-task={taskAction}
          className="mb-2 rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          onClick={() => onTask?.(taskAction, task.id)}>{t(taskAction === "task_stop" ? "task.stop" : "task.resume")}</button>}
        <div className="mb-1">{knownAgent(lead?.provider) && <AgentIcon provider={lead.provider} size={14} />}{ready ? t("crew.threadFooter", { lead: agentName(office, lead) }) : !knownAgent(staff.provider) || !knownAgent(lead?.provider) ? t("staff.choose") : t("crew.directBusy", { agent: agentName(office, lead) })}</div>
        <ComposerWorkspace office={office} run={run} keep={settings.keepWorkspaceVisible} open={onOpenWorkspace} />
        <ChatComposer input={box} place={control.place} ctrlEnter={ctrlEnter} references={references.hint} send={send}
          sendLabel={commands.active ? t("command.use") : undefined} showLabel={commands.active}
          prompt={{ office, staff, value: draft, choice: control.enabled && !control.blocked ? control.value : null }}
          voice={{ identity: JSON.stringify([office.id, office.workspace, staff.id, staff.provider]), name, setDraft }}
          sendBlocked={stopping || !ready || !draft.trim() || control.blocked}
          stop={onStop} stopKey={stopKey}
          actions={settings.androidPreview === true && <AndroidButton
            key={androidContext(office, staff) + String(settings.androidProposals === true)}
            office={office} staff={staff} run={run} draft={draft} setDraft={setDraft}
            suggestions={settings.androidProposals === true} focus={() => box.current?.focus()} />}
          files={<AttachmentButton office={office} windowCapture={settings.windowCapture === true}
            feedback={captureFeedback(settings)} staff={staff} run={run} text={draft} setText={setDraft}
            model={control.value ? modelLabel(control.value) : undefined}
            send={ready && !control.blocked && onAttach ? (message, files) => {
              if (!onAttach(message, files, control.pick)) return false;
              followLatest(logRef.current);
              setPicked(null);
              return true;
            } : undefined} />}
          model={<ProviderModelPicker office={office} staff={staff} settings={settings}
            control={control} once={{ picked, setPicked, onKeepModel }} change={onProvider} onPrepareAi={onPrepareAi}
            history={onProvider && !draft && !run.importedChat ? (next, lang) => historyDraft(office, run, staff, next, lang) : undefined}
            quote={onProvider && !draft ? providerQuote(office, run, staff) : undefined} />}>
          <textarea value={draft} rows={2} placeholder={t("crew.direct", { name })}
            aria-label={t("crew.direct", { name })} ref={box} {...references.props} {...commands.aria}
            onChange={(e) => { references.props.onChange(e); commands.sync(e.currentTarget); }}
            onBlur={() => { references.props.onBlur(); commands.blur(); }}
            onCompositionStart={() => { references.props.onCompositionStart(); commands.start(); }}
            onCompositionEnd={(e) => { references.props.onCompositionEnd(e); commands.end(e.currentTarget); }}
            onKeyDown={(e) => {
              if (commands.keyDown(e) || references.keyDown(e) || history.keyDown(e)) return;
              const action = composerEnter(e.nativeEvent, ctrlEnter, e.currentTarget.value);
              if (!action) return;
              e.preventDefault();
              if (action === "send") send();
            }} />
        </ChatComposer>
      </footer>
    </section>
  );
}

function ProjectOptions({ project, empty }: { project: Project; empty: string }) {
  const name = useProjectLabel(project.workspace);
  const label = name ? name + " · " + project.workspace : project.workspace || empty;
  return <optgroup label={label}>
    {project.conversations.map((o) => <option key={o.id} value={o.id}>{o.name}{o.worktree ? " · " + o.worktree.branch : ""}</option>)}
  </optgroup>;
}
