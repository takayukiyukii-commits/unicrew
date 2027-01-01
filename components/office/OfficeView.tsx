"use client";

/**
 * AIオフィスの画面全体。会社を選ぶ・作る → 部屋を出す → 指示を送る、までをまとめる。
 *
 * 状態の持ち方:
 * - 会社の名簿（offices）と、選んでいる会社の「いま」（run）をここで持ち、変わるたびに保存する
 * - AI とのやり取りは OfficeRunner に任せる（ここは画面だけ）
 */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { changeTopic } from "@/lib/office/topic-group";
import { confirmDelete, movePrompt } from "@/lib/office/close-confirm";
import { askUser } from "@/lib/ask-user";
import { isStandardChat } from "@/lib/appearance";
import { askStopJob, canStopDirect } from "@/lib/office/stop-job";
import { bindDesk, bindOwner } from "@/lib/office/owner-link";
import { deskSource } from "@/lib/office/desk/source";
import { MovedConversation } from "../DeviceWork";
import { mayTransfer, noRelatedJobs, receivedOffice, applyTransferredChanges, type MoveControl } from "@/lib/office/device-move";
import { lastDelegation } from "@/lib/office/delegated-task";
import { saveProjectLabel } from "@/lib/project-label";
import { parseProjectChanges, preferenceKey, projectPatch, projectRoot, projectTarget, readProjectRaw, subscribePreferences } from "@/lib/project-preferences";
import { PanelLeftOpen, X } from "lucide-react";
import { ChatButton } from "./ChatHint";
import { PendingRecording } from "@/components/BrowserRecording";
import { BrowserPane, type WebVisit } from "@/components/BrowserPane";
import { openFloatingPage, useBrowserSupport } from "@/lib/web-view";
import { FileLinks, visitLink, WebLinks } from "./WebLinks";
import { AppSessions, type ScreenSessions } from "./McpAppCard";
import { openOverlay } from "@/lib/office/composer-shortcut";
import { WindowHost, useConversationWindows } from "./ConversationWindows";
import { resolveConversationWindow } from "@/lib/office/conversation-window";
import { GitHubPanel } from "./GitHubPanel";
import { GitHubInbox } from "./GitHubInbox";
import { ThreadDetails } from "./ThreadDetails";
import { ChatHeader, HeaderSlot, type ChatNavigation } from "./ChatHeader";
import { WorktreeSetupDialog } from "../ProjectActions";
import { chatWidth } from "@/lib/office/chat-layout";
import { useChatLayout } from "./useChatLayout";
import { RightPaneDivider } from "@/components/RightPaneDivider";
import { historyDraft, providerQuote } from "@/lib/office/provider-quote";
import { draftKey, loadWindowDrafts, modelKey, saveWindowDrafts, withoutOffice } from "@/lib/office/composer-drafts";
import { DeviceDrafts, draftOffices } from "@/lib/office/device-drafts";
import { clearDeviceDrafts } from "@/lib/draft-storage";
import { agentName, knownAgent, numberAgents, rosterKey } from "@/lib/office/agents";
import { ShortTextDialog } from "@/components/ShortTextDialog";
import { localTitle, titlePrompt, validTitle } from "@/lib/office/thread-title";
import { checkSelection, commitSelection, reviewSelection } from "@/lib/office/list-delete";
import { writerKey, writerPatch, parseWriterChanges, effectiveWriters } from "@/lib/project-writer";
import { writerFor, sameWriter } from "@/lib/short-text";
import { CompanyPanel, OfficeSetup, StaffPanel, newStaff } from "@/components/office/OfficeDialogs";
import type { Attachment } from "@/lib/office/attachments";
import { fileAnswer, mayWaitForFiles } from "@/lib/office/waiting-files";
import type { TurnPick } from "@/lib/office/turn-model";
import { rewindActions } from "@/lib/office/rewind-actions";
import type { ReviewMemo } from "./ReviewPane";
import { ChatAnnouncements } from "./ChatAnnouncements";
import { BossDesk, draftChangedOutside, OfficeSide, useDeskEdits } from "@/components/office/OfficePanels";
import type { ChatAction } from "@/lib/shortcuts";
import { adjacentAI, findChatReference } from "@/lib/office/chat-reference";
import { BranchActions } from "./BranchActions";
import { copyReference } from "./copy-reference";
import { destination, emptyTrail, visit, type Direction } from "@/lib/office/navigation";
import { windowRow } from "@/lib/window-frame";
import { CrewList, StaffThread } from "@/components/office/CrewChat";
import { emptyRun, autoLevelOf, leadOf, separateReviews, reconcileRun, canDirect, canTakeInstruction } from "@/lib/office/engine";
import { restoreImportedChat, type ImportedChat } from "@/lib/office/imported-chat";
import { idleProject, removableProject, workflowHolds } from "@/lib/office/project-registration";
import { allProjectsClosed, changeRegistration, closedProjects } from "@/lib/office/store";
import type { Project } from "@/lib/office/projects";
import { prepareProjectChange, projectEnabled, type ProjectProposal } from "@/lib/office/project-tools";
import { mcpEnabled, mcpOfferKey, mcpSamePlace, saveMcpProposal, type McpProposal } from "@/lib/office/mcp-tools";
import { McpReview } from "./McpReview";
import { ProjectReview } from "./ProjectReview";
import type { ProjectActions } from "./ProjectsDialog";
import { listProjects, projectAt, readScope, revealProject, saveScope, scopedProject } from "@/lib/office/project-list";
import { refreshProjectJobs } from "@/lib/project-jobs";
import { copyProjectPreferences, forgetProject, nameProject, registerProject, relocateProject } from "@/lib/project-catalog";
import { stopShare } from "@/lib/office/question-share";
import { trackConversation, withRoutineTurn } from "@/lib/routine-delivery";
import { adoptPreviousRoutines } from "@/lib/routines";
import { conversationTerminal, currentStaffTerminal, sameStaffTerminal, type QuoteTerminal, type StaffTerminal } from "@/lib/staff-terminal";
import { asFileReference, type AddFileToChat } from "@/lib/project-names";
import { shareable } from "@/lib/office/workspace-scope";
import { manualChanged, markPrivateQuotes } from "@/lib/office/shareable";
import { rememberManuals } from "@/lib/terminal-history";
import { sameTarget, targetOf, type CreateRoutineWorkspace, type RoutineTarget } from "@/lib/routine-target";
import { LimitWaitBar } from "./LimitWaitBar";
import { claimLimitWait, waitStatus, type LimitWait } from "@/lib/office/limit-wait";
import { workflowTeam } from "@/lib/workflow-schedule";
import { reviewedTeam } from "@/lib/routine-review";
import { canStopWorkflow } from "@/lib/workflow";
import { registerBossReceiver } from "@/lib/office/boss-bus";
import { showToast } from "@/lib/toast";
import { preserveEdits } from "@/lib/office/unsaved";
import { removingWorktree } from "@/lib/worktree-window";
import { cleanupEnabled, sameConversations, saveAfterRelease } from "@/lib/worktree-cleanup";
import { baseName, worktreeBranch, type WorktreeOptions } from "@/lib/worktree";
import { moduleMode, moduleResult, prepareModules } from "@/lib/worktree-modules";
import { prepareRemoteStart, sameWorktreeSelection, startsFromOrigin } from "@/lib/worktree-origin";
import { parseWorktreeChanges, projectWorktree, resolveWorktreeSettings, worktreeKey } from "@/lib/project-worktree";
import { attachWorktree, handoffNeighbors, handoffPair, moveConversation, relocatedRun, withHandoffLock, type HandoffAction, type WorktreePair } from "@/lib/office/handoff";
import { afterBranchChange, branchNeighbors, changeFolder, type ApplyBranch } from "@/lib/office/branch";
import { applyBranch, applyHandoff, checkBranch, createWorktree, currentBranch, fetchWorktreeOrigin, planModules, planWorktreeOrigin, verifyHandoff } from "@/lib/tauri";
import { ConversationPair } from "./ConversationPair";
import { quoteIntoDraft } from "@/lib/office/side-history";
import { prepareReturn, returnTarget, sameReply, transferReplies } from "@/lib/office/thread-merge";
import { commandInput } from "@/lib/office/composer-command";
import { providerChangeText, switchProvider, type ProviderSelection } from "@/lib/office/provider-switch";
import { saveConversationModel } from "@/lib/office/conversation-model";
import { CompareWork } from "./CompareWork";
import { compareBase, comparisonMark, planCurrent, prepared, runComparison, unchangedStart, type ComparisonPlan } from "@/lib/office/launch-compare";
import { makeLaunchHost } from "@/lib/office/launch-host";
import type { Launch, LaunchHost } from "@/lib/office/launch-tools";
import { canCopyInstruction, canFork, forkConversation, sideConversation, shortConversation } from "@/lib/office/conversation-fork";
import { chatChoices, type ChatJump } from "@/lib/office/chat-choices";
import { canSeparate, folderProject, isolatedConversation, needsFileCheck } from "@/lib/office/projects";
import { getLocale, t as commonText } from "@/lib/i18n";
import { arrangement, currentJobTitle, forgetReadings, joinTopic, keepReceipt, markRead, revise, storedActivity } from "@/lib/office/conversation-list";
import { officeT, useOfficeT } from "@/lib/office/i18n";
import { currentStops, forceStop, hasPendingStop, watchStops } from "@/lib/office/session-stop";
import { LiveConversations } from "@/lib/office/live-conversations";
import { OfficeRunner, type RunnerHost } from "@/lib/office/runner";
import { useToolReview } from "./ToolReview";
import { usePreviewTabs } from "./PreviewTabs";
import { usePullWatches } from "./TopicLinks";
import { useAfterRequest } from "./AfterRequest";
import { RoutineWorker, type BackgroundStatus } from "@/lib/office/routine-worker";
import { allOlder, cutBefore, markOlderPrivate, MAX_LOG, putOlder } from "@/lib/office/older-rows";
import { PROJECTS_KEY, brokenStores, isRunKey, clearRecords, deleteRun, importOlderConversations, pruneLegacyRecords, maskSavedSecrets, tidyOlder, isCleanRun, isRunCurrent, needsRecoverySave, recoverClosedRuns, loadActiveOfficeId, loadOffices, loadRun, saveActiveOfficeId, saveFork, saveOffices, saveRun, savedConversation } from "@/lib/office/store";
import { officeTheme } from "@/lib/office/themes";
import type { AutomationControl } from "@/components/ConversationAutomation";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { openExternal } from "@/lib/preview-window";
import { fileDestination, openChosenFile } from "@/lib/document-open";
import { loadLastWorkspace, loadSettings, saveLastWorkspace } from "@/lib/storage";
import { availableCliEntries } from "@/lib/office/cli-profile";
import { cliProfiles, type CliEntry, fileTail, isTauri, listDirectory, pathExists, pickWorkspace, revealInFileManager } from "@/lib/tauri";
import type { AppSettings, Provider, Thread } from "@/lib/types";
import type { ModelChoice } from "@/lib/office/model-options";
import type { KeepModel } from "./ModelPicker";
import { markHintSeen, notifyOnce } from "@/lib/notices";
import { saveNativeSession } from "@/lib/office/native-import";
import type { AddSession } from "@/components/AcpSessions";
import { deleteStash } from "@/lib/office/stash";
import { nextTerminalActivity, publishTerminal, subscribeTerminal, type TerminalActivity } from "@/lib/office/terminal-link";
import { chooseRunDir, RUN_DIR_CANDIDATES, RUN_LOG_NAME, RUN_SITE_URL, RUN_TAIL_BYTES, RunWatcher } from "@/lib/office/run-link";
import { canEnter, isGoalKey } from "@/lib/office/run-resume";
import { enterRunFolder } from "@/lib/office/run-enter";
import { latestRunOpen, requestRunPane, runLogView, RunStartSeen } from "@/lib/office/run-view";
import { folderId, forgetEntered, getRunBase, hasPendingDone, loadEntered, noteRunLinked, pendingDoneBases, runBaseOf, setRunBase, settleDone, takeDroppedTasks, taskQueueUnsaved, trackDone } from "@/lib/office/run-done";
import { doneReady, readDoneResults, sendQueuedTasks, takeDoneNote, withdrawTasks } from "@/lib/office/run-done-io";
import { attachAskId, sendFromBox } from "@/lib/office/ask-ui";
import { ARCHIVE_JUMP, pendingArchive } from "@/lib/office/archive-jump";


interface Props {
  navigation?: ChatNavigation;
  /** いまこの画面が表に出ているか（隠れている間は部屋の描画を止める） */
  active: boolean;
  terminalBeside?: boolean;
  onHideSideTerminal?: () => void;
  onDockTerminal?: () => void;
  shortcutsBlocked?: boolean;
  /** 設定の AI の欄を開く。AI を渡すと、その AI の欄を広げる。 */
  onPrepareAi?: (provider?: Provider) => void;
  /** 無料で使える AI の準備を開く。 */
  onFreeAi?: () => void;
  firstProvider?: Provider;
  settings: AppSettings;
  routineWorkspace?: React.Ref<CreateRoutineWorkspace>;
  stopWorkflow?: React.Ref<(id: string, job: string) => boolean>;
  chatAction?: React.Ref<(action: ChatAction) => boolean>;
  createChat?: React.Ref<(folder?: string) => boolean>;
  /** 会話の一覧と、開く操作（Ctrl+K から使う） */
  chatJump?: React.Ref<ChatJump>;
  /** AI に残っていた会話を一覧に足す。いまの会話は切り替えない（設定を開いたまま使う） */
  addSession?: React.Ref<AddSession>;
  regenerateTitle?: React.Ref<() => boolean>;
  restartAgent?: React.Ref<(token: string) => boolean>;
  onReloadTarget?: (target: { token: string; label: string } | null) => void;
  onShortcutProjectChange?: (path: string | null) => void;
  onAutomationChange?: (target: AutomationControl | null) => void;
  onOpenAutomation?: () => void;
  onConversationChange?: (id: string | null) => void;
  /** 前の版で作った会話。RUNner から読むために渡す。 */
  past?: readonly Thread[];
  onTerminalTarget?: (target: RoutineTarget | null) => void;
  onTerminalMember?: (member: StaffTerminal | null | false) => void;
  quoteTerminal?: React.Ref<QuoteTerminal>;
  addFileToChat?: React.Ref<AddFileToChat>;
  openMemberTerminal?: () => void;
  /** 「この仕事に入る」で続きをターミナルに開いた：ターミナルの画面へ移る */
  onResumePane?: () => void;
  /** 選んでいる会社の作業フォルダが変わったら知らせる（ターミナルの作業フォルダに使う） */
  onWorkspaceChange?: (workspace: string | null) => void;
}

function isReleaseStorageError(error: unknown) {
  return error instanceof Error && (error.message === "CLEANUP_STORAGE" || error.name === "QuotaExceededError");
}

function reviewPlace(office: Office) {
  return JSON.stringify([office.id, office.workspace, office.folderVisit, office.worktree?.branch, office.localBranch?.current]);
}

function absPath(file: string, workspace: string | null): string {
  if (/^[a-zA-Z]:[\\/]|^[\\/]|^https?:/.test(file) || !workspace) return file;
  return `${workspace.replace(/[\\/]+$/, "")}/${file.replace(/^\.[\\/]/, "")}`;
}

export default function OfficeView({ firstProvider, navigation, quoteTerminal, addFileToChat, onTerminalMember, openMemberTerminal, onResumePane, onTerminalTarget, terminalBeside, onHideSideTerminal, onDockTerminal, chatAction, createChat, chatJump, addSession, regenerateTitle, restartAgent, onReloadTarget, onShortcutProjectChange, stopWorkflow, routineWorkspace, onAutomationChange, onOpenAutomation, onConversationChange, past, active, settings: sharedSettings, shortcutsBlocked, onPrepareAi, onFreeAi, onWorkspaceChange }: Props) {
  const { t, locale } = useOfficeT();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const [hydrated, setHydrated] = useState(false);
  const [proposal, setProposal] = useState<ProjectProposal | null>(null);
  const pendingProject = useRef<ProjectProposal | null>(null);
  const dismissProject = useCallback(() => {
    pendingProject.current = null;
    setProposal(null);
  }, []);
  const [mcpOffer, setMcpOffer] = useState<McpProposal | null>(null);
  const pendingMcp = useRef<McpProposal | null>(null);
  const dismissMcp = useCallback(() => {
    pendingMcp.current = null;
    setMcpOffer(null);
  }, []);
  // 描いた時点の案だけを下げる。その後に受け付けた新しい案は残す。
  const dropMcp = useCallback((which: McpProposal) => {
    if (pendingMcp.current === which) pendingMcp.current = null;
    setMcpOffer((cur) => cur === which ? null : cur);
  }, []);
  const dropProject = useCallback((which: ProjectProposal) => {
    if (pendingProject.current === which) pendingProject.current = null;
    setProposal((cur) => cur === which ? null : cur);
  }, []);
  const [offices, setOffices] = useState<Office[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const toolReview = useToolReview(active,activeId);
  const stops = useSyncExternalStore(watchStops, currentStops, currentStops);
  const stopping = stops.some((stop) => stop.officeId === activeId);
  const [trail, setTrail] = useState(emptyTrail);
  useEffect(() => {
    setTrail((previous) => activeId ? visit(previous, activeId) : emptyTrail);
  }, [activeId]);
  const [reviewMemos, setReviewMemos] = useState<Record<string, ReviewMemo & { officeId: string }>>({});
  const reviewMemosRef = useRef(reviewMemos);
  reviewMemosRef.current = reviewMemos;
  const [initialDrafts] = useState(() => loadWindowDrafts());
  const [directDrafts, setDirectDrafts] = useState(initialDrafts.texts);
  const [paired, setPaired] = useState<{ id: string; other: string } | null>(null);
  const [draftModels, setDraftModels] = useState(initialDrafts.choices);
  const [deviceDrafts] = useState(() => new DeviceDrafts());
  const draftIds = useMemo(() => draftOffices(offices,directDrafts), [offices,directDrafts]);
  const lastDraftIssue = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if(!hydrated || initialDrafts.problem) return;
    const {restored,problem}=deviceDrafts.sync(sharedSettings.rememberDrafts===true&&loadSettings().rememberDrafts===true,
      offices,directDrafts);
    if(Object.keys(restored).length) {
      setDirectDrafts(previous=>({...restored,...previous}));
    }
    if(problem && lastDraftIssue.current!==problem) {
      const label=problem==="private"?"draft.devicePrivate":problem==="changed"?"draft.deviceChanged":"draft.deviceFailed";
      showToast(officeT(label, localeRef.current), "error");
    }
    if(problem||!Object.values(directDrafts).some(Boolean))lastDraftIssue.current=problem;
  },[hydrated,initialDrafts.problem,sharedSettings.rememberDrafts,deviceDrafts,offices,directDrafts]);
  const draftWarning = useRef(false);
  useLayoutEffect(() => {
    const untouched = directDrafts === initialDrafts.texts && draftModels === initialDrafts.choices;
    const ok = !initialDrafts.problem && (untouched || saveWindowDrafts({ texts: directDrafts, choices: draftModels }));
    if (!ok && !draftWarning.current) showToast(officeT("draft.windowFailed", localeRef.current), "error");
    draftWarning.current = !ok;
  }, [directDrafts, draftModels, initialDrafts]);
  const [run, setRun] = useState<OfficeRun | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const deskEdits = useDeskEdits(run?.officeId, run?.approval);
  const preparing = useRef(false);
  const [setupTarget, setSetupTarget] = useState<RoutineTarget | null>(null);
  const handing = useRef(false);
  const [queuedMove, setQueuedMove] = useState<{ id: string; pair: WorktreePair; from: string } | null>(null);
  const [transferring, setTransferring] = useState(false);
  const [unmoved, setUnmoved] = useState<string>();
  const [unsaved, setUnsaved] = useState<Office | null>(null);
  const [creating, setCreating] = useState(false);
  const [titleEdit, setTitleEdit] = useState<{ source: Office; base: OfficeRun; settings: AppSettings; prompt: string } | null>(null);
  const [panel, setPanel] = useState<"none" | "company" | "setup">("none");
  // 新しい会話の画面。端末の `unicrew <フォルダ>` から開いたときは、そのフォルダを選んだ状態で出す（追補635）。
  const [setup, setSetup] = useState<{ folder?: string; topic?: string; topicSource?: string; n: number }>({ n: 0 });
  const openSetup = useCallback((folder?: string, topic?: string, fresh?: boolean, topicSource?:string) => {
    if (!folder && !fresh) {
      // 絞り込んでいるプロジェクトか、いま開いている会話のプロジェクトから始める。
      const list = listProjects(officesRef.current, closedProjects());
      folder = (scopedProject(list) ?? projectAt(list, projectRoot(officeRef.current)))?.root;
    }
    setSetup((cur) => ({ folder, topic, topicSource, n: cur.n + 1 }));
    setPanel("setup");
  }, []);
  /** 社員の設定の窓を開いているか（会話を選ぶだけでは開かない） */
  /** 設定を開いている社員（取りまとめ役も開ける。会話で選んでいる人とは別に持つ） */
  const [editId, setEditId] = useState<string | null>(null);
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  const supported = useBrowserSupport();
  const [web, setWeb] = useState<{ officeId: string; visit: WebVisit; visible?: boolean }>();
  const here = web && web.officeId === activeId ? web : undefined;
  const office = useMemo(() => offices.find((o) => o.id === activeId) ?? null, [offices, activeId]);
  const preferenceId = preferenceKey(projectRoot(office));
  const local = useSyncExternalStore(subscribePreferences, () => readProjectRaw(preferenceId), () => null);
  const shortKey = writerKey(projectRoot(office));
  const shortRaw = useSyncExternalStore(subscribePreferences, () => readProjectRaw(shortKey), () => null);
  const gitKey = worktreeKey(projectRoot(office));
  const gitRaw = useSyncExternalStore(subscribePreferences, () => readProjectRaw(gitKey), () => null);
  const settings = useMemo(() => {
    const git = resolveWorktreeSettings(sharedSettings, parseWorktreeChanges(gitRaw));
    return { ...sharedSettings, ...projectPatch(parseProjectChanges(local)), ...writerPatch(parseWriterChanges(shortRaw)),
      ...(git ?? { autoUpdateDefault: false, worktreeCleanup: undefined }) };
  }, [sharedSettings, local, shortRaw, gitRaw]);
  const [showThreads, setShowThreads] = useState(false);
  const { root, measured, layout, leftOpener, leftOpen, toggleLeft, closeLeft, setSideOpen, prepareSide, keepSideVisible, sideRoom } =
    useChatLayout(activeId, hydrated, active, !!terminalBeside, navigation?.sidebar, onHideSideTerminal, here?.visible, sharedSettings.chatWidth, showThreads);
  const sideOpen = layout.overlay;
  // 設定の「対応済みの会話」から来たら、しまってある会話の一覧を出す
  // 会話の画面が出ている間だけ動き、一覧が見出しへ移れる（finishArchive）まで出し続ける。
  // 戻った直後は前の幅が残っていて、測り直しで重ねた一覧が閉じられることがあるため。重ねた右欄（資料・内蔵ブラウザー）は先に閉じる
  const webShown = !!here?.visible;
  useEffect(() => {
    const show = () => {
      if (!active || !pendingArchive("shell")) return;
      if (layout.overlay) {
        if (webShown) setWeb((current) => current && { ...current, visible: false });
        else setSideOpen(false);
        return;
      }
      if (!layout.left) toggleLeft();
    };
    show();
    window.addEventListener(ARCHIVE_JUMP, show);
    return () => window.removeEventListener(ARCHIVE_JUMP, show);
  }, [active, layout.left, layout.overlay, webShown, toggleLeft, setSideOpen]);
  const showingWeb = !!here?.visible && layout.right;
  useEffect(() => {
    if (web && web.officeId !== activeId) setWeb(undefined);
  }, [activeId, web]);
  const browse = (visit: WebVisit) => {
    if (!activeId) return;
    setWeb({ officeId: activeId, visit, visible: true });
    prepareSide();
  };
  const finishWeb = () => {
    setWeb(undefined);
    requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>("[data-toggle-web]")?.focus());
  };
  const toggleWeb = () => {
    if (here) {
      if (showingWeb) setWeb({ ...here, visible: false });
      else browse(here.visit);
      return;
    }
    if (sharedSettings.browserFloating === true) {
      void openFloatingPage().catch(() => showToast(commonText("web.failed"), "error"));
    } else browse({});
  };
  /** 資料の欄を出す。内蔵ブラウザーを隠したままだと、その「隠す」が勝って出ないので、先に戻す。 */
  const showSide = () => {
    if (here?.visible !== undefined) setWeb({ ...here, visible: undefined });
    setSideOpen(true);
  };
  const sideRef = useRef<HTMLElement | null>(null);
  const sideToggleRef = useRef<HTMLButtonElement | null>(null);
  const [branchSource, setBranchSource] = useState<Office | null>(null);
  const changesTab = useRef<HTMLButtonElement | null>(null);
  const githubEntry = useRef<((section: import("@/lib/office/github").GitHubSection) => void) | null>(null);
  const inboxEntry = useRef<((section: import("@/lib/office/github").GitHubSection) => void) | null>(null);
  const sideOpener = useRef<HTMLButtonElement | null>(null);
  /** 右欄を閉じて、開いたボタンへ操作の位置を戻す */
  const closeSide = useCallback(() => {
    if (showingWeb) setWeb((current) => current && { ...current, visible: false });
    else setSideOpen(false);
    const origin = showingWeb ? root.current?.querySelector<HTMLButtonElement>("[data-toggle-web]") : sideOpener.current;
    sideOpener.current = null;
    requestAnimationFrame(() => (origin?.getClientRects().length ? origin : sideToggleRef.current)?.focus({ preventScroll: true }));
  }, [setSideOpen, showingWeb, root]);
  /** 保存に失敗している物（画面で知らせて、自動でやり直す） */
  const [saveFailed, setSaveFailed] = useState({ run: false, offices: false });
  const [unverifiedRun, setUnverifiedRun] = useState<OfficeRun | null>(null);
  /** この窓だけで開いていて、空きが足りないために開き直せない会話。 */
  const [fullRun, setFullRun] = useState<OfficeRun | null>(null);
  const [saveTick, setSaveTick] = useState(0);
  const lastSaved = useRef<Office[]>([]);
  const alreadySaved = useRef<Office[] | null>(null);
  const savingListFailed = useRef(false);
  const receiveList = useRef<((value: string) => void) | null>(null);
  const [conflicts, setConflicts] = useState<Office[]>([]);
  const [brokenKeys, setBrokenKeys] = useState<string[]>([]);

  const draftModelsRef = useRef(draftModels);
  draftModelsRef.current = draftModels;
  const draftsRef = useRef(directDrafts);
  draftsRef.current = directDrafts;
  const officeRef = useRef(office);
  officeRef.current = office;
  const officesRef = useRef(offices);
  officesRef.current = offices;
  // 消した会話の記録を、一覧の読み直しを省くための控えに残さない
  useEffect(() => forgetReadings(offices), [offices]);
  const runRef = useRef(run);
  runRef.current = run;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const afterRequest = useAfterRequest(office, run, settings, active && !queuedMove);
  const previewTabs = usePreviewTabs(office?.id,active,settings,run);
  usePullWatches(settings,hydrated,locale,showToast);
  // RUNner への記録をオフにしたら、その場で取り消す（見張りの次の回や、置き場が見えるまで待たない）。
  // 起動した直後の sharedSettings はまだ読み込む前の値なので、オフかどうかは withdrawTasks が保存されている設定で決める
  useEffect(() => {
    void withdrawTasks(getRunBase());
  }, [sharedSettings.recordDoneWork]);
  const runnerRef = useRef<OfficeRunner | null>(null);
  const hostRef = useRef<RunnerHost | null>(null);
  const workerRef = useRef<RoutineWorker | null>(null);
  const liveRef = useRef<LiveConversations | null>(null);
  const launchRef = useRef<LaunchHost | undefined>(undefined);
  const [liveCount, setLiveCount] = useState(0);
  const [background, setBackground] = useState<BackgroundStatus | null>(null);

  // 読み込み
  useEffect(() => {
    // 静的な初期画面は英語。再開の記録は最初から保存済みの言語で作る。
    localeRef.current = getLocale();
    // 前の版に戻して変えた分は、一覧を読む前に取り込む
    importOlderConversations((name) => officeT("project.earlierName", localeRef.current, { name }));
    // 「AIオフィスの記録」の画面は外した。いまの会話へ全部写った前の版の記録だけを消す（確かめられない分は残す）
    pruneLegacyRecords();
    // 0.10.2 までが保存に残した道具の引数の鍵を伏せる（会話の発言は変えない）
    maskSavedSecrets();
    void tidyOlder().catch(() => console.warn("消した会話の古いやり取りを片付けられませんでした"));
    void withRoutineTurn(adoptPreviousRoutines).catch((error) => console.warn("前の版の予定を確認できませんでした", error));
    const list = loadOffices();
    lastSaved.current = list;
    const id = loadActiveOfficeId();
    const cur = list.find((o) => o.id === id) ?? list[0] ?? null;
    setOffices(list);
    setActiveId(cur?.id ?? null);
    setRun(cur ? loadRun(cur, localeRef.current) : null);
    if (list.length === 0) openSetup();
    setBrokenKeys(brokenStores());
    // 前からオフィスを使っていた人にだけ、1回だけ「チャットに変わった」と知らせる（計画 4.12・4.13 の 9）。
    // 初めての人は知らせずに見たことにする（変わる前を知らないので）
    try {
      const hint = "office-to-chat";
      if (list.some((o) => o.legacy)) notifyOnce(hint, { title: officeT("crew.movedTitle", localeRef.current), body: officeT("crew.movedBody", localeRef.current) }, window.localStorage);
      else markHintSeen(hint, window.localStorage);
    } catch {
      /* 保存が読めなければ知らせない */
    }
    setHydrated(true);
    const recovery = new AbortController();
    void recoverClosedRuns(list, cur?.id, localeRef.current, recovery.signal)
      .catch(() => console.warn("中断した会話の一覧を読み出せませんでした"));
    return () => recovery.abort();
  }, [openSetup]);

  // 別の作業場所も元のプロジェクトと同じキー操作を使う。
  useLayoutEffect(() => onShortcutProjectChange?.(office?.worktree?.source ?? office?.workspace ?? null),
    [onShortcutProjectChange, office?.worktree?.source, office?.workspace]);
  useEffect(() => onConversationChange?.(activeId), [activeId, onConversationChange]);
  useLayoutEffect(() => {
    onTerminalTarget?.(office ? targetOf(office) : null);
  }, [office, onTerminalTarget]);
  useEffect(() => {
    if (settings.conversationTools !== true || settings.questionTools !== true) stopShare();
  }, [settings.conversationTools, settings.questionTools]);
  useEffect(() => {
    // 案が無いときは何もしない（受け付けた直後でまだ描いていない案を、前の描画の状態で消さない）。
    if (proposal && (!projectEnabled(settings) || proposal.source.id !== activeId)) dropProject(proposal);
  }, [activeId, settings, proposal, dropProject]);
  useEffect(() => {
    // 会話を替えたときも、同じ会話の作業場所を替えたときも、案を下げる（前後の表示が古い場所のものになるため）。
    const active = offices.find((o) => o.id === activeId);
    if (mcpOffer && (!mcpEnabled(settings) || mcpOffer.source.id !== activeId || (active && !mcpSamePlace(mcpOffer, active)))) dropMcp(mcpOffer);
  }, [activeId, offices, settings, mcpOffer, dropMcp]);
  useEffect(() => trackConversation(activeId), [activeId]);

  // 会話を移っても接続を作り直さず、現在の画面の確認先を使う。
  const handlers={review:toolReview.review,preview:previewTabs.get,offer:afterRequest.offer,cancel:afterRequest.cancel};
  const currentHandlers=useRef(handlers);
  useLayoutEffect(()=>{ currentHandlers.current=handlers; });
  // AI とつなぐ係
  useEffect(() => {
    const host: RunnerHost = {
      reviewTool: request=>currentHandlers.current.review(request),
      preview: ()=>currentHandlers.current.preview(),
      launch: () => launchRef.current,
      observe: (target) => liveRef.current?.observe(target),
      send: (target, expected, text, files, question) => !!liveRef.current && !handing.current && !preparing.current &&
        !removingWorktree() && workerRef.current?.id !== target.id && sameConversations(loadOffices(), officesRef.current) &&
        liveRef.current.start(target, expected, text, files, host, () => new OfficeRunner(host),undefined,question),
      afterRequest: (owner,next)=>currentHandlers.current.offer(owner,next),
      offerMcp: (offer) => {
        if (pendingMcp.current || officeRef.current !== offer.source) return false;
        pendingMcp.current = offer;
        setMcpOffer(offer);
        return true;
      },
      offerProject: (offer) => {
        if (pendingProject.current || officeRef.current !== offer.source) return false;
        pendingProject.current = offer;
        setProposal(offer);
        return true;
      },
      getOffice: () => officeRef.current,
      onInterrupted: () => { setQueuedMove(null); currentHandlers.current.cancel(); },
      canAnswerNotification: () => {
        const current = runRef.current;
        return !!current && !needsRecoverySave(current) && isRunCurrent(current.officeId);
      },
      getRun: () => runRef.current,
      setRun: (next) => {
        // 返信中の文字ごとには書かず、定期依頼の状態が変わった時点で履歴を残す。
        if (next.routineResults !== runRef.current?.routineResults && next.routineResults?.length &&
            !saveRun(next)) {
          setSaveFailed((cur) => ({ ...cur, run: true }));
        }
        runRef.current = next;
        setRun(next);
      },
      getSettings: () => settingsRef.current,
      getLocale: () => localeRef.current,
    };
    hostRef.current = host;
    liveRef.current = new LiveConversations(setLiveCount, () => showToast(officeT("background.conflict", localeRef.current), "error"));
    workerRef.current = new RoutineWorker(setBackground, () => showToast(officeT("background.conflict", localeRef.current), "error"));
    runnerRef.current = new OfficeRunner(host);
    void runnerRef.current.attach();
    return () => {
      liveRef.current?.close();
      liveRef.current = null;
      workerRef.current?.close();
      workerRef.current = null;
      hostRef.current = null;
      runnerRef.current?.dispose();
      runnerRef.current = null;
    };
  }, []);

  const readConversation = useCallback((office: Office) => {
    const host = hostRef.current;
    const held = host && liveRef.current?.take(office, host);
    if (held) {
      runnerRef.current?.dispose();
      runnerRef.current = held.runner;
      return held.run;
    }
    const worker = workerRef.current;
    if (worker?.id === office.id && hostRef.current) {
      const active = worker.take(office, hostRef.current);
      if (active) {
        runnerRef.current?.dispose();
        runnerRef.current = active.runner;
        return active.run;
      }
      worker.close();
    }
    if (!runnerRef.current && host) {
      runnerRef.current = new OfficeRunner(host);
      void runnerRef.current.attach();
    }
    return loadRun(office, localeRef.current);
  }, []);

  // 保存（「いま」は細かく変わるので、少しまとめて書く）
  useEffect(() => {
    if (!hydrated || !run) return;
    const id = setTimeout(() => {
      const persist = (recovery: boolean) => {
        if (runRef.current !== run) return;
        const ok = saveRun(run, recovery);
        // 復旧では saveRun が React の外にある needsRecoverySave の判定を変えるため、確認画面を必ず更新する。
        setSaveFailed((cur) => !recovery && cur.run === !ok ? cur : { ...cur, run: !ok });
        setFullRun(ok || !recovery ? null : run);
      };
      if (!needsRecoverySave(run)) return persist(false);
      // 開き直した窓と、まだ処理中の窓を区別する。照合できないときは元の記録を優先。
      void withRoutineTurn((ids) => {
        if (!ids) setUnverifiedRun(run);
        else if (ids.filter((id) => id === run.officeId).length === 1 && isRunCurrent(run.officeId)) persist(true);
      }).catch((error) => {
        console.warn("会話を開いている窓を確認できませんでした", error);
        if (runRef.current === run) setUnverifiedRun(run);
      });
    }, 400);
    return () => clearTimeout(id);
  }, [run, hydrated, saveTick]);
  useEffect(() => {
    if (hydrated) {
      // 再試行と別窓の通知が前後しても、古い一覧をそのまま書き戻さない。
      // 通知より先に保存が走っても、別窓が戻したプロジェクト等を消さないよう毎回照合し、この窓の変更は残して取り込む。
      if (!sameConversations(lastSaved.current, loadOffices())) {
        savingListFailed.current = true;
        try {
          const raw = localStorage.getItem(PROJECTS_KEY);
          if (raw !== null) receiveList.current?.(raw);
        } catch (error) {
          console.warn("保存前に別の窓の会話を確認できませんでした", error);
        }
        // 取り込めたら、その一覧で保存し直す。取り込めない記録（壊れた・重複）は下で保存を試み、失敗を表示する。
        if (sameConversations(lastSaved.current, loadOffices())) return;
      }
      // 別窓や枝分かれから取り込んだ一覧は書き戻さない。直後の別窓の追加を守る。
      const ok = offices === alreadySaved.current || saveOffices(offices);
      savingListFailed.current = !ok;
      if (ok) {
        lastSaved.current = offices;
        liveRef.current?.check(offices);
        workerRef.current?.check(offices);
        void runnerRef.current?.recheckFolders(offices, () => showToast(officeT("background.conflict", localeRef.current), "error"));
      }
      setSaveFailed((cur) => cur.offices === !ok ? cur : { ...cur, offices: !ok });
    }
  }, [offices, hydrated, saveTick]);
  // 保存できていない間は、ときどき自動でやり直す（空きができたら、何もしなくても保存される）
  useEffect(() => {
    if (!saveFailed.run && !saveFailed.offices) return;
    const id = window.setInterval(() => setSaveTick((n) => n + 1), 15000);
    return () => window.clearInterval(id);
  }, [saveFailed.run, saveFailed.offices]);
  useEffect(() => {
    if (hydrated) saveActiveOfficeId(activeId);
  }, [activeId, hydrated]);
  useEffect(() => {
    onWorkspaceChange?.(office?.workspace ?? null);
  }, [office?.workspace, onWorkspaceChange]);

  useEffect(() => {
    const receive = (raw: string | null) => {
      const saved = loadOffices();
      let list = saved;
      liveRef.current?.check(list);
      workerRef.current?.check(list);
      void runnerRef.current?.recheckFolders(list, () => showToast(officeT("background.conflict", localeRef.current), "error"));
      if (raw === null || new Set(saved.map((o) => o.id)).size !== saved.length) return;
      if (!saved.length) {
        // 読み込み失敗と、別の窓で最後の会話が消された場合を区別する。
        if (!allProjectsClosed(raw)) return;
      }
      if (savingListFailed.current) {
        const retained = preserveEdits(lastSaved.current, officesRef.current, saved);
        list = retained.list;
        if (retained.conflicts.length) setConflicts((prior) => [...prior, ...retained.conflicts]);
      }
      lastSaved.current = saved;
      if (list === saved) alreadySaved.current = list;
      officesRef.current = list;
      if (list.length === 0) {
        if (officeRef.current) runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
        officeRef.current = null;
        runRef.current = null;
        setRun(null);
        setOffices([]);
        setActiveId(null);
        setSelected(null);
        openSetup();
        return;
      }
      const cur = officeRef.current;
      const same = cur ? list.find((o) => o.id === cur.id) : undefined;
      const instructionsChanged = cur && same && manualChanged(cur,same);
      if (cur && same && (rosterKey(cur) !== rosterKey(same) || instructionsChanged) && runRef.current && !canSeparate(runRef.current)) {
        // 別窓で宛先が変わった場合、作業中の報告や承認を新しい相手には引き継がない。
        runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
        const detached = separateReviews(runRef.current, localeRef.current);
        runRef.current = detached;
        setRun(detached);
        showToast(officeT("staff.changed", localeRef.current), "error");
      }
      setOffices(list);
      if (same) {
        if (runRef.current && needsRecoverySave(runRef.current)) return;
        if (JSON.stringify(same) === JSON.stringify(cur)) return;
        if (cur) rememberManuals(cur, same);
        if (instructionsChanged && cur && runRef.current) runRef.current = markPrivateQuotes(cur,runRef.current);
        // 開いている会社が書き換わった（社員が消えた等）：待ち合わせをそろえ直す
        // （「最後まで自動で進める」が別の窓で切り替えられたときも、ここでは表示をそろえるだけ。
        //   待っている確認・質問をこの窓からも進めると、切り替えた窓と二重に返事を送ってしまう）
        const moved = cur && (cur.workspace !== same.workspace || cur.worktree?.branch !== same.worktree?.branch
          || cur.worktree?.root !== same.worktree?.root || cur.folderVisit !== same.folderVisit || cur.localBranch?.current !== same.localBranch?.current);
        if (moved) {
          // 別窓からの移動時にも、元の作業場所の送信・許可・報告待ちを次の場所に流さない。
          runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
          const state = runRef.current;
          if (state) {
            const reset = reconcileRun({ ...state, approval: null, log: state.log.map((m) =>
              m.kind === "question" && !m.answered ? { ...m, answered: true } : m) }, same,
              { afterRestart: true, locale: localeRef.current });
            runRef.current = relocatedRun(reset);
            setRun(runRef.current);
          }
          showToast(officeT("project.moved", localeRef.current));
        }
        officeRef.current = same;
        if (!moved) runnerRef.current?.dispatch({ t: "sync", at: Date.now() });
        return;
      }
      // 開いている会社が、別の窓で消された：動いている AI を止めて、残っている会社へ移る
      if (cur) runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
      const next = list[0];
      officeRef.current = next;
      const r = readConversation(next);
      runRef.current = r;
      setRun(r);
      setActiveId(next.id);
      setSelected(null);
      if (!r || !needsRecoverySave(r)) markRead(next);
    };
    receiveList.current = receive;
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === PROJECTS_KEY || ev.key === null) receive(ev.newValue);
      else if (isRunKey(ev.key)) liveRef.current?.check(loadOffices());
    };
    window.addEventListener("storage", onStorage);
    return () => {
      receiveList.current = null;
      window.removeEventListener("storage", onStorage);
    };
  }, [readConversation, openSetup]);

  const updateOffice = useCallback((incoming: Office, editing?: Office) => {
    const next = numberAgents(incoming);
    const before = officeRef.current;
    if (editing && (before !== editing || !isRunCurrent(editing.id) || !sameConversations(loadOffices(), officesRef.current))) return false;
    if (before && before.id === next.id && (rosterKey(before) !== rosterKey(next) || manualChanged(before,next))) {
      // 割り当ての変更より先に旧名簿での発言者を確定する。古い窓や容量不足では変更しない。
      const prior = runRef.current;
      const saved = loadOffices().filter((item) => item.id === before.id);
      if (!prior || prior.officeId !== before.id || !canSeparate(prior) || !isRunCurrent(before.id) ||
          saved.length !== 1 || JSON.stringify(saved[0]) !== JSON.stringify(before) || !saveRun(markPrivateQuotes(before,{...prior}))) {
        if (!editing) showToast(officeT("staff.keep", localeRef.current), "error");
        return false;
      }
      void markOlderPrivate(before).catch(() => console.warn("移した古いやり取りに、共有しない印を付けられませんでした"));
    }
    if (editing) {
      // モデルや仕事の設定は保存に成功してから反映する。失敗しても編集中の原稿を消さない。
      const revised = officesRef.current.map((o) => (o === editing ? next : o));
      if (!revised.includes(next) || !saveOffices(revised)) return false;
      officesRef.current = lastSaved.current = alreadySaved.current = revised;
      setOffices(revised);
    } else {
      setOffices((list) => list.map((o) => (o.id === next.id ? next : o)));
    }
    if (before) rememberManuals(before, next);
    officeRef.current = next;
    const r = runRef.current;
    if (r && r.officeId === next.id) {
      const rec = reconcileRun(r, next, { locale: localeRef.current, previous: before ?? undefined });
      runRef.current = rec;
      setRun(rec);
    }
    return true;
  }, []);

  // 設定を開いた後に同名の別の会話へ移っても、確認した対象以外の権限は変えない。
  useLayoutEffect(() => {
    if (!onAutomationChange) return;
    if (!office) { onAutomationChange(null); return; }
    onAutomationChange({
      id: office.id, name: office.name, workspace: office.workspace ?? "", level: autoLevelOf(office), project: projectTarget(office), staff: office.staff,
      change(level) {
        const current = runRef.current;
        if (officeRef.current !== office || !current || current.officeId !== office.id ||
            handing.current || !runnerRef.current || needsRecoverySave(current) || !isRunCurrent(office.id) ||
            !sameConversations(loadOffices(), officesRef.current)) return false;
        if (level === autoLevelOf(office)) return true;
        const next = { ...office, autoLevel: level, autoMode: level === "full", updatedAt: Date.now() };
        const revised = officesRef.current.map((o) => o === office ? next : o);
        // 保存に失敗したまま、待機中の許可や質問を通してはならない。
        if (!revised.includes(next) || !saveOffices(revised)) return false;
        officeRef.current = next;
        officesRef.current = lastSaved.current = alreadySaved.current = revised;
        setOffices(revised);
        runnerRef.current.dispatch({ t: "auto", at: next.updatedAt });
        return true;
      },
    });
  }, [office, onAutomationChange]);

  /** 会話の設定を変える。自動化の変更は、上の保存と確認を通す。 */
  const changeOfficeRef = useRef<(next: Office, unlink?: boolean) => void>(() => {});
  const changeOffice = useCallback((next: Office, unlink = false) => {
    const before = officeRef.current;
    if (!before || before.id !== next.id || handing.current || autoLevelOf(next) !== autoLevelOf(before)) return;
    if (before.workspace !== next.workspace) {
      if (reviewMemosRef.current[reviewPlace(before)]) {
        showToast(officeT("review.move", localeRef.current), "error");
        return;
      }
      if (removingWorktree() || before.worktree || preparing.current || !runRef.current || !canSeparate(runRef.current) ||
          unsaved || saveFailed.offices || saveFailed.run || needsRecoverySave(runRef.current)) {
        showToast(officeT("split.noMove", localeRef.current), "error");
        return;
      }
      if (before.parkedWorktree && !unlink) {
        // 答えを待った後に、上の条件をもう一度確かめてから変える。
        void askUser(officeT("transfer.unlink", localeRef.current, { folder: before.parkedWorktree.workspace })).then((yes) => {
          if (!yes) return;
          if (officeRef.current === before) changeOfficeRef.current(next, true);
          else showToast(officeT("split.noMove", localeRef.current), "error");
        });
        return;
      }
      // 保存先と画面の作業場所がずれると、使用中のフォルダを片付け対象にしてしまう。
      try {
        const list = loadOffices();
        const match = list.filter((o) => o.id === before.id);
        if (!sameConversations(list, officesRef.current) || match.length !== 1 ||
            JSON.stringify(match[0]) !== JSON.stringify(before)) throw new Error("CLEANUP_CHANGED");
        next = changeFolder(before, next.workspace, Date.now());
        const revised = list.map((o) => o.id === before.id ? next : o);
        saveAfterRelease(before, false, projectWorktree(projectRoot(before), loadSettings())?.worktreeCleanup, revised);
        setOffices(revised);
      } catch (error) {
        console.warn("作業場所を保存できませんでした", error);
        showToast(officeT(isReleaseStorageError(error) ? "project.notSaved" : "company.keepFailed", localeRef.current), "error");
        return;
      }
      if (next.workspace) saveLastWorkspace(next.workspace);
      runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
      runRef.current = relocatedRun(runRef.current, true);
    }
    updateOffice(next);
  }, [updateOffice, unsaved, saveFailed.offices, saveFailed.run]);
  changeOfficeRef.current = changeOffice;

  const switchOffice = useCallback((id: string, reload = false) => {
    if (handing.current) return;
    const next = officesRef.current.find((o) => o.id === id);
    if (!next) return;
    const current = officeRef.current;
    const state = runRef.current;
    // 復旧待ちの表示は未保存の編集ではない。停止処理を挟まず別窓の最新記録を読む。
    if (current && state && !(reload && current.id === id && needsRecoverySave(state))) {
      if (current.id === id && !reload) return true;
      if (current.id !== id && (!isRunCurrent(current.id) || state.officeId !== current.id ||
          !sameConversations(loadOffices(), officesRef.current))) {
        showToast(officeT("navigate.stale", localeRef.current), "error");
        return;
      }
      // 作成・移動では実行中の AI に停止指示を送らない。元の受信先を固定してから表示を替える。
      const retain = current.id !== id && !state.deviceMove && (!canSeparate(state) || !!state.reports.length);
      if (!retain && (reload || !isCleanRun(state) || Object.values(state.staff).some((s) => s.started))) {
        runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
      }
      if (!runRef.current || !saveRun(runRef.current)) {
        setSaveFailed((cur) => ({ ...cur, run: true }));
        return;
      }
      if (retain) {
        if (!runnerRef.current || !hostRef.current ||
            !liveRef.current?.leave(current, state, runnerRef.current, hostRef.current)) {
          showToast(officeT("navigate.stale", localeRef.current), "error");
          return;
        }
        runnerRef.current = null;
      }
    }
    setQueuedMove(null);
    officeRef.current = next;
    const r = readConversation(next);
    runRef.current = r;
    setRun(r);
    setActiveId(id);
    setSelected(null);
    // 一覧から開き直すときは現在の設定に従う。左右の切替操作だけは元の相手を明示する。
    setPaired(null);
    setPanel("none");
    // 裏で終わった会話は、一覧以外（戻る・進むなど）から開いても既読にする。
    if (!r || !needsRecoverySave(r)) markRead(next);
    return true;
  }, [readConversation]);

  const visitOffice = useCallback((id: string) => {
    if (queuedMove || preparing.current || !switchOffice(id)) return false;
    if (leftOpen) closeLeft();
    return true;
  }, [switchOffice, leftOpen, closeLeft, queuedMove]);

  const readyToNavigate = active && !shortcutsBlocked && !titleEdit && panel !== "setup" && !editId && !unsaved &&
    !creating && !transferring && !queuedMove && !saveFailed.run && !saveFailed.offices && !!run && !needsRecoverySave(run);
  const settled = readyToNavigate && !sideOpen;
  const canEditTitle = settled && canSeparate(run) && trail.ids[trail.index] === activeId;
  const canBrowse = !stopping && settled && trail.ids[trail.index] === activeId && panel === "none";
  // 名簿・Git・権限の変更は、表示の切り替えとは別に作業終了を待つ。
  const navigationEnabled = canBrowse && canEditTitle;
  const origin = office?.sideOrigin && navigationEnabled && returnTarget(office, offices);
  const returnReply = async (messageId: string) => {
    const unavailable = () => showToast(t("pair.cannotReturn"), "error");
    if (!office || !run || !origin || !navigationEnabled) return unavailable();
    const selected = transferReplies(office,run,true).find(m => m.id === messageId);
    const eligible = () => !!selected && officeRef.current === office && !handing.current &&
      !!runRef.current && canSeparate(runRef.current) && !needsRecoverySave(runRef.current) &&
      isRunCurrent(office.id) && sameReply(office,runRef.current,selected,true) &&
      !liveRef.current?.has(origin.id) && workerRef.current?.id !== origin.id &&
      sameConversations(loadOffices(), officesRef.current);
    if (!selected || !eligible()) return unavailable();
    const proposal = prepareReturn(office,run,origin,selected,locale);
    if (!proposal) return unavailable();
    try {
      if (!await askUser(proposal.review)) return;
      if (!await proposal.commit(eligible)) return unavailable();
      showToast(t("pair.savedReply"), "info");
      if (eligible() && switchOffice(origin.id)) setPaired({ id:origin.id,other:office.id });
    } catch (error) {
      console.warn("選んだ返事を戻せませんでした", error);
      unavailable();
    }
  };
  const showRegistered = (list: Office[], next: Office | null) => {
    officesRef.current = lastSaved.current = alreadySaved.current = list;
    setOffices(list);
    if (next !== officeRef.current) {
      officeRef.current = next;
      const state = next ? readConversation(next) : null;
      runRef.current = state;
      setRun(state);
      setActiveId(next?.id ?? null);
      setSelected(null);
      setPaired(null);
      if (next && (!state || !needsRecoverySave(state))) markRead(next);
    }
    // 前に端末から渡されたフォルダを持ち越さないよう、新しい会話の画面は必ず openSetup で開く。
    if (next) setPanel("none");
    else openSetup();
  };
  const restoreProject = (project: Project) => {
    const saved = loadOffices();
    if (handing.current || preparing.current || unsaved || saveFailed.offices || saveFailed.run ||
        !sameConversations(saved, officesRef.current)) return false;
    const list = changeRegistration(saved, project, true);
    if (!list) return false;
    revealProject(project.workspace);
    showRegistered(list, officeRef.current ?? list[0]);
    showToast(t("projectOffer.restored"));
    return true;
  };
  // MCP の変更案は、本人が押した時点でも許可・会話・設定が変わっていないときだけ保存する（追補630）。
  const saveMcp = (offer: McpProposal) => {
    if (pendingMcp.current !== offer || !officeRef.current || !mcpSamePlace(offer, officeRef.current) ||
        !mcpEnabled(settingsRef.current) || !mcpEnabled(loadSettings())) return "missing";
    const result = saveMcpProposal(offer, loadOffices());
    if (result === "saved") {
      dismissMcp();
      showToast(t("mcpOffer.saved"));
    } else if (result !== "limit" && result !== "failed") {
      // 保存できない案は表示だけ残し、AI が次の案を出せるようにする。
      pendingMcp.current = null;
    }
    return result;
  };
  // 断った理由が「終わっていない手順」なら、止める場所を案内する（設定がオフだと手順の画面が出ないため）。
  const closeProject = async (offer: ProjectProposal) => await changeProject((saved, current, opened) =>
    pendingProject.current === offer && projectEnabled(settingsRef.current) && projectEnabled(loadSettings())
      ? removableProject(offer, saved, current, opened) : null, (saved, group) => {
    if (!unregister(saved, group)) return false;
    dismissProject();
    return true;
  }) || (workflowHolds(offer.members) && "workflow");
  const unregister = (saved: Office[], group: Project) => {
    const list = changeRegistration(saved, group, false);
    if (!list) return false;
    showRegistered(list, group.conversations.some((o) => o.id === officeRef.current?.id) ? list[0] ?? null : officeRef.current);
    showToast(t("projectOffer.closed"));
    return true;
  };
  /** プロジェクトの会話が全部止まっていて、予定や別の窓も使っていないと確かめてから、まとめて変える。 */
  const changeProject = async (find: (saved: Office[], current: OfficeRun, opened?: readonly string[]) => Project | null,
    apply: (saved: Office[], group: Project) => boolean) => {
    if (!navigationEnabled || handing.current || preparing.current || !office || !runnerRef.current) return false;
    const check = (opened?: readonly string[]) => {
      const saved = loadOffices();
      const current = runRef.current;
      if (!current || officeRef.current !== office || draftWarning.current || terminalBusy.current || removingWorktree() ||
          needsRecoverySave(current) || !sameConversations(saved, officesRef.current)) return null;
      const group = find(saved, current, opened);
      return group ? { saved, group, current } : null;
    };
    preparing.current = handing.current = true;
    setTransferring(true);
    try {
      // 終わったコマンドの記録を「実行中」のままにしない。確かめられなければ、実行中として止める。
      await refreshProjectJobs().catch((error) => console.warn("作業場所のコマンドの状態を確認できませんでした", error));
      // 返答直後は自動保存がまだなので、古い「作業中」の記録を先に確定させる。
      const latest = runRef.current;
      if (!latest || !canSeparate(latest) || !saveRun(latest) || !await withRoutineTurn(check)) return false;
      await runnerRef.current.suspendForBranch();
      return await withRoutineTurn((opened) => {
        const match = check(opened);
        if (!match || !saveRun(match.current)) return false;
        const verified = check(opened);
        return !!verified && apply(verified.saved, verified.group);
      });
    } catch (error) {
      console.warn("プロジェクトの会話の状態を確認できませんでした", error);
      return false;
    } finally {
      preparing.current = handing.current = false;
      setTransferring(false);
    }
  };
  const closedAt = (key: string) => closedProjects()?.some((p) => p.workspace && folderProject(p.workspace) === key);
  const projectActions: ProjectActions = {
    restore: restoreProject,
    cannotMove(project) {
      // 外した会話だけが前の場所と前の許可のまま残り、後で戻したときに別のプロジェクトとして出てしまう。
      if (closedAt(project.key)) return t("projects.moveClosed");
      const separated = project.conversations.find((o) => o.worktree);
      if (separated) return t("projects.moveWorktree", { name: separated.name });
      // 片付けの控えを残す設定のときは、会話ごとに外してもらう。それ以外は、場所を替えるとつながりも外れる（changeFolder）。
      const parked = project.conversations.find((o) => o.parkedWorktree);
      if (parked && cleanupEnabled(projectWorktree(project.root, loadSettings())?.worktreeCleanup)) return t("projects.moveParked", { name: parked.name });
      if (project.conversations.some((o) => reviewMemosRef.current[reviewPlace(o)])) return t("review.move");
    },
    async remove(project) {
      if (!project.conversations.length) return forgetProject(project.root) === "saved" ? undefined : t("projects.failed");
      if (await changeProject((saved, current, opened) => idleProject(project.key, saved, current, opened), unregister)) return;
      return t(workflowHolds(project.conversations) ? "projectOffer.blockedWorkflow" : "projectOffer.blocked");
    },
    async move(project, to) {
      const place = projectAt(listProjects(officesRef.current, closedProjects()), to);
      if (place?.key === project.key) return;
      if (!preferenceKey(to)) return t("projects.badFolder");
      if (place || closedAt(folderProject(to))) return t("projects.taken");
      const reason = projectActions.cannotMove(project);
      if (reason) return reason;
      const relocate = () => {
        const saved = relocateProject(project.root, to) === "saved";
        // 会話が移った後は、名前を移せなくても設定は移す。会話が無ければ、何も変えない。
        if (!saved && !project.conversations.length) return false;
        copyProjectPreferences(project.root, to);
        saveLastWorkspace(to);
        if (readScope() === project.key) saveScope(folderProject(to));
        showToast(saved ? t("projects.moved", { name: project.name }) : t("projects.failed"), saved ? undefined : "error");
        return true;
      };
      if (!project.conversations.length) return relocate() ? undefined : t("projects.failed");
      const done = await changeProject((saved, current, opened) => idleProject(project.key, saved, current, opened, true), (saved, group) => {
        const ids = new Set(group.conversations.map((o) => o.id));
        const list = saved.map((o) => ids.has(o.id) ? changeFolder(o, to, Date.now()) : o);
        if (!saveOffices(list)) return false;
        officesRef.current = lastSaved.current = alreadySaved.current = list;
        setOffices(list);
        const next = list.find((o) => o.id === officeRef.current?.id);
        if (next && ids.has(next.id)) {
          // 前の場所でつないだ AI を、新しい場所の会話に使い回さない。
          runRef.current = relocatedRun(runRef.current!, true);
          updateOffice(next);
        }
        relocate();
        return true;
      });
      if (done) return;
      return t(workflowHolds(project.conversations) ? "projectOffer.blockedWorkflow" : "projects.moveBlocked");
    },
  };
  const acceptProject = (offer: ProjectProposal, folder: string | null, imported?: ImportedChat) => {
    const current = runRef.current;
    const saved = loadOffices();
    if (!navigationEnabled || !office || officeRef.current !== office || pendingProject.current !== offer ||
        !current || current.officeId !== office.id || !canSeparate(current) || !isRunCurrent(office.id) ||
        !projectEnabled(settingsRef.current) || !projectEnabled(loadSettings()) || preparing.current || handing.current ||
        removingWorktree() || !sameConversations(saved, officesRef.current)) return false;
    const next = prepareProjectChange(offer, office, saved, folder, Date.now());
    if (!next) return false;
    if (offer.action === "label") {
      const target = projectTarget(office);
      if (!target || saveProjectLabel(target, saved, offer.beforeLabel, offer.title) !== "saved") return false;
    } else if (offer.action === "topic") {
      if (!offer.beforeTopic || !revise(offer.beforeTopic, changeTopic(offer.beforeTopic.value,offer.title))) return false;
    } else if (offer.action === "rename") {
      if (!updateOffice(next, office)) return false;
    } else {
      const state = emptyRun(next);
      if (offer.action === "import") {
        const chat = restoreImportedChat(imported);
        if (!chat || saved.some((o) => o.importedKey === chat.key) ||
            closedProjects()?.some((p) => p.conversations.some((o) => o.importedKey === chat.key))) return false;
        next.importedKey = chat.key;
        state.importedChat = chat;
      }
      if (!saveFork(office.id, saved, next, state)) return false;
      const list = [...officesRef.current, next];
      officesRef.current = lastSaved.current = alreadySaved.current = list;
      setOffices(list);
      revealProject(projectRoot(next));
    }
    dismissProject();
    showToast(t("projectOffer.saved"));
    return true;
  };
  useImperativeHandle(addSession, (): AddSession => (session) => {
    const saved = loadOffices();
    if (!office || officeRef.current !== office || unsaved || saveFailed.offices || saveFailed.run || creating || transferring ||
        queuedMove || preparing.current || handing.current || removingWorktree() || !sameConversations(saved, officesRef.current)) return "failed";
    const next = saveNativeSession(office.id, saved, session);
    if (typeof next === "string") return next;
    const list = [...officesRef.current, next];
    officesRef.current = lastSaved.current = alreadySaved.current = list;
    setOffices(list);
    revealProject(projectRoot(next));
    return "saved";
  });
  const beginTitle = useCallback(() => {
    const base = runRef.current;
    const source = officeRef.current;
    if (!canEditTitle || !base || !source || source.id !== base.officeId || preparing.current || handing.current ||
        !canSeparate(base) || !isRunCurrent(source.id) || !sameConversations(loadOffices(), officesRef.current)) return false;
    const current = settingsRef.current;
    setTitleEdit({ source, base, settings: current, prompt: titlePrompt(base.log, localeRef.current, current.threadTitleInstructions) });
    return true;
  }, [canEditTitle]);
  useImperativeHandle(regenerateTitle, () => beginTitle, [beginTitle]);
  const titleCurrent = () => {
    if (!titleEdit || officeRef.current !== titleEdit.source || runRef.current !== titleEdit.base || !active ||
        preparing.current || handing.current || !canSeparate(titleEdit.base) || !isRunCurrent(titleEdit.source.id) ||
        !sameConversations(loadOffices(), officesRef.current)) return false;
    const saved = effectiveWriters(loadSettings(), projectRoot(titleEdit.source));
    return saved.threadTitleInstructions === titleEdit.settings.threadTitleInstructions &&
      sameWriter(writerFor(saved, "title"), writerFor(titleEdit.settings, "title"));
  };
  const startChat = useCallback((folder?: string, topic?: string, fresh?: boolean, topicSource?:string) => {
    // 新しい会話の画面がもう出ているときは、そのままフォルダを入れ替える（端末から頼まれた操作なので）。
    // 設定などが上に開いているときは、見えないところで入れ替えず、知らせを出す（呼び出し側）。
    if (folder && panel === "setup" && active && !shortcutsBlocked && !preparing.current) {
      openSetup(folder, topic, undefined, topicSource);
      return true;
    }
    if (!canBrowse || !runRef.current || preparing.current ||
        !isRunCurrent(runRef.current.officeId)) return false;
    if (leftOpen) closeLeft();
    openSetup(folder, topic, fresh, topicSource);
    return true;
  }, [canBrowse, leftOpen, closeLeft, panel, openSetup, active, shortcutsBlocked]);
  useImperativeHandle(createChat, () => startChat, [startChat]);

  const navigate = useCallback((direction: Direction) => {
    const current = runRef.current;
    if (!canBrowse || !current ||
        officeRef.current?.id !== trail.ids[trail.index] || preparing.current) return;
    if (!isRunCurrent(current.officeId)) {
      showToast(officeT("navigate.stale", localeRef.current), "error");
      return;
    }
    const target = destination(trail, officesRef.current, direction);
    if (target && switchOffice(target.office.id)) {
      setTrail(visit(trail, target.office.id, target.index));
    }
  }, [canBrowse, trail, switchOffice]);

  const saveRelocation = useCallback((original: Office, next: Office, list: Office[]) => {
    const updated = list.map((o) => o.id === original.id ? next : o);
    runnerRef.current!.dispatch({ t: "suspend", at: Date.now() });
    const suspended = runRef.current!;
    const reset = relocatedRun(suspended);
    // 古い接続先を新しい場所で開かない順に保存する。失敗時は元の続きと使用量を戻す。
    if (!saveRun(reset)) throw new Error("HANDOFF_SAVE");
    if (!saveOffices(updated)) {
      if (!saveRun(suspended)) setSaveFailed((cur) => ({ ...cur, run: true }));
      throw new Error("HANDOFF_SAVE");
    }
    runRef.current = reset;
    setRun(reset);
    officesRef.current = lastSaved.current = alreadySaved.current = updated;
    officeRef.current = next;
    setOffices(updated);
    showToast(t("transfer.moved", { folder: next.workspace! }));
  }, [t]);

  const handoff = useCallback<HandoffAction>(async (pair, action) => {
    const original = office;
    if (!original?.workspace || officeRef.current !== original || preparing.current || unsaved ||
        saveFailed.offices || saveFailed.run || JSON.stringify(handoffPair(original)) !== JSON.stringify(pair)) {
      throw new Error("HANDOFF_BUSY");
    }
    if ("queue" in action) {
      setQueuedMove({ id: original.id, pair, from: original.workspace });
      return;
    }
    preparing.current = true;
    handing.current = true;
    setTransferring(true);
    try {
      const check = (opened?: readonly string[]) => {
        const state = runRef.current;
        if (!runnerRef.current || officeRef.current !== original || !state || needsRecoverySave(state) ||
            !isRunCurrent(original.id)) throw new Error("HANDOFF_BUSY");
        const list = loadOffices();
        const neighbors = handoffNeighbors(original, pair, state, list, opened);
        return { list, neighbors };
      };
      const before = await withRoutineTurn((ids) => check(ids).neighbors);
      await verifyHandoff(pair, before);
      // Git の照合中に開いた窓、開始した予定、別窓で保存した会話も調べ直す。
      await withHandoffLock(() => withRoutineTurn(async (ids) => {
        const { list, neighbors } = check(ids);
        if (JSON.stringify(neighbors) !== JSON.stringify(before)) throw new Error("HANDOFF_BUSY");
        if ("apply" in action) {
          await applyHandoff(pair, action.apply, neighbors);
          showToast(t("transfer.applied"));
          return;
        }
        const next = moveConversation(original, Date.now());
        saveRelocation(original, next, list);
      }));
    } finally {
      handing.current = false;
      preparing.current = false;
      setTransferring(false);
    }
  }, [office, unsaved, saveFailed, t, saveRelocation]);

  // 作業中に移動を頼まれても、実行中の AI や返事待ちを切らない。予約はこの窓・会話に限る。
  useEffect(() => {
    if (!queuedMove) return;
    const matches = office?.id === queuedMove.id && office.workspace === queuedMove.from &&
      JSON.stringify(handoffPair(office)) === JSON.stringify(queuedMove.pair);
    if (matches && run && !canSeparate(run)) return;
    const timer = window.setTimeout(() => {
      setQueuedMove(null);
      if (!matches || !run || runRef.current !== run || !canSeparate(run)) return;
      void handoff(queuedMove.pair, { move: true }).catch((error) => {
        console.warn("予約した会話の移動を止めました", error);
        showToast(t("transfer.queueFailed"), "error");
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [queuedMove, office, run, handoff, t]);

  const registerConversation = (next: Office) => {
    // Git の作業場所を作るのに時間がかかる間、ほかの窓で追加された会話も残す。
    const current = loadOffices();
    if ((!next.worktree && !sameConversations(current, officesRef.current)) || current.some((o) => o.id === next.id)) {
      showToast(t("project.notSaved"), "error");
      return false;
    }
    const list = [...current, next];
    if (!saveOffices(list)) {
      if (next.worktree) setUnsaved(next);
      else showToast(t("project.notSaved"), "error");
      return false;
    }
    if (next.worktree) setUnsaved(null);
    lastSaved.current = alreadySaved.current = list;
    setOffices(list);
    officesRef.current = list;
    return true;
  };

  // 話題に入れられなくても、作った会話は残す。
  const addToTopic = (next: Office, topic: string | undefined, source?:Office) => {
    if (!joinTopic(next, topic, officesRef.current, source && arrangement(source).value)) showToast(commonText("sort.changed"), "error");
  };

  // 一覧に名前を残せなくても会話は始められる（フォルダ名で出る）。
  const addProject = (next: Office, name?: string) => {
    const root = projectRoot(next);
    if (root && preferenceKey(root) && (name ? nameProject(root, name) : registerProject(root)) !== "saved") showToast(t("projects.failed"), "error");
  };

  const branchConversation = async (from: { messageId: string } | { shortReply: string } | { original: string; draft: string }) => {
    if (!office || !run || !navigationEnabled || !canFork(office, run) ||
        !await askUser(t("messageId" in from ? "fork.confirm" : "shortReply" in from ? "short.confirm" : "command.sideConfirm", { agent: agentName(office, office.staff.find((s) => s.lead)) }))) return;
    const stale = () => showToast(t("fork.changed"), "error");
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 24);
    let whole = run;
    if ("messageId" in from) {
      // 分けた会話にも、最初の依頼から写す。古い分は新しい会話の置き場へ先に書き、本体には新しい行だけを保存する。
      try { whole = { ...run, log: [...await allOlder(office.id, run.log[0]), ...run.log] }; }
      catch { return showToast(t("older.readFailed"), "error"); }
      const old = forkConversation(office, whole, from.messageId, id, Date.now(), locale)?.state.log.slice(0, -MAX_LOG) ?? [];
      try { if (old.length) await putOlder(id, old); }
      catch { return stale(); }
    }
    const create = () => {
      const saved = loadOffices();
      const sourceKey = draftKey(office);
      if ("original" in from && draftsRef.current[sourceKey] !== from.original) return stale();
      if (officeRef.current !== office || runRef.current !== run || preparing.current || handing.current ||
          removingWorktree() || !isRunCurrent(office.id) || !sameConversations(saved, officesRef.current) ||
          !saveRun(run)) return stale();
      const fork = "messageId" in from
        ? forkConversation(office, whole, from.messageId, id, Date.now(), locale, saved)
        : "shortReply" in from ? shortConversation(office, run, from.shortReply, id, Date.now(), locale, saved)
        : sideConversation(office, run, from.draft, id, Date.now(), locale, saved);
      const old = fork && "messageId" in from ? fork.state.log.length - MAX_LOG : 0;
      if (fork && old > 0) fork.state.log = cutBefore(fork.state.log, old);
      if (!fork || !saveFork(office.id, saved, fork.office, fork.state)) return stale();
      // 「別の相談」は元の話の続きではないので、話題を引き継がない。
      if (!("original" in from)) addToTopic(fork.office, arrangement(office).value.topic, office);
      const next = [...officesRef.current, fork.office];
      officesRef.current = next;
      lastSaved.current = next;
      alreadySaved.current = next;
      setOffices(next);
      const opened = switchOffice(id);
      setDirectDrafts((prev) => ({
        ...prev, [draftKey(fork.office)]: fork.draft,
        ...(opened && "original" in from && prev[sourceKey] === from.original ? { [sourceKey]: "" } : {}),
      }));
      if (opened && "original" in from) {
        // この1回に指定したモデルは質問と一緒に移す。取り消し・保存失敗なら両方を元に残す。
        const source = modelKey(office);
        setDraftModels((prev) => ({ ...prev, [modelKey(fork.office)]: prev[source] ?? null, [source]: null }));
      }
      if (!opened) showToast(t("split.created", { name: fork.office.name }));
    };
    // 二つの窓が同時に同じ一覧から追加するのを防ぐ。待った後に保存先を再照合する。
    if (!navigator.locks) return create();
    void navigator.locks.request("unicrew.conversation-fork", create).catch((error) => {
      console.warn("会話を分けられませんでした", error);
      stale();
    });
  };

  const createOffice = (next: Office, projectName?: string) => {
    // 保存が済むまで新しい会話を起動しない。失敗時は作成画面と入力内容を残す。
    if (runRef.current && !saveRun(runRef.current)) {
      setSaveFailed((cur) => ({ ...cur, run: true }));
      return;
    }
    if (!registerConversation(next)) return;
    addProject(next, projectName);
    addToTopic(next, setup.topic, officesRef.current.find(o=>o.id===setup.topicSource));
    switchOffice(next.id);
  };

  const separate = async (source: Office, name: string, options: WorktreeOptions, reviewSetup = false, move = false,
    launch?: { entry: Launch; current: () => boolean }) => {
    if (move && (source.parkedWorktree || saveFailed.run || queuedMove || handing.current || removingWorktree())) return;
    if (unsaved || saveFailed.offices || preparing.current || !source.workspace || source.worktree || officeRef.current !== source ||
        !runRef.current || needsRecoverySave(runRef.current) || !canSeparate(runRef.current)) return;
    // 別窓の保存直後で、まだ表示が追いついていないときは作成しない。
    const workspace = source.workspace;
    const matches = () => sameWorktreeSelection(projectWorktree(projectRoot(source), loadSettings()), settings, options);
    if (!matches()) {
      showToast(t("split.settingsChanged"), "error");
      return;
    }
    const saved = loadOffices().find((o) => o.id === source.id);
    if (!isRunCurrent(source.id) || JSON.stringify(saved) !== JSON.stringify(source) || !saveRun(runRef.current)) {
      showToast(t("office.saveFailed"), "error");
      return;
    }
    preparing.current = true;
    setCreating(true);
    try {
      const id = launch?.entry.office.id ?? crypto.randomUUID().replaceAll("-", "").slice(0, 24);
      if (move && !await askUser([
        t("split.confirmMove", { name: source.name }), workspace,
        t("split.destination", { folder: options.directory || t("split.default") }), worktreeBranch(id, options),
        t("split.hint"), t("transfer.moveHint"),
      ].join("\n\n"))) return "cancelled";
      const fromRemote = startsFromOrigin(true, settings, options.fromRemote);
      const current = () => {
        if (launch && !launch.current()) return false;
        const run = runRef.current;
        if (officeRef.current !== source || !run || run.officeId !== source.id || !canSeparate(run) ||
            needsRecoverySave(run) || !isRunCurrent(source.id) || !matches()) return false;
        const active = loadOffices().filter((item) => item.id === source.id);
        return active.length === 1 && JSON.stringify(active[0]) === JSON.stringify(source);
      };
      const origin = fromRemote ? await prepareRemoteStart(options.base, {
        read: () => planWorktreeOrigin(workspace, options.base),
        confirm: (plan) => askUser(t("split.remoteConfirm", {
          remote: plan.remote + "/" + plan.branch, folder: workspace,
          base: baseName(plan.from), commit: plan.from.commit.slice(0, 10),
        })),
        fetch: (plan) => fetchWorktreeOrigin(workspace, plan),
        current,
      }) : undefined;
      if (origin === null) return "cancelled";
      const submodules = options.submodules ?? moduleMode(settings);
      const request = await prepareModules(submodules, origin?.commit ?? options.base?.commit, {
        current,
        read: () => planModules(workspace, options.base, origin),
        confirm: (mode, head) => askUser(t(mode === "recursive" ? "split.moduleRecursiveConfirm" : "split.moduleTopConfirm",
          { folder: workspace, commit: head.slice(0, 10) })),
      });
      if (request === null) return "cancelled";
      if (!current()) throw new Error("WORKTREE_MODULES_CHANGED");
      const parallelCheckout = options.parallelCheckout ?? (settings.fastWorktreeCheckout === true);
      const location = await createWorktree(workspace, id, { ...options, parallelCheckout, fromRemote, submodules }, origin, request);
      const modules = moduleResult(request, location.modules);
      const next = isolatedConversation(launch?.entry.office ?? source, id, name, { ...location, modules }, Date.now(), options);
      if (modules?.complete === false) showToast(t("split.modulesPartial"), "error");
      if (move) {
        // 照合が終わるまで作成先を会話の一覧に追加しない。移動時は元の番号に保存する。
        handing.current = true;
        setTransferring(true);
        try {
          const plan = (ids?: readonly string[]) => {
            if (!ids || !current() || !runRef.current || !runnerRef.current || removingWorktree()) throw new Error("HANDOFF_BUSY");
            const list = loadOffices();
            return { list, ...attachWorktree(source, next, runRef.current, list, ids, Date.now()) };
          };
          const before = await withRoutineTurn(plan);
          await verifyHandoff(before.pair, before.neighbors);
          await withHandoffLock(() => withRoutineTurn(async (ids) => {
            const result = plan(ids);
            if (JSON.stringify(result.neighbors) !== JSON.stringify(before.neighbors)) throw new Error("HANDOFF_BUSY");
            saveRelocation(source, result.next, result.list);
            if (reviewSetup) setSetupTarget(targetOf(result.next));
          }));
        } catch (problem) {
          console.warn("作成したフォルダへの移動を止めました", problem);
          setUnmoved(next.id);
          setUnsaved(next);
        } finally {
          handing.current = false;
          setTransferring(false);
        }
        return;
      }
      // 準備の間に作業が始まったり別の会話を選んだら、そこから勝手に移らない。
      if (launch) {
        return await withRoutineTurn((ids) => {
          const eligible = ids?.filter((item) => item === source.id).length === 1 && !ids.includes(next.id) &&
            current() && modules?.complete !== false && !removingWorktree() && sameConversations(loadOffices(), officesRef.current);
          // 作成済みの作業場所を見失わない。確認時と違う場合は送らず一覧に残す。
          if (!registerConversation(next) || !eligible || !startReviewed({ ...launch.entry, office:next })) return;
          return next;
        });
      }
      if (!registerConversation(next)) return next;
      addToTopic(next, arrangement(source).value.topic, source);
      if (officeRef.current === source && runRef.current && canSeparate(runRef.current)) {
        switchOffice(id);
        if (reviewSetup && modules?.complete !== false) setSetupTarget(targetOf(next));
      } else {
        showToast(t("split.created", { name: next.name }));
      }
      return next;
    } catch (err) {
      console.warn("別の作業フォルダを作成できませんでした", err);
      const code = String(err);
      showToast(t(code.includes("WORKTREE_MODULES_UNAVAILABLE") ? "split.modulesUnknown" :
        code.includes("WORKTREE_MODULES_CHANGED") ? "split.remoteChanged" :
        code.includes("WORKTREE_REMOTE_UNAVAILABLE") ? "split.remoteMissing" :
        code.includes("WORKTREE_REMOTE_FETCH") ? "split.remoteFailed" :
        code.includes("WORKTREE_REMOTE_CHANGED") ? "split.remoteChanged" : code.includes("BRANCH_SHARED") ? "split.gitBusy" :
        code.includes("BASE_CHANGED") ? "split.changedBase" : code.includes("BAD_DIRECTORY") ? "split.badDirectory" :
        code.includes("BAD_BRANCH_NAME") ? "split.invalid" : code.includes("NO_HEAD") ? "split.noHead" : code.includes("NO_TRACKED_FOLDER") ? "split.noFolder" :
        code.includes("NOT_A_REPO") ? "changes.noRepo" : "split.failed"), "error");
    } finally {
      preparing.current = false;
      setCreating(false);
    }
  };

  const startReviewed = (job: Launch) => {
    const host=hostRef.current;
    return !!host && !!liveRef.current && liveRef.current.start(job.office,null,job.text,[],host,()=>new OfficeRunner(host),
      job.notify ? () => showToast(commonText("toolReview.settled",{title:job.office.name})) : undefined);
  };
  const startComparison = async (plan:ComparisonPlan) => {
    const source=plan.source;
    if(!source.workspace||preparing.current||handing.current||saveFailed.offices||saveFailed.run||
        unsaved||queuedMove||conflicts.length||!liveRef.current||!hostRef.current)return;
    const workspace=source.workspace;
    const jobs=liveRef.current;
    const initial=officesRef.current;
    const added:Office[]=[];
    const current=()=>{
      const active=officeRef.current, state=runRef.current;
      if(!active||!state||!sameConversations([active],[source])||state.officeId!==source.id||
        !isRunCurrent(source.id)||needsRecoverySave(state)||!canSeparate(state)||handing.current||removingWorktree()||
        draftWarning.current||terminalBusy.current||jobs!==liveRef.current||!jobs.hasRoom(plan.choices.length)||
        savingListFailed.current||!planCurrent(plan,settingsRef.current))return false;
      const stored=loadSettings();
      const git=projectWorktree(workspace,stored);
      const expected=[...initial,...added];
      return !!git&&sameWorktreeSelection(git,settingsRef.current,plan.options)&&planCurrent(plan,{...stored,...git})&&
        sameConversations(loadOffices(),expected)&&sameConversations(officesRef.current,expected);
    };
    const eligible=(opened?:readonly string[])=>!!opened&&opened.filter(id=>id===source.id).length===1&&
      !plan.choices.some(row=>opened.includes(row.office.id)||savedConversation(row.office)!==null)&&current();
    preparing.current=true;
    setCreating(true);
    try{
      if(!runRef.current||!current()||!saveRun(runRef.current)||!await withRoutineTurn(eligible))return;
      return await runComparison(plan,{
        current,
        create:async (entry,index)=>{
          const point=await compareBase(workspace);
          if(!point||point.reference!==plan.base.reference||point.commit!==plan.base.commit||!current())return;
          const destination=await createWorktree(workspace,entry.office.id,plan.options);
          const next=isolatedConversation(entry.office,entry.office.id,entry.office.name,destination,Date.now(),plan.options);
          next.comparison=comparisonMark(plan,index);
          if(!registerConversation(next))return;
          added.push(next);
          return next;
        },
        verify:unchangedStart,
        launch:places=>withRoutineTurn(opened=>{
          if(!eligible(opened)||!places.every((place,index)=>prepared(plan,place,index)))return 0;
          let accepted=0;
          for(const target of places){
            try{
              if(!startReviewed({office:target,text:plan.text,notify:true}))break;
              accepted++;
            }catch(error){
              console.warn("比較する依頼を開始できませんでした",error instanceof Error?error.name:"start");
              break;
            }
          }
          return accepted;
        }),
      });
    }finally{
      preparing.current=false;
      setCreating(false);
    }
  };
  launchRef.current = makeLaunchHost({
    current: (owner) => officeRef.current === owner && !!runnerRef.current && !preparing.current && !handing.current &&
      !removingWorktree() && !saveFailed.run && !saveFailed.offices && !unsaved && !queuedMove && !draftWarning.current,
    settings: () => settingsRef.current, locale: () => localeRef.current, run: () => runRef.current,
    list: () => officesRef.current,
    canConfigure: (owner) => !draftModelsRef.current[modelKey(owner)] && !conflicts.length,
    publish: (list,next) => {
      lastSaved.current = alreadySaved.current = officesRef.current = list;
      if (next) officeRef.current = next;
      setOffices(list);
    },
    start: startReviewed,
    draft: (next,text) => {
      if (!switchOffice(next.id)) return false;
      setDirectDrafts((prev) => ({ ...prev, [draftKey(next)]:text }));
      return true;
    },
    move: async (owner,pair) => {
      if (officeRef.current !== owner || removingWorktree() || draftWarning.current || terminalBusy.current) return false;
      await handoff(pair,{ move:true });
      return true;
    },
    separate: async (owner,entry,options,current) => {
      if (!current() || !sameConversations(loadOffices(),officesRef.current)) return false;
      const next = await separate(owner,entry.office.name,options,false,false,{entry,current});
      return !!next && next !== "cancelled";
    },
  });

  useImperativeHandle(routineWorkspace, (): CreateRoutineWorkspace => async (expected, title) => {
    const source = officeRef.current;
    if (!source || !isTauri() || source.worktree || !sameTarget(expected, targetOf(source)) || saveFailed.offices) return null;
    const next = await separate(source, title, {
      directory: settings.worktreeParent, prefix: settings.worktreePrefix ?? "unicrew", name: "routine",
    });
    return next === "cancelled" ? next : next ? targetOf(next) : null;
  });

  const screens = useMemo<ScreenSessions>(() => ({
    workspace: () => officeRef.current?.workspace ?? "",
    session: (staffId) => runnerRef.current?.screenSession(staffId) ?? { error: "session" },
    hold: (staffId) => runnerRef.current?.holdScreen(staffId) ?? (() => {}),
  }), []);
  const dispatch = useCallback((input: Parameters<OfficeRunner["dispatch"]>[0]) => { if (!handing.current) runnerRef.current?.dispatch(input); }, []);

  // 受け付けた予約と取り消しを、その場でこの窓の記録と照合して書く。
  const editLimitWait = useCallback((base: OfficeRun, wait?: LimitWait) => {
    const office = officeRef.current;
    if (!office || base.officeId !== office.id || handing.current || preparing.current || runRef.current !== base ||
        needsRecoverySave(base) || !isRunCurrent(office.id)) return false;
    if (wait?.send) {
      const saved = loadOffices().find((item) => item.id === office.id);
      if (!saved || waitStatus(wait, saved, base, loadSettings().authMode, Date.now()) !== "scheduled" ||
          waitStatus(wait, office, base, settingsRef.current.authMode, Date.now()) !== "scheduled") return false;
    }
    const next = { ...base, limitWait: wait };
    if (!saveRun(next)) return false;
    runRef.current = next;
    setRun(next);
    return true;
  }, []);

  const resumeEnabled = !stopping && active && !shortcutsBlocked && panel === "none" && !editId && !unsaved &&
    !creating && !transferring && !queuedMove && !saveFailed.run && !saveFailed.offices;
  const resumeAllowed = useRef(false);
  useLayoutEffect(() => {
    resumeAllowed.current = resumeEnabled;
    return () => { resumeAllowed.current = false; };
  }, [resumeEnabled]);
  const deliverAfterLimit = useCallback((id: string) => withRoutineTurn((opened) => {
    const office = officeRef.current;
    const base = runRef.current;
    const wait = base?.limitWait;
    if (!resumeAllowed.current || !office || hasPendingStop(office.id) || !base || !wait?.send || handing.current || preparing.current ||
        !runnerRef.current || !isRunCurrent(office.id) || needsRecoverySave(base)) return "changed" as const;
    const saved = loadOffices().find((item) => item.id === office.id);
    const at = Date.now();
    const result = claimLimitWait(id, office, base, saved, settingsRef.current.authMode,
      loadSettings().authMode, opened, at, (next) => {
        if (!saveRun(next)) return false;
        runRef.current = next;
        setRun(next);
        return true;
      });
    if (result === "claimed") {
      dispatch({ t: "boss", text: wait.send.text, at,
        routine: { id: "limit." + id, manual: false, label: officeT("limit.title", localeRef.current) } });
    }
    return result;
  }), [dispatch]);

  // 別の会話や、すでに始まった次の依頼を止めない。
  useImperativeHandle(stopWorkflow, () => (id: string, job: string) => {
    const run = runRef.current;
    if (!run || handing.current || !runnerRef.current || !isRunCurrent(id) || !canStopWorkflow(run, id, job)) return false;
    dispatch({ t: "stop", at: Date.now() });
    const after = runRef.current?.routineResults?.[0];
    return after?.id === job && after.state === "stopped";
  }, [dispatch]);

  useEffect(() => registerBossReceiver((text, target, scheduled) => {
    if (!hydrated || handing.current || !runnerRef.current) return "notReady";
    const cur = officeRef.current;
    if (!cur) return "noOffice";
    if (target !== undefined) {
      if (target.id !== cur.id && scheduled?.background && !preparing.current && workerRef.current) {
        if (liveRef.current?.has(target.id)) return "routineBusy";
        return workerRef.current.start(target, text, scheduled, settingsRef.current, localeRef.current);
      }
      const saved = loadOffices().find((o) => o.id === cur.id);
      if (!saved || !sameTarget(target, targetOf(cur)) || !sameTarget(target, targetOf(saved))) return "differentTarget";
      if (scheduled?.reviewedTeam !== undefined && (!scheduled.reviewedTeam ||
        scheduled.reviewedTeam !== reviewedTeam(saved, loadSettings()) ||
        scheduled.reviewedTeam !== reviewedTeam(cur, settingsRef.current))) return "differentTarget";
      if (scheduled?.approvedTeam !== undefined) {
        const latest = loadSettings();
        if (!scheduled.approvedTeam || latest.workflows !== true ||
          scheduled.approvedTeam !== workflowTeam(saved, latest.authMode) ||
          scheduled.approvedTeam !== workflowTeam(cur, settingsRef.current.authMode)) return "differentTarget";
      }
    }
    if (hasPendingStop(cur.id)) return "notReady";
    if (!cur.workspace?.trim()) return "noWorkspace";
    if (!cur.staff.some((s) => s.lead)) return "noLead";
    if (runRef.current?.officeId !== cur.id) return "notReady";
    if (needsRecoverySave(runRef.current) || !isRunCurrent(cur.id)) return "staleConversation";
    // 定期の指示で人への質問に答えたり、会話切替で消える待ち列に入れたりしない。
    if (scheduled && (preparing.current || !canSeparate(runRef.current))) return "routineBusy";
    // 預かりがいっぱいのときは受け取らない（送り手の側に残してもらい、あとで送り直せるように）
    if (!canTakeInstruction(runRef.current, cur)) return "notReady";
    if (scheduled) {
      if (!isRunCurrent(cur.id)) return "staleConversation";
      const result = scheduled(cur.id);
      if (result !== "ready") return result;
    }
    dispatch({ t: "boss", text, at: Date.now(), routine: scheduled?.routine });
    return "accepted";
  }), [hydrated, dispatch]);

  const openFile = useCallback((file: string, from: "chat" | "review" = "chat") => {
    const target = absPath(file, officeRef.current?.workspace ?? null);
    const { fileOpenMode: mode, preferredEditor } = settingsRef.current;
    void openChosenFile(target, mode, from, preferredEditor).catch((err) => {
      console.warn("資料を開けませんでした", err);
      const destination = fileDestination(target, mode, from);
      const message = destination === "system" ? commonText("openMode.failed")
        : destination === "editor" && preferredEditor ? commonText("preferred.failed")
        : officeT("file.openFailed", localeRef.current);
      showToast(message, "error");
    });
  }, []);

  const fileFolder = office?.workspace?.trim() ? office.workspace : null;
  const fileLinks = useMemo(() => fileFolder ? { workspace: fileFolder, open: openFile } : null, [fileFolder, openFile]);

  const pickFolder = useCallback(async () => {
    const cur = officeRef.current;
    if (!cur || cur.worktree || cur.parkedWorktree || !runRef.current || !canSeparate(runRef.current)) return;
    const p = await pickWorkspace({ defaultPath: cur.workspace ?? loadLastWorkspace() });
    if (p) changeOffice({ ...cur, workspace: p, updatedAt: Date.now() });
  }, [changeOffice]);

  const theme = officeTheme(office?.theme ?? "day");
  // ── ターミナルとの連動：ターミナルの AI の作業を、席順で対応する社員の動きに重ねる（仕事の進行には書き込まない）
  const [terminal, setTerminal] = useState<Record<string, TerminalActivity>>({});
  const terminalBusy = useRef(false);
  terminalBusy.current = Object.values(terminal).some((item) => item.source === "terminal" && item.status !== "done");

  const afterRemoval = (rest: Office[], removed: Office[], preferred?: string) => {
    for (const item of removed) {
      setDirectDrafts((before) => withoutOffice(before, item.id));
      setDraftModels((before) => withoutOffice(before, item.id));
    }
    keepReceipt(undefined);
    if (!office || !removed.includes(office)) return;
    setSaveFailed({ run: false, offices: false });
    if (rest.length === 0) openSetup();
    else setPanel("none");
    const next = rest.find(o => o.id === preferred) ??
      rest.find(o => projectRoot(o) === projectRoot(office)) ?? rest[0] ?? null;
    officeRef.current = next;
    setActiveId(next?.id ?? null);
    const r = next ? readConversation(next) : null;
    runRef.current = r;
    setRun(r);
    setSelected(null);
    if (next && (!r || !needsRecoverySave(r))) markRead(next);
  };

  // 会話を消す操作では Git に触れない。保存に失敗したときは元の会話と記録を残す。
  const releaseOffice = async (remove: boolean, original = office, confirmed?: string | null, preferred?: string) => {
    const inactive = original !== office;
    if (!original || handing.current || preparing.current) return;
    const linked = !!(original.worktree || original.parkedWorktree);
    // 消すときは、保存できていなくても進める。保存できる量がいっぱいのときに、空きを作る道を残すため。
    const full = !inactive && remove && (saveFailed.offices || saveFailed.run);
    // 開き直せていない会話は、この窓ではまだ何も動かしていない。止める物が無いので、そのまま消せる。
    const stuck = !inactive && remove && fullRun && runRef.current === fullRun && needsRecoverySave(fullRun) ? fullRun : null;
    if (unsaved || (!remove && (saveFailed.offices || saveFailed.run)) || queuedMove || (!remove && !original.parkedWorktree)) {
      showToast(t("company.keepFailed"), "error");
      return;
    }
    const check = (opened?: readonly string[]) => {
      const state = runRef.current;
      if (inactive) {
        const activity = storedActivity(original);
        if (!remove || officeRef.current !== office || officesRef.current.find((o) => o.id === original.id) !== original ||
            confirmed === undefined || savedConversation(original) !== confirmed || activity.unknown || activity.attention ||
            liveRef.current?.has(original.id) || workerRef.current?.id === original.id || hasPendingStop(original.id) ||
            opened?.includes(original.id) || (linked && (!opened || terminalBusy.current))) throw new Error("CLEANUP_BUSY");
      } else if (officeRef.current !== original || !state || !isRunCurrent(original.id) || (needsRecoverySave(state) && state !== stuck) ||
          (opened && opened.filter((id) => id === original.id).length !== 1) ||
          (linked && (!opened || !canSeparate(state) || terminalBusy.current))) throw new Error("CLEANUP_BUSY");
      // 一覧の変更も保存できていないときは、別の窓で変わっていないことを前の保存と照合し、この窓の変更は残す。
      const list = full ? officesRef.current : loadOffices();
      const match = list.filter((o) => o.id === original.id);
      if (!sameConversations(loadOffices(), full ? lastSaved.current : officesRef.current) || match.length !== 1 ||
          JSON.stringify(match[0]) !== JSON.stringify(original)) throw new Error("CLEANUP_CHANGED");
      return list;
    };
    preparing.current = true;
    handing.current = true;
    setTransferring(true);
    try {
      await withRoutineTurn(check);
      if (!inactive && !stuck) await runnerRef.current!.suspendForBranch();
      const save = () => withRoutineTurn((opened) => {
        const list = check(opened);
        const rules = projectWorktree(projectRoot(original), loadSettings())?.worktreeCleanup;
        if (!remove && !cleanupEnabled(rules)) throw new Error("CLEANUP_CHANGED");
        const rest = remove ? list.filter((o) => o.id !== original.id) :
          list.map((o) => o.id !== original.id ? o : { ...o, parkedWorktree: undefined, worktreeStart: undefined, updatedAt: Date.now() });
        // 場所がいっぱいのときは、消す会話の記録を先に外さないと、片付けの控えも一覧も保存できない。
        const before = savedConversation(original);
        const restore = remove ? clearRecords(original.id) : undefined;
        try {
          saveAfterRelease(original, remove, rules, rest);
        } catch (error) {
          restore?.();
          throw error;
        }
        officesRef.current = lastSaved.current = alreadySaved.current = rest;
        setOffices(rest);
        if (!remove) {
          officeRef.current = rest.find((o) => o.id === original.id)!;
          showToast(t("company.released"));
          return;
        }
        deleteRun(original.id, before);
        deleteStash(original.id);
        if(!clearDeviceDrafts(original.id))showToast(officeT("draft.deviceFailed",localeRef.current),"error");
        afterRemoval(rest, [original], preferred);
      });
      if (linked) await withHandoffLock(save);
      else await save();
    } catch (error) {
      console.warn("会話と別フォルダの状態を確認できませんでした", error);
      showToast(t(isReleaseStorageError(error) ? "project.notSaved" : "company.keepFailed"), "error");
    } finally {
      handing.current = false;
      preparing.current = false;
      setTransferring(false);
    }
  };

  const deleteFromList = async (target: Office, next?: string) => {
    if (navigator.locks && !saveFailed.offices && !saveFailed.run) {
      await deleteMany([target], next);
      return;
    }
    // 保存領域が満杯のときは、控えより先に元の記録を退避する従来の単独削除を残す。
    const active = target === office;
    const before = savedConversation(target);
    const state = runRef.current;
    if (before === undefined || (active && (!state || !canSeparate(state))) || liveRef.current?.has(target.id)) {
      return showToast(t("list.deleteBusy"), "error");
    }
    if (!await askUser(t("company.deleteConfirm", { name: target.name }), {
      ok: commonText("sidebar.deleteThread"), cancel: commonText("common.cancel"),
    })) return;
    if (officeRef.current !== office || savedConversation(target) !== before ||
        (active && (runRef.current !== state || !state || !canSeparate(state)))) {
      return showToast(t("company.keepFailed"), "error");
    }
    await releaseOffice(true, target, before, next);
  };

  const renameFromList = (target: Office, value: string) => withRoutineTurn((opened) => {
    const name = validTitle(value);
    const current = officeRef.current;
    const selected = target === current;
    const list = officesRef.current;
    const run = runRef.current;
    if (!name || !current || office !== current || preparing.current || handing.current || queuedMove ||
        saveFailed.offices || unsaved || !list.includes(target) || !sameConversations(loadOffices(), list) ||
        liveRef.current?.has(target.id) || workerRef.current?.id === target.id || hasPendingStop(target.id) ||
        (opened && opened.filter(id => id === target.id).length !== (selected ? 1 : 0))) return false;
    // 本人が付けた題は別に持ち、AI の仕事の題より先に出す（name にも入れて前の版と互換にする）
    const next = { ...target, name, userTitle: name, updatedAt: Date.now() };
    if (selected) return !!run && canSeparate(run) && !needsRecoverySave(run) && updateOffice(next, target);
    const activity = storedActivity(target);
    if (activity.attention || activity.unknown) return false;
    const revised = list.map(o => o === target ? next : o);
    if (!saveOffices(revised)) return false;
    officesRef.current = lastSaved.current = alreadySaved.current = revised;
    setOffices(revised);
    return true;
  });

  const deleteMany = async (targets: Office[], preferred?: string) => {
    if (!office || !targets.length || preparing.current || handing.current || unsaved || saveFailed.run ||
        saveFailed.offices || queuedMove) {
      showToast(t("company.keepFailed"), "error");
      return false;
    }
    const current = office;
    const active = targets.includes(current);
    const linked = targets.some(item => item.worktree || item.parkedWorktree);
    const state = runRef.current;
    const drafts = draftsRef.current;
    let reserved = false;
    try {
      const review = reviewSelection(targets);
      const check = (opened?: readonly string[], suspended = false) => {
        const run = runRef.current;
        if (officeRef.current !== current || drafts !== draftsRef.current || (linked && terminalBusy.current) ||
            (active && (!run || (!suspended && run !== state) || !canSeparate(run) || !isRunCurrent(current.id) ||
              needsRecoverySave(run) || run.log !== state?.log || run.threads !== state?.threads)) ||
            targets.some(o => liveRef.current?.has(o.id) || workerRef.current?.id === o.id || hasPendingStop(o.id))) {
          throw new Error("CLEANUP_BUSY");
        }
        return checkSelection(review, officesRef.current, opened, current.id, suspended);
      };
      await withRoutineTurn(check);
      const n = targets.length;
      const names = targets.map((o, i) => (i + 1) + ". " + o.name + "  (" + (o.workspace || t("company.workspaceNone")) + ")").join("\n");
      if (confirmDelete(loadSettings(), n, linked) && !await askUser(commonText(n === 1 ? "sort.deleteOne" : "sort.deleteMany", { n, names }), {
        ok: commonText(n === 1 ? "sidebar.deleteThread" : "sort.removeCount", { n }), cancel: commonText("common.cancel"),
      })) return false;
      if (preparing.current || handing.current) throw new Error("CLEANUP_BUSY");
      reserved = handing.current = preparing.current = true;
      setTransferring(true);
      await withRoutineTurn(check);
      if (active) await runnerRef.current!.suspendForBranch();
      const save = () => withRoutineTurn((opened) => {
        const verified = check(opened, active);
        const rest = commitSelection(verified, officesRef.current);
        officesRef.current = lastSaved.current = alreadySaved.current = rest;
        setOffices(rest);
        for (const item of targets) deleteRun(item.id, verified.history.get(item.id));
        afterRemoval(rest, targets, preferred);
      });
      if (linked) await withHandoffLock(save);
      else await save();
      return true;
    } catch (error) {
      console.warn("選んだ会話を削除できませんでした", error instanceof Error ? error.name : "storage");
      showToast(t(isReleaseStorageError(error) ? "project.notSaved" : "company.keepFailed"), "error");
      return false;
    } finally {
      if (reserved) {
        handing.current = preparing.current = false;
        setTransferring(false);
      }
    }
  };


  const changeBranch: ApplyBranch = async (plan) => {
    const original = office;
    const workspace = original?.workspace;
    if (!original || !workspace || original.worktree || plan.workspace !== workspace ||
        queuedMove || preparing.current || unsaved || saveFailed.offices || saveFailed.run) throw new Error("BRANCH_BUSY");
    const check = (opened?: readonly string[]) => {
      const state = runRef.current;
      if (terminalBusy.current) throw new Error("BRANCH_TERMINAL");
      if (!runnerRef.current || officeRef.current !== original || !state || needsRecoverySave(state) ||
          !isRunCurrent(original.id)) throw new Error("BRANCH_BUSY");
      const list = loadOffices();
      return { list, others: branchNeighbors(original, state, list, opened) };
    };
    preparing.current = true;
    handing.current = true;
    setTransferring(true);
    try {
      const before = await withRoutineTurn((ids) => check(ids).others);
      await checkBranch(workspace, plan, before);
      // 送信側も引き渡しの終了を待つので、停止を確かめてからロックを取る。
      await withRoutineTurn((ids) => check(ids));
      await runnerRef.current!.suspendForBranch();
      await withHandoffLock(() => withRoutineTurn(async (ids) => {
        const { list, others } = check(ids);
        if (JSON.stringify(before) !== JSON.stringify(others)) throw new Error("BRANCH_BUSY");
        const next = afterBranchChange(original, plan, Date.now());
        const suspended = runRef.current!;
        const reset = relocatedRun(suspended);
        // Git の書き換えより先に旧接続と自動許可を解除する。保存できなければ実行しない。
        if (!saveRun(reset)) throw new Error("BRANCH_SAVE");
        const updated = list.map((o) => o.id === original.id ? next : o);
        if (!saveOffices(updated)) {
          if (!saveRun(suspended)) setSaveFailed((cur) => ({ ...cur, run: true }));
          throw new Error("BRANCH_SAVE");
        }
        runRef.current = reset;
        setRun(reset);
        officesRef.current = updated;
        officeRef.current = next;
        setOffices(updated);
        try {
          await applyBranch(workspace, plan, others);
        } catch (error) {
          // 元の位置のままと確認できれば送り先だけ戻す。確認できないときは送信前の照合で止める。
          const actual = await currentBranch(workspace).catch((e) => {
            console.warn("切り替え後のブランチを確認できませんでした", e);
            return null;
          });
          if (actual === plan.branch && officeRef.current === next) {
            const latest = loadOffices();
            if (JSON.stringify(latest.find((o) => o.id === next.id)) !== JSON.stringify(next)) throw new Error("BRANCH_CHECK");
            const restored = { ...next, localBranch: original.localBranch ?? { original: plan.branch, current: plan.branch } };
            const revised = latest.map((o) => o.id === original.id ? restored : o);
            if (!saveOffices(revised)) throw new Error("BRANCH_CHECK");
            officesRef.current = revised;
            officeRef.current = restored;
            setOffices(revised);
          }
          throw error;
        }
        showToast(t(plan.update ? "git.updated" : "git.switched", { name: next.localBranch!.current }));
      }));
    } finally {
      handing.current = false;
      preparing.current = false;
      setTransferring(false);
    }
  };
  useEffect(() => {
    const timers = new Map<string, number>();
    const off = subscribeTerminal((ev) => {
      // 持ち主の印：ペインごとの名前（別のページの同じ番号と混ぜない）。無ければ番号
      const id = `${ev.source ?? "terminal"}:${ev.key ?? ev.pane}`;
      // 始まっていない物の「終わり」は持たない（閉じたペインの後始末など）
      setTerminal((cur) => (ev.kind === "stop" && !cur[id] ? cur : { ...cur, [id]: nextTerminalActivity(cur[id], ev) }));
      window.clearTimeout(timers.get(id));
      // 終わったら、報告に行って戻るまでのあいだ「完了」を見せてから消す
      if (ev.kind === "stop") timers.set(id, window.setTimeout(() => { timers.delete(id); setTerminal((cur) => { const next = { ...cur }; delete next[id]; return next; }); }, 14000));
    });
    // ブラウザで開いたとき（見本の動き）だけ、ターミナルの知らせを手で流して動きを確かめられるようにする
    if (!isTauri()) (window as unknown as { __officeTerminal?: typeof publishTerminal }).__officeTerminal = publishTerminal;
    return () => { off(); timers.forEach((id) => window.clearTimeout(id)); };
  }, []);
  /** RUNner のゴールごとの作業フォルダ（一覧で取れた本当の場所。「~」は使わない＝ターミナルの起動場所では展開されない） */
  const runFoldersRef = useRef(new Map<string, string>());
  /** 見張り（一度だけ作る）の中で、いまの表示言語の文言を使う */
  const tRef = useRef(t);
  tRef.current = t;
  // ── RUNner との連動：RUNner の作業フォルダの記録（末尾だけ）を数秒おきに読み、動いているゴールを社員の動きにする。読むだけ
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let dir: string | null = null;
    /** いまの置き場でゴールを1つでも見たか（見た所からは動かない＝chooseRunDir） */
    let dirUsed = false;
    let watcher = new RunWatcher();
    // 依頼が始まった（run.started）のを見たら、その仕事を映すペインをターミナルに1回だけ開く（ランナー 0.8.4〜）
    const started = new RunStartSeen();
    let reading = false;
    let round = 0;
    let unsavedWarned = false;
    /** 前に調べたときの、フォルダごとの記録の場所 */
    let known: { name: string; log: string }[] = [];
    /** 置いた終了の行方を知らせる（置き場の候補がどれも無い回も＝30分で「返事なし」を出す。監査 r16） */
    const settlePending = async (now: number) => {
      if (hasPendingDone()) {
        // 置いたすべての置き場の結果を読む（読めない置き場は飛ばす＝待ちのまま。30分で「返事なし」）
        const results: Awaited<ReturnType<typeof readDoneResults>> = {};
        for (const b of pendingDoneBases()) Object.assign(results, await readDoneResults(b).catch(() => ({})));
        for (const d of settleDone(results, now)) {
          if (!alive) break;
          if (d.result?.ok) showToast(tRef.current("run.doneOk", { title: d.label }));
          else if (!d.result) showToast(tRef.current("run.doneNoAnswer", { title: d.label }), "error");
          else {
            // 断られた理由（ランナー 0.8.5 の pc.done の reason）。知らない理由はそのまま添える
            const why = d.result.reason;
            const known = why === "running" || why === "not_yours" || why === "not_pc_key" || why === "not_found" ? why : null;
            showToast(known ? tRef.current(`run.doneWhy.${known}`, { title: d.label }) : tRef.current("run.doneFailed", { title: d.label, reason: why ?? "" }), "error");
          }
        }
      }
    };
    const tick = async () => {
      // 前の読み込みが終わっていなければ、今回は見送る（重なって、古い結果が新しい状態を上書きしないように）
      if (reading) return;
      reading = true;
      const now = Date.now();
      try {
        // 送り待ちを端末に覚えられなかった（容量不足など）：アプリを閉じると消えるので1回だけ知らせる（RUNner の置き場が無い PC でも）
        if (taskQueueUnsaved() && !unsavedWarned && alive) {
          unsavedWarned = true;
          showToast(tRef.current("run.doneUnsaved"), "error");
        } else if (!taskQueueUnsaved()) unsavedWarned = false;
        // 送れないまま上限を超えて、古い物を書き込むのをやめた
        const droppedTasks = takeDroppedTasks();
        if (droppedTasks > 0 && alive) showToast(tRef.current("run.doneDropped", { n: droppedTasks }), "error");
        // フォルダの一覧は30秒に1回だけ取り直す（数に上限は付けない）。あいだの回は、追っているゴールだけ見る
        let full = round++ % 6 === 0;
        // RUNner の作業フォルダは、ゴールのフォルダが実際に入っている候補を選ぶ（30秒ごとに見直す。いま見ている所が空でない限り動かない）
        if (!dir || full) {
          const found: { dir: string; goals: number | null }[] = [];
          for (const candidate of RUN_DIR_CANDIDATES) {
            if (!(await pathExists(candidate))) continue;
            const listed = await listDirectory(candidate).catch(() => null);
            found.push({ dir: candidate, goals: listed ? listed.filter((entry) => entry.is_dir && isGoalKey(entry.name)).length : null });
          }
          // 送った終了の結果を待っている間も動かない（結果はいまの置き場の _done.log にしか書かれない）
          const chosen = chooseRunDir(found, dir, dirUsed || hasPendingDone());
          // 置き場が決まった・変わった回は、その場で一覧を取る（次の30秒を待たない）
          if (chosen && chosen !== dir) {
            full = true;
            dirUsed = false;
            // 前の置き場で追っていた仕事は閉じ、控え（更新時刻など）は作り直す＝別の置き場の同じ番号と混ぜない
            if (alive) for (const ev of watcher.feed([], now, { partial: false })) publishTerminal(ev);
            watcher = new RunWatcher();
          }
          dir = chosen;
          if (!dir) {
            noteRunLinked(false, now);
            // RUNner を使っていないPC。前に追っていた仕事があれば（フォルダごと無くなった）、時間が経った物から終わりにする
            if (alive) for (const ev of watcher.expire(now)) publishTerminal(ev);
            await settlePending(now);
            return;
          }
        }
        if (full) {
          const entries = (await listDirectory(dir)).filter((entry) => entry.is_dir && !entry.name.startsWith("_"));
          if (entries.some((entry) => isGoalKey(entry.name))) dirUsed = true;
          known = entries.map((entry) => ({ name: entry.name, log: `${entry.path.replace(/[\\/]+$/, "")}/${RUN_LOG_NAME}` }));
          runFoldersRef.current = new Map(entries.map((entry) => [entry.name, entry.path.replace(/[\\/]+$/, "")]));
          // 作業の置き場（一覧で取れた本当の場所）。仕事の完了を RUNner に書き込むときに使う（run-done）
          setRunBase(entries.map((entry) => runBaseOf(entry.path, entry.name)).find((b): b is string => !!b) ?? dir);
          // 「この仕事に入る」で仕上げたゴール：AI が書いた終わりのメモを拾って、RUNner に終了を書き込む
          const entered = loadEntered(now);
          for (const [key, e] of Object.entries(entered)) {
            const folder = runFoldersRef.current.get(key);
            // 入ったのと同じフォルダのメモだけ（別の置き場の同じ番号のフォルダは使わない。記録も消さない）
            if (!folder || folderId(folder) !== e.folder) continue;
            const got = await takeDoneNote(folder, key, e, latestRunOpen, RUN_LOG_NAME);
            if (!got || !alive) continue;
            // 入った後に RUNner の依頼が始まった＝入った記録は無効（人のいない依頼のメモで終了にしない）
            if ("error" in got && got.error === "stale") { forgetEntered(key); continue; }
            if ("error" in got) { showToast(tRef.current("run.doneUnreadable"), "error"); continue; }
            forgetEntered(key);
            const label = (got.title ?? "").slice(0, 30) || key;
            trackDone(got.id, label, now, runBaseOf(folder, key));
            showToast(tRef.current("run.doneSent", { title: label }));
          }
        }
        // AI オフィスで終えた仕事の送り待ちを置く（置き場が分かってから・置けるまで毎回）
        const base = getRunBase();
        // 受け箱（_done）があるかで、この PC が RUNner につながっているかを見る。つながっていない PC では終えた仕事を書かない
        if (full) noteRunLinked(!!base && await doneReady(base), now);
        if (base) for (const sent of await sendQueuedTasks(base, now)) trackDone(sent.id, sent.title.slice(0, 30), now, base);
        // 置いた終了の行方（ランナーが RUNner に書けたか）を知らせる
        await settlePending(now);
        const active = new Set(watcher.active().map((g) => g.key));
        const readings = [];
        for (const folder of known) {
          if (!full && !active.has(folder.name)) continue;
          const meta = await fileTail(folder.log, 0);
          if (!meta) continue;
          // 最近書かれた記録・前回から書き足された記録だけ、末尾を読む
          const tail = watcher.wantsTail(folder.name, meta.modified_ms, now) ? (await fileTail(folder.log, RUN_TAIL_BYTES))?.text ?? null : null;
          readings.push({ key: folder.name, modifiedMs: meta.modified_ms, tail });
        }
        if (!alive) return;
        const news = watcher.feed(readings, now, { partial: !full });
        for (const ev of news) publishTerminal(ev);
        // UNICREW を開く前に始まって、返事待ちで止まっている仕事も RUNner の画面に並べる
        for (const ev of news) {
          const folder = ev.key && runFoldersRef.current.get(ev.key);
          const tail = readings.find((r) => r.key === ev.key)?.tail;
          if (ev.kind === "waiting" && !ev.chat && ev.key && folder && tail) requestRunPane({ key: ev.key, folder, title: runLogView(tail).title ?? "", found: true });
        }
        for (const r of readings) {
          if (!r.tail) continue;
          const v = started.check(r.key, r.tail);
          const folder = runFoldersRef.current.get(r.key);
          if (v && folder) requestRunPane({ key: r.key, folder, title: v.title ?? "" });
        }
      } catch {
        // 読めなかった（一時的かもしれない）：追っている仕事は忘れずに、次の回で場所から探し直す。長く動きが無い物だけ終わりにする
        // 置き場は忘れない（忘れると、仕事が残っている所から別の候補へ移ってしまう）。一覧だけ次の回で取り直す
        known = [];
        round = 0;
        if (alive) for (const ev of watcher.expire(now)) publishTerminal(ev);
      } finally {
        reading = false;
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 5000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);
  /** 動いている・返事を待っている RUNner の仕事の数（一覧の下に出す） */
  const runGoals = useMemo(() => Object.values(terminal).filter((act) => act.source === "runner" && act.status !== "done").length, [terminal]);
  /** 「この仕事に入る」：記録から会話の番号を読み、その作業フォルダで同じ会話の続きをターミナルに開く */
  const enterRun = useCallback(async (key: string) => {
    const result = await enterRunFolder(runFoldersRef.current.get(key), key);
    if (result === "ok") return onResumePane?.();
    const why = { busy: "run.enterBusy", noSession: "run.enterNoSession", notReady: "run.enterNotReady", noFolder: "run.enterNoFolder" } as const;
    showToast(tRef.current(why[result]), "error");
  }, [onResumePane]);
  /** 人が入れる RUNner の仕事（返事待ち・終わったばかり）。AI が作業中の物と、会話の AI が開いた依頼は入れない */
  const canEnterRun = (act: TerminalActivity) => act.source === "runner" && !act.chat && !!act.key && isGoalKey(act.key) && canEnter(act.status);
  /** 一覧の「ターミナルと RUNner」の欄（前はオフィスの社員に重ねて見せていた） */
  const activities = useMemo(() => Object.values(terminal).sort((a, b) => Number(a.source === "runner") - Number(b.source === "runner") || a.pane - b.pane), [terminal]);
  const directStop = !!selected && !!run && canStopDirect(run, selected);
  const requestStop = useCallback(() => void askStopJob({
    run: () => runRef.current, officeId: () => officeRef.current?.id, current: isRunCurrent,
    stop: () => dispatch({ t: "stop", at: Date.now() }),
  }, t("boss.stopConfirm")), [dispatch, t]);
  const stopByKey = active && !shortcutsBlocked && !leftOpen && !sideOpen && !editId && !unsaved && panel === "none" &&
    !!office && !!run?.busy && run.officeId === office.id && !run.approval && !run.permissions.length &&
    !needsRecoverySave(run) && !saveFailed.run && !saveFailed.offices &&
    (directStop || !office.staff.some((staff) => staff.id === selected && !staff.lead));
  const stopOnEscape = useCallback((event: KeyboardEvent, owner: Document) => {
    if (!stopByKey || !run) return;
    if (event.key !== "Escape" || event.defaultPrevented || event.repeat || event.isComposing ||
        event.keyCode === 229 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target !== owner.body && !(target instanceof Element && target.matches("[data-chat-composer] textarea"))) return;
    if (openOverlay(owner)) return;
    // 返事が届くたびに run は新しくなる。同じ物かではなく、いま止められるかで見る（描く前に届いた Esc を捨てない）。
    const now = runRef.current;
    if (handing.current || !now?.busy || now.officeId !== run.officeId || now.approval || now.permissions.length ||
        needsRecoverySave(now) || (directStop && selected && !canStopDirect(now, selected)) || !isRunCurrent(run.officeId)) return;
    event.preventDefault();
    requestStop();
  }, [stopByKey, run, requestStop, directStop, selected]);
  useEffect(() => {
    if (!stopByKey) return;
    const onEscape = (event: KeyboardEvent) => stopOnEscape(event, document);
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [stopByKey, stopOnEscape]);

  // 重ねて開いた右欄は Esc でも閉じる。ほかの画面（コマンドパレット・設定など）が受けた Esc では閉じない
  useEffect(() => {
    if (!sideOpen) return;
    const onKey = (e: KeyboardEvent) => {
      // 変換の取り消しの Esc では閉じない（IME）
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const target = e.target instanceof Node ? e.target : null;
      if (sideRef.current?.querySelector("dialog[open]")) return;
      if (target && target !== document.body && !sideRef.current?.contains(target)) return;
      e.preventDefault();
      closeSide();
    };
    if (!sideRef.current?.contains(document.activeElement)) {
      const close = Array.from(sideRef.current?.querySelectorAll<HTMLButtonElement>("[data-close-side]") ?? [])
        .find((button) => button.getClientRects().length);
      close?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sideOpen, closeSide]);

  const lead = office ? leadOf(office) : null;
  const selectedStaff: Staff | null = office && selected ? office.staff.find((s) => s.id === selected && s.id !== lead?.id) ?? null : null;
  const recipient = selectedStaff ?? lead;
  const popouts = useConversationWindows(office, recipient);
  const reloadTarget = useMemo(() => {
    if (!hydrated || !office || !recipient || !knownAgent(recipient.provider) || !isTauri()) return null;
    const label = agentName(office, recipient);
    return { token: JSON.stringify([office.id, office.createdAt, office.workspace, office.folderVisit, recipient.id, recipient.provider, label]), label };
  }, [hydrated, office, recipient]);
  useEffect(() => { onReloadTarget?.(reloadTarget); }, [onReloadTarget, reloadTarget]);
  const reloading = useRef(false);
  const restart = useCallback((member: Staff) => {
    const runner = runnerRef.current;
    if (!runner || !office || !run || !active || !isTauri() || reloading.current || !office.staff.includes(member) ||
        !knownAgent(member.provider) || conflicts.length || unsaved || saveFailed.run || saveFailed.offices) return false;
    const current = () => officeRef.current === office && runRef.current === run && runnerRef.current === runner &&
      !preparing.current && !handing.current && !removingWorktree() && canSeparate(run) && !needsRecoverySave(run) &&
      isRunCurrent(office.id) && sameConversations(loadOffices(), officesRef.current);
    if (!current()) return false;
    const agent = agentName(office, member);
    reloading.current = true;
    void askUser(t("reload.confirm", { agent })).then(async (yes) => {
      if (!yes) return;
      // 答えを待つ間に仕事が始まっていたら、起動し直さない。
      if (!current()) return showToast(t("reload.blocked", { agent }), "error");
      const status = await runner.reloadSession(office, run, member.id, current);
      if (officeRef.current !== office || runnerRef.current !== runner) return;
      showToast(t(`reload.${status}`, { agent }), status === "ready" ? "info" : "error");
    }).catch(() => {
      if (officeRef.current === office) showToast(t("reload.failed", { agent }), "error");
    }).finally(() => { reloading.current = false; });
    return true;
  }, [active, conflicts.length, office, run, saveFailed, t, unsaved]);
  useImperativeHandle(restartAgent, () => (token: string) =>
    !!(navigationEnabled && recipient && token === reloadTarget?.token && restart(recipient)),
  [navigationEnabled, recipient, reloadTarget, restart]);
  // 作業場所があるときだけ会話ごとのシェルを開く。指定のない主会話には通常のページを残す。
  useLayoutEffect(() => {
    onTerminalMember?.(office && recipient ? conversationTerminal(office, recipient) ?? (selectedStaff ? false : null) : null);
  }, [office, recipient, selectedStaff, onTerminalMember]);
  const addExcerpt = useCallback((text:string) => {
    if (!office || !recipient || officeRef.current !== office || !isRunCurrent(office.id) || handing.current || !shareable(text, 4000) ||
      !sameConversations(loadOffices(), officesRef.current) || initialDrafts.problem) return false;
    const key = draftKey(office, recipient);
    const before = draftsRef.current[key] ?? "";
    const next = quoteIntoDraft(before, text);
    if (!next || commandInput(before)) return false;
    draftsRef.current = { ...draftsRef.current, [key]: next };
    setDirectDrafts(draftsRef.current);
    return true;
  }, [office, recipient, initialDrafts.problem]);
  useImperativeHandle(quoteTerminal, (): QuoteTerminal => (owner, text) => {
    const actual = office && recipient && conversationTerminal(office, recipient);
    return !!actual && sameStaffTerminal(owner, actual) && currentStaffTerminal(owner, loadOffices()) && addExcerpt(text);
  }, [office, recipient, addExcerpt]);
  useImperativeHandle(addFileToChat, (): AddFileToChat => (owner, relative) => {
    const actual = office && recipient && conversationTerminal(office, recipient);
    const reference = asFileReference(relative);
    if (!active || !office || !recipient || !actual || !reference || officeRef.current !== office ||
        handing.current || preparing.current || !runRef.current || runRef.current.deviceMove ||
        needsRecoverySave(runRef.current) || !isRunCurrent(office.id) || initialDrafts.problem ||
        !sameStaffTerminal(owner, actual) || !currentStaffTerminal(owner, loadOffices()) ||
        !shareable(reference, 4000)) return false;
    const key = draftKey(office, recipient);
    const before = draftsRef.current[key] ?? "";
    const next = before + (before && !/\s$/.test(before) ? "\n" : "") + reference + " ";
    if (commandInput(before) || next.length > 4000) return false;
    draftsRef.current = { ...draftsRef.current, [key]: next };
    setDirectDrafts(draftsRef.current);
    return true;
  }, [active, office, recipient, initialDrafts.problem]);

  const recovering = !!run && needsRecoverySave(run);
  // 開き直せない会話の画面には、理由と消すボタンを出す。設定から消す案内は重ねない。
  const saveAlert = (saveFailed.run || saveFailed.offices) && !(recovering && fullRun === run);
  const restoreAlone = () => {
    if (!run || !office) return;
    if (runRef.current !== run || !isRunCurrent(run.officeId)) return void switchOffice(office.id, true);
    const ok = saveRun(run, true);
    setSaveFailed((cur) => ({ ...cur, run: !ok }));
    setFullRun(ok ? null : run);
    if (ok) setUnverifiedRun(null);
  };
  const canVisit = () => {
    const current = runRef.current;
    return canBrowse && !preparing.current && !handing.current && current &&
      current.officeId === officeRef.current?.id && isRunCurrent(current.officeId) && sameConversations(loadOffices(), officesRef.current);
  };
  const openReference = (link: string) => {
    const target = findChatReference(link, officesRef.current);
    if (!target || !canVisit() || (target.office.id !== officeRef.current?.id && !switchOffice(target.office.id))) {
      showToast(t("navigate.stale"), "error");
      return false;
    }
    setSelected(target.member.lead ? null : target.member.id);
    if (leftOpen) closeLeft();
    return true;
  };
  useImperativeHandle(chatAction, () => (action: ChatAction) => {
    if (!hydrated || !active || !office || !recipient || recovering || shortcutsBlocked || openOverlay(document) || officeRef.current !== office) return false;
    if (action === "copyReference") {
      copyReference(office, recipient, t);
      return true;
    }
    if (action === "branch") {
      if (!navigationEnabled || !canVisit() || !isTauri() || office.worktree || !office.workspace || terminalBusy.current || showingWeb) return false;
      setBranchSource(office);
      if (leftOpen) closeLeft();
      return true;
    }
    if (action === "nextAI" || action === "previousAI") {
      const target = adjacentAI(office, recipient, action);
      if (!target || !canVisit()) return false;
      setSelected(target.lead ? null : target.id);
      if (leftOpen) closeLeft();
      return true;
    }
    if (!canVisit()) return false;
    navigate(action);
    return true;
  });
  useImperativeHandle(chatJump, (): ChatJump => ({
    list: () => hydrated ? chatChoices(officesRef.current, officeRef.current?.id ?? null, runRef.current, sharedSettings, Date.now(), locale) : [],
    open: (id, staffId) => {
      // 作業中でも開ける。復旧中・保存できないとき・ほかの窓を開いているときは移らない。
      if (!hydrated || !active || !office || officeRef.current !== office || recovering || shortcutsBlocked || unsaved ||
          saveFailed.run || saveFailed.offices || creating || transferring || handing.current || preparing.current ||
          titleEdit || editId || panel !== "none" || openOverlay(document)) return false;
      if (staffId !== undefined) {
        const member = officesRef.current.find((o) => o.id === id)?.staff.find((s) => s.id === staffId);
        if (!member || !canVisit() || !visitOffice(id)) return false;
        setSelected(member.lead ? null : member.id);
        setPaired(null);
        if (here?.officeId === id) setWeb({ ...here, visible: false });
        setSideOpen(false);
        return true;
      }
      if (!officesRef.current.some((o) => o.id === id)) showToast(t("navigate.stale"), "error");
      // 移れないときの理由は、移る側が知らせる。
      else visitOffice(id);
      return true;
    },
  }));
  // この会話を手元で作り替えている途中。許可したスマホからの指示も受けない。
  const editing = !active || panel !== "none" || !!editId || !!unsaved || creating || transferring || recovering || !!titleEdit;
  // 上に窓が開いているあいだは、手元のキー操作と、この画面で確かめてから入れる操作を止める。
  const windowBlocked = editing || !!shortcutsBlocked || sideOpen || leftOpen;
  useLayoutEffect(() => bindOwner(() => {
    const current = runRef.current;
    if (!active || !hydrated || !office || !current || current.officeId !== office.id ||
        officeRef.current !== office || (!current.deviceMove && settingsRef.current.authMode !== "subscription")) return;
    // 送った直後に接続をやめても、手元の受け取り記録の確定と本人による保留解除は可能にする。
    const localCurrent = () => !handing.current && !preparing.current && !saveFailed.run && !saveFailed.offices &&
      !hasPendingStop(office.id) && !needsRecoverySave(current) && !!runnerRef.current && officeRef.current === office &&
      runRef.current === current && isRunCurrent(office.id);
    const usable = () => localCurrent() && loadSettings().authMode === "subscription";
    const reachable=()=>!editing && !current.deviceMove && usable();
    const safe=()=>!windowBlocked && reachable();
    const ready=panel==="none"&&!editId&&!unsaved&&!titleEdit&&!creating&&!transferring&&!queuedMove&&
      !saveFailed.run&&!saveFailed.offices&&!recovering&&mayTransfer(office,current);
    const intact=()=>
      !removingWorktree()&&!draftWarning.current&&!terminalBusy.current&&!hasPendingStop(office.id)&&
      officeRef.current===office&&isRunCurrent(office.id)&&sameConversations(loadOffices(),officesRef.current)&&
      settingsRef.current.authMode==="subscription"&&loadSettings().authMode==="subscription";
    const single=(opened?:readonly string[])=>opened?.filter(id=>id===office.id).length===1&&intact();
    const keep=(next:OfficeRun)=>{
      if(!saveRun(next))return false;
      runRef.current=next;
      setRun(next);
      return true;
    };
    const move:MoveControl={
      ready,
      hold:async marker=>{
        const runner=runnerRef.current;
        if(!runner||!ready||!usable()||!saveRun(current))return false;
        preparing.current=handing.current=true;
        setTransferring(true);
        try {
          await refreshProjectJobs();
          if(!await withRoutineTurn(ids=>single(ids)&&current===runRef.current&&noRelatedJobs(office.id)))return false;
          await runner.suspendForBranch();
          return await withRoutineTurn(ids=>{
            const latest=runRef.current;
            return !!latest&&single(ids)&&mayTransfer(office,latest)&&noRelatedJobs(office.id)&&
              JSON.stringify(latest.log)===JSON.stringify(current.log)&&keep({...latest,deviceMove:marker});
          });
        }finally{preparing.current=handing.current=false;setTransferring(false)}
      },
      settle:(receipt,received)=>{
        const marker=current.deviceMove;
        return !!marker&&marker.state==="pending"&&marker.receipt===receipt&&localCurrent()&&
          keep({...current,deviceMove:received?{...marker,state:"received"}:undefined});
      },
      accept:async (offer,grant,scope,valid)=>{
        if(!ready||!usable()||!valid()||office.worktree||!saveRun(current))return {saved:false};
        const key=offer.chat.key;
        const check=(opened?:readonly string[])=>{
          const archived=closedProjects();
          return !!archived&&current===runRef.current&&single(opened)&&valid()&&
            !officesRef.current.some(o=>o.importedKey===key)&&
            !archived.some(p=>p.conversations.some(o=>o.importedKey===key));
        };
        preparing.current=handing.current=true;
        setTransferring(true);
        let folder:string|undefined;
        try{
          if(!await withRoutineTurn(check))return {saved:false};
          const applied=offer.transfer.patch?await applyTransferredChanges(office,offer.transfer,grant,scope):undefined;
          folder=applied?.tree.path;
          if(applied&&!applied.applied)return {saved:false,folder};
          const result=receivedOffice(office,offer,applied?.tree);
          if(!result)return {saved:false,folder};
          const saved=await withRoutineTurn(ids=>{
            if(!check(ids)||!saveFork(office.id,loadOffices(),result.office,result.run))return false;
            const list=[...officesRef.current,result.office];
            officesRef.current=lastSaved.current=alreadySaved.current=list;
            setOffices(list);
            revealProject(projectRoot(result.office));
            return true;
          });
          return {saved,folder};
        }catch(error){
          console.warn("別の端末から届いた会話を保存できませんでした",error instanceof Error?error.name:"move");
          return {saved:false,folder};
        }finally{preparing.current=handing.current=false;setTransferring(false)}
      },
    };
    return { office, run: current, move,
      launch: (owner, jobs) => safe() ? launchRef.current?.create(owner,jobs) : undefined,
      get available() { return safe(); }, get reachable() { return reachable(); }, dispatch(input) {
      if (!reachable()) return false;
      dispatch(input);
      return true;
    }};
  }));
  // RUNner から見る・送る会話。どの画面・どの窓を開いていても、ここから読んで、そのまま受け取る。
  // PC の入力欄の書きかけと、いま見ている会話は動かさない。
  useLayoutEffect(() => bindDesk(() => hydrated && settingsRef.current.authMode === "subscription" ? deskSource({
    offices: () => officesRef.current,
    past: () => past ?? [],
    office: () => officeRef.current,
    run: () => runRef.current,
    runner: () => runnerRef.current,
    live: () => liveRef.current,
    settings: () => sharedSettings,
    routine: (id) => workerRef.current?.id === id,
    editing: () => panel === "company" || !!editId || !!unsaved || creating || transferring || recovering,
    moving: () => handing.current || preparing.current || creating || transferring,
    failed: () => saveFailed,
    publish: (list, added) => {
      lastSaved.current = alreadySaved.current = officesRef.current = list;
      setOffices(list);
      if (added) revealProject(projectRoot(added));
    },
    begin: (target, saved, input) => {
      const host = hostRef.current;
      return !!host && !!liveRef.current?.startForOwner(target, saved, input, host, () => new OfficeRunner(host),
        () => showToast(commonText("toolReview.settled", { title: target.name })));
    },
    assign: (target, current, { provider, choice }) => {
      const lead = target.staff.find((s) => s.lead);
      if (!lead || conflicts.length || removingWorktree()) return false;
      if (provider === lead.provider) {
        const saved = choice && saveConversationModel(target, current, officesRef.current, settingsRef.current, choice, lead.id);
        if (!saved) return false;
        officesRef.current = lastSaved.current = alreadySaved.current = saved.revised;
        officeRef.current = saved.next;
        setOffices(saved.revised);
        return true;
      }
      const result = switchProvider(target, lead, provider, undefined, settingsRef.current, choice && { choice, keep: true });
      if (!result || !updateOffice(result.next, target)) return false;
      runnerRef.current?.restartStaff(target.id, lead.id);
      setDraftModels((prev) => ({ ...prev, [modelKey(target, lead)]: null, [result.key]: result.picked }));
      return true;
    },
  }) : undefined));
  if (!hydrated) return <div className="absolute inset-0 bg-white" />;

  const reviewKey = office ? reviewPlace(office) : "";
  const gitSections = { pulls: sharedSettings.chatHidePulls !== true, issues: sharedSettings.chatHideIssues !== true };
  const rewind = office && run ? rewindActions({
    office, run, locale, enabled: navigationEnabled,
    current: () => ({
      office: officeRef.current, run: runRef.current, runner: runnerRef.current,
      text: draftsRef.current[draftKey(office)] ?? "", terminal: terminalBusy.current,
    }),
    begin: () => {
      if (handing.current || preparing.current || removingWorktree()) throw new Error("CHECKPOINT_BUSY");
      handing.current = preparing.current = true;
      setTransferring(true);
    },
    end: () => {
      handing.current = preparing.current = false;
      setTransferring(false);
    },
    sameAuth: () => loadSettings().authMode === settingsRef.current.authMode,
    publish: (next) => { runRef.current = next; setRun(next); },
  }) : undefined;
  const modelId = office && recipient ? modelKey(office, recipient) : "";
  const picked = draftModels[modelId] ?? null;
  const setPicked = (value: ModelChoice | null) => setDraftModels((prev) => ({ ...prev, [modelId]: value }));
  const onProvider = office && recipient && run && navigationEnabled && !conflicts.length &&
    (!run.limitWait || !!run.limitWait.claimedAt) ? async (provider: Provider, quote?: string, history?: string, entry?: CliEntry, selection?: ProviderSelection, previousName?: string) => {
    const switching = entry !== undefined || recipient.cliProfile !== undefined;
    if (!knownAgent(provider) || (provider === recipient.provider && entry?.id === recipient.cliProfile) ||
        (switching && (quote !== undefined || history !== undefined))) return;
    const single = (ids?: readonly string[]) => ids?.filter(id => id === office.id).length === 1;
    if (!await withRoutineTurn(single).catch(() => false)) return "windows" as const;
    if (entry) {
      if (entry.provider !== provider || settingsRef.current.authMode !== "subscription" ||
          (provider === "codex" && settingsRef.current.codexWsl !== undefined))
        return showToast(t("profile.mode"), "error");
      try {
        const list = availableCliEntries(await cliProfiles({action:"check",provider:entry.provider,id:entry.id}));
        if (!list.some(p => p.id === entry.id && p.provider === entry.provider && p.name === entry.name && p.custom === entry.custom && p.billing === entry.billing))
          return showToast(t("profile.unavailable"), "error");
      } catch (err) {
        if (String(err).endsWith("CLI_PROFILE_CANCEL")) return;
        return showToast(t(entry.billing ? "profile.googleKey" : String(err).endsWith("CLI_PROFILE_LOGIN") ? "picker.login" : "profile.unavailable"), "error");
      }
    }
    try {
      const draftId = draftKey(office, recipient);
      const quoted = history ?? (quote ? t("model.quotedReply") + "\n" + quote.replace(/^/gm, "> ") + "\n\n" : "");
      const prompt = providerChangeText(office, recipient, provider, entry, t, previousName, selection);
      if (officeRef.current !== office || runRef.current !== run || !await askUser(prompt +
          (entry?.billing ? "\n" + t("profile.attended") : "") + (switching ? "\n" + t("profile.switch") : quoted ? "\n" + t("model.includeQuote") : ""))) return;
      return await withRoutineTurn((ids) => {
        if (!single(ids)) return "windows" as const;
        if (history && (quote || !history.trim() || draftsRef.current[draftId] || historyDraft(office,run,recipient,provider,localeRef.current) !== history))
          return showToast(t("model.notSaved"), "error");
        if (quote && (quoted.length > 4000 || draftsRef.current[draftId] || providerQuote(office, run, recipient) !== quote))
          return showToast(t("model.notSaved"), "error");
        const result = switchProvider(office, recipient, provider, entry?.id, settingsRef.current, selection);
        if (!result || handing.current || preparing.current || removingWorktree() || runRef.current !== run ||
            officeRef.current !== office || draftModelsRef.current[modelId] !== draftModels[modelId] ||
            settingsRef.current.authMode !== settings.authMode || settingsRef.current.codexWsl !== settings.codexWsl ||
            !canSeparate(run) || !updateOffice(result.next, office)) {
          return showToast(t("model.notSaved"), "error");
        }
        if (quoted) setDirectDrafts(prev => prev[draftId] ? prev : { ...prev, [draftId]: quoted });
        runnerRef.current?.restartStaff(office.id, recipient.id);
        setDraftModels(prev => ({ ...prev, [modelId]: null, [result.key]: result.picked }));
        return true;
      });
    } catch (error) {
      console.warn("会話の AI を保存できませんでした", error);
      showToast(t("model.notSaved"), "error");
    }
  } : undefined;
  const onKeepModel: KeepModel | undefined = office && recipient && run && navigationEnabled && !conflicts.length
    ? (model) => withRoutineTurn((ids) => {
        // 別窓・割り当て・下書きが変わったら、別の相手に以前の指定を保存しない。
        if (ids?.filter((id) => id === office.id).length !== 1) return "windows" as const;
        const saved = !handing.current && !preparing.current && !removingWorktree() &&
          officeRef.current === office && runRef.current === run && draftModelsRef.current[modelId] === draftModels[modelId] &&
          saveConversationModel(office, run, officesRef.current, settingsRef.current, model, recipient.id);
        if (!saved) return false;
        officesRef.current = lastSaved.current = alreadySaved.current = saved.revised;
        officeRef.current = saved.next;
        setOffices(saved.revised);
        setDraftModels((prev) => prev[modelId] === draftModels[modelId] ? { ...prev, [modelId]: null } : prev);
        return true;
      }) : undefined;
  const sendLater = !!(office && run && recipient?.lead && mayWaitForFiles(office,run));
  const attachToReply = !!(office && run && recipient?.lead && fileAnswer(office,run));
  const attach = office && recipient && (navigationEnabled || (canBrowse && (sendLater || attachToReply))) &&
    (recipient.provider === "codex" || settings.authMode === "subscription")
    ? (text: string, files: readonly Attachment[], pick?: TurnPick) => {
        if (handing.current || preparing.current || removingWorktree() || officeRef.current !== office ||
            runRef.current !== run || !runnerRef.current) return false;
        if (sendLater) return !pick && runnerRef.current.queueAttached(text,recipient.id,files);
        // 取りまとめ役への添付は、画面が表示していた質問の答えとして渡す（番号が無いと、仕事が2件以上の会話では新しい指示になる）
        return runnerRef.current.sendAttached(text, recipient.id, files, pick, attachAskId(run, !!recipient.lead));
      } : undefined;
  const a = settings.appearance;
  const appendGitHubDraft = (text: string, keepReview=false) => {
    if (!office || handing.current || officeRef.current !== office) return false;
    const key = draftKey(office);
    const current = draftsRef.current[key] ?? "";
    const next = current ? current + "\n\n" + text : text;
    if (commandInput(current) || !canCopyInstruction(next)) return false;
    setDirectDrafts((prev) => ({ ...prev, [key]: next }));
    draftChangedOutside(office.id);
    setSelected(null);
    if (sideOpen && !keepReview) closeSide();
    if (leftOpen) closeLeft();
    showToast(t("github.appended"));
    return true;
  };
  const standard = isStandardChat(a);
  const editStaff: Staff | null = office && editId ? office.staff.find((s) => s.id === editId) ?? null : null;

  const openWorkspace = (button: HTMLButtonElement, target: import("@/lib/office/side-tabs").SideTab = "changes", jump?: "scripts" | "repositories") => {
    const from = popouts.manager.snapshot().find((item) => item.chat.ownerDocument === button.ownerDocument);
    if (from) {
      if (from.key !== popouts.current) return;
      void popouts.manager.bringBack(from, false).catch((error) => {
        console.warn("元の窓に移れませんでした", error);
        showToast(t("pop.error"), "error");
      });
    }
    sideOpener.current = layout.room ? null : button;
    showSide();
    const tab = target === "changes" ? changesTab.current : sideRef.current?.querySelector<HTMLButtonElement>('[data-side-tab="'+target+'"]');
    if (!tab || tab.closest(".hidden, [hidden]")) {
      // 資料やメモは閉じない。狭い画面では開いている資料を手前に出す。
      const review = sideRef.current?.querySelector(".unicrew-review");
      const note = review?.querySelector("textarea");
      showToast(t(note ? "workspaceStrip.memo" : "workspaceStrip.review"));
      requestAnimationFrame(() => {
        if (!review?.isConnected) return;
        const back = Array.from(review.querySelectorAll<HTMLButtonElement>("button:enabled"))
          .find((item) => item.getClientRects().length);
        (note ?? back)?.focus();
      });
      return;
    }
    tab.click();
    requestAnimationFrame(() => {
      if (!tab.isConnected || !sideRef.current?.contains(tab) || officeRef.current !== office) return;
      const selector = jump === "scripts" ? "[data-project-actions] button:enabled" :
        jump === "repositories" ? "[data-repository-selection] select, [data-detail-repos] button:enabled" : "";
      const dest = selector && sideRef.current.querySelector<HTMLElement>(selector);
      (dest || tab).focus();
    });
  };
  const chat = !office || !run || recovering ? null : selectedStaff ? (
    <StaffThread stopping={stopping} onStop={directStop ? requestStop : undefined} stopKey={stopByKey}
      onTask={async (action, taskId) => {
        const row = lastDelegation(run, selectedStaff.id);
        if (!row || row.id !== taskId || !await askUser(t(action === "task_stop" ? "task.stopConfirm" : "task.resumeConfirm",
            { name: agentName(office, selectedStaff), text: row.text }))) return;
        if (handing.current || officeRef.current?.id !== office.id || !runnerRef.current?.controlTask(office.id, taskId, action)) {
          showToast(t("task.unavailable"), "error");
        }
      }}
      onTerminal={openMemberTerminal}
      onOpenWorkspace={openWorkspace}
      onAttach={attach}
      ctrlEnter={settings.ctrlEnterToSend}
      key={draftKey(office, selectedStaff)}
      draft={directDrafts[draftKey(office, selectedStaff)] ?? ""}
      setDraft={(value) => setDirectDrafts((prev) => ({ ...prev, [draftKey(office, selectedStaff)]: value }))}
      onOrganize={async (choice) => {
        const before = run.staff[selectedStaff.id]?.placement?.mode;
        const prompt = movePrompt(settings, [before], choice);
        if (prompt && !await askUser(commonText(`check.${prompt}`, {names:agentName(office,selectedStaff)}))) return;
        if (officeRef.current !== office || runRef.current !== run || handing.current) return;
        dispatch({ t: "organize", staffId: selectedStaff.id, choice, reminders: settings.chatReminders, at: Date.now() });
      }}
      settings={settings} picked={picked} setPicked={setPicked} onKeepModel={onKeepModel} onProvider={onProvider} onPrepareAi={onPrepareAi}
      onDirect={(text, pick) => {
        const current = officeRef.current;
        const state = runRef.current;
        if (hasPendingStop(office.id) || handing.current || !runnerRef.current || current !== office || state !== run || !canDirect(state, current, selectedStaff.id)) return false;
        if (!isRunCurrent(office.id)) {
          showToast(t("limit.stale"), "error");
          return false;
        }
        if (loadSettings().authMode !== settings.authMode) {
          showToast(t("limit.authChanged"), "error");
          return false;
        }
        if (pick) {
          if (runnerRef.current.sendInModel(text, pick, undefined, undefined, selectedStaff.id)) return true;
          showToast(t("limit.modelChanged"), "error");
          return false;
        }
        dispatch({ t: "direct", staffId: selectedStaff.id, text, at: Date.now() });
        return true;
      }}
      office={office}
      run={run}
      staff={selectedStaff}
      onEdit={() => setEditId(selectedStaff.id)}
      onBackToLead={() => setSelected(null)}
    />
  ) : (
    <BossDesk stopping={stopping}
      projectReview={<>
        {proposal && proposal.source.id === office.id && projectEnabled(settings) &&
          <ProjectReview key={proposal.source.id + ":" + proposal.action} closeProject={closeProject} offices={offices} offer={proposal} ready={navigationEnabled} accept={acceptProject} cancel={dismissProject} />}
        {mcpOffer && mcpOffer.source.id === office.id && mcpEnabled(settings) &&
          <McpReview key={mcpOfferKey(mcpOffer)} offer={mcpOffer} save={saveMcp} cancel={dismissMcp} />}
      </>}
      edits={deskEdits}
      active={active}
      onAttach={attach}
      onKeepModel={onKeepModel} onProvider={onProvider}
      rewind={rewind}
      settings={settings}
      picked={picked}
      setPicked={setPicked}
      key={office.id}
      ctrlEnter={settings.ctrlEnterToSend}
      fill
      office={office}
      run={run}
      theme={theme}
      text={directDrafts[draftKey(office)] ?? ""}
      setText={(text) => setDirectDrafts((prev) => ({ ...prev, [draftKey(office)]: text }))}
      canSteer={runnerRef.current?.canSteer() ?? false}
      onSteer={(text) => officeRef.current?.id === office.id && !!runnerRef.current?.steer(text)}
      onRevise={dispatch}
      onContinueAfterClose={() => !!run.continuation && !handing.current && !preparing.current && !removingWorktree() &&
        officeRef.current === office && runRef.current === run && !!runnerRef.current?.continueAfterClose(run.continuation)}
      onPaused={(item, send) => !handing.current && !preparing.current && !removingWorktree() &&
        officeRef.current === office && runRef.current === run && !!runnerRef.current?.pausedRequest(item,send)}
      onCancelFiles={(item) => !handing.current && !preparing.current && officeRef.current === office &&
        !!runnerRef.current?.cancelFiles(item)}
      onShorten={navigationEnabled && canFork(office, run) ? (shortReply) => branchConversation({ shortReply }) : undefined}
      onFork={navigationEnabled && canFork(office, run) ? (messageId) => branchConversation({ messageId }) : undefined}
      onReturnReply={origin && canFork(office,run) ? returnReply : undefined}
      onSide={navigationEnabled && canFork(office, run) && rewind?.ready
        ? (original, draft) => branchConversation({ original, draft }) : undefined}
      onSend={(text, pick, planning) => {
        const current = runRef.current;
        if (hasPendingStop(office.id) || handing.current || !current || !runnerRef.current || current.officeId !== office.id || !canTakeInstruction(current, office)) return false;
        if (!isRunCurrent(office.id) || officeRef.current !== office) return "stale";
        if (loadSettings().authMode !== settingsRef.current.authMode) return "authChanged";
        if (planning) return runnerRef.current.sendPlan(text, pick) || "stale";
        // 画面が表示していた質問の番号を添える（渡すかは、エンジンが番号と仕事の版で決める。表示が替わっていれば渡さずに残す）。
        // 書き始めたあとに表示している質問が替わったときの照合は、入力欄の部品（BossDesk）が送る前に行う
        const runner = runnerRef.current;
        return sendFromBox(run, runRef.current ?? run, text, pick, {
          inModel: (body, chosen, askId) => runner.sendInModel(body, chosen, undefined, undefined, undefined, false, askId),
          answer: (body, askId) => runner.sendAnswer(body, askId),
          instruction: (body) => dispatch({ t: "boss", text: body, at: Date.now() }),
        });
      }}
      onApprove={(ok, comment, approvalId) => { if (!handing.current) runnerRef.current?.answerApproval(approvalId, ok, comment); }}
      onCancelJob={(jobId) => { if (!handing.current && officeRef.current === office) runnerRef.current?.cancelJob(jobId); }}
      onResendAsk={(askId) => !handing.current && officeRef.current === office && !!runnerRef.current?.resendAsk(askId)}
      onDismissAsk={(askId) => !handing.current && officeRef.current === office && !!runnerRef.current?.dismissAsk(askId)}
      onPermission={(askId, allow, note) => dispatch({ t: "permission", askId, allow, note, at: Date.now() })}
      onAnswerProvider={(askId,picks) => dispatch({ t:"provider_answer", askId, picks, at:Date.now() })}
      sharingStatus={toolReview.sharing}
      onGoal={navigationEnabled ? change=>!!runnerRef.current?.goal(office,run,change) : undefined}
      onCompact={navigationEnabled ? (until) => !!runnerRef.current?.compact(office,run,until) : undefined}
      onStop={requestStop} stopKey={stopByKey}
      onPrepareAi={onPrepareAi}
      onOpenFile={openFile}
      onPickWorkspace={pickFolder}
      onOpenWorkspace={openWorkspace}
    />
  );

  return (
    <AppSessions.Provider value={screens}>
    <WebLinks.Provider value={(input, click, pull) =>
      visitLink(input, click, pull, settings, supported === true && active && !!activeId, browse)}>
    <FileLinks.Provider value={fileLinks}>
    {toolReview.view}
    {previewTabs.view}
    <WindowHost manager={popouts.manager} offices={offices} current={popouts.current}
      standard={standard} width={chatWidth(sharedSettings.chatWidth)} contrast={a?.contrast === "high"}
      options={sharedSettings} stopOnEscape={stopOnEscape}
      liveJob={run ? { officeId: run.officeId, job: currentJobTitle(run) } : null}
      blocked={windowBlocked} canSwitch={canBrowse} drafts={directDrafts}
      edit={(key, value) => {
        const target = resolveConversationWindow(key, officesRef.current);
        if (windowBlocked || !target) return;
        const id = draftKey(target.office, target.member);
        setDirectDrafts((current) => ({ ...current, [id]: value }));
      }}
      activate={(key) => {
        const target = resolveConversationWindow(key, officesRef.current);
        if (windowBlocked || !canBrowse || !target || handing.current || preparing.current ||
            !runRef.current || document.querySelector("dialog[open]")) return false;
        if (target.office !== officeRef.current && !switchOffice(target.office.id)) return false;
        setSelected(target.member.lead ? null : target.member.id);
        return true;
      }}>
      {chat}
    </WindowHost>
    <div inert={transferring} className="flex h-full min-h-0 flex-col"
      data-quit-draft={Object.values(directDrafts).some(Boolean) || !!deskEdits.editing || !!deskEdits.rejectText || !!Object.keys(reviewMemos).length || undefined}
      data-quit-edits={!!unsaved || saveFailed.offices || saveFailed.run || recovering || undefined}
      data-quit-saving={transferring || undefined}
      data-quit-work={!!stops.length || !!liveCount || !!run?.busy || !!run?.approval || !!run?.permissions.length || !!background || !!queuedMove || undefined}>
      <ChatAnnouncements active={active && !recovering && !transferring}
        blocked={!!shortcutsBlocked || panel !== "none" || !!editId || sideOpen || leftOpen || !!unsaved || creating}
        office={office} run={run} direct={selectedStaff} locale={locale} settings={settings} />
      {office && run && run.officeId === office.id && !recovering && (run.limitWait || run.limits?.length) ?
        <LimitWaitBar key={office.id} office={office} run={run} auth={settings.authMode}
          enabled={resumeEnabled} edit={editLimitWait} deliver={deliverAfterLimit} /> : null}
      {afterRequest.view}
      {queuedMove && queuedMove.id === office?.id && <div ref={windowRow} className="flex shrink-0 items-center gap-3 border-b bg-indigo-50 px-4 py-2 text-xs text-indigo-950">
        <span role="status" className="min-w-0 flex-1 break-all">{t("transfer.queued", {
          folder: queuedMove.from === queuedMove.pair.workspace ? queuedMove.pair.source : queuedMove.pair.workspace,
        })}</span>
        <button className="shrink-0 font-bold underline" type="button" onClick={() => setQueuedMove(null)}>{t("transfer.cancelQueue")}</button>
      </div>}
      {background && <div ref={windowRow} className="flex shrink-0 items-center gap-3 border-b bg-indigo-50 px-4 py-2 text-xs text-indigo-950">
        <span role="status" className="min-w-0 flex-1 truncate">
          {t(background.waiting ? "background.waiting" : "background.running", { label: background.label, name: background.name })}
        </span>
        <button type="button" className="shrink-0 font-bold underline" onClick={() => visitOffice(background.id)}>{t("background.open")}</button>
        <button type="button" className="shrink-0 underline" onClick={() => workerRef.current?.stop()}>{t("background.stop")}</button>
      </div>}
    <div ref={root} className="crew-shell relative flex min-h-0 w-full flex-1 overflow-hidden" data-measuring={measured ? undefined : ""} data-companies={offices.length > 1}
      data-chat-width={chatWidth(sharedSettings.chatWidth)}
      data-crew-default={standard} data-high-contrast={a?.contrast === "high"} data-left={layout.left} data-left-floats={layout.leftFloats}>
      {office && run ? (
        <>
          {(sideOpen || leftOpen) && <div aria-hidden className="crew-shade" onClick={sideOpen ? closeSide : closeLeft} />}
          <CrewList
            navigation={navigation}
            visible={layout.left}
            onScreen={active && layout.left}
            inactive={sideOpen}
            onCollapse={toggleLeft}
            onNew={canBrowse ? startChat : undefined}
            projectActions={projectActions}
            spent={settings.usageSpent}
            listSettings={sharedSettings}
            directIdleDays={settings.chatIdleDays}
            key={office.id}
            office={office}
            offices={offices}
            run={run}
            selected={selectedStaff?.id ?? null}
            runGoals={runGoals}
            activities={activities}
            canEnterRun={canEnterRun}
            onEnterRun={(key) => void enterRun(key)}
            onSelect={(id) => { setSelected(id); setEditId(null); if (leftOpen) closeLeft(); }}
            readOnly={recovering || stopping || !!run.deviceMove}
            onSwitchOffice={visitOffice}
            draftIds={draftIds}
            onDeleteConversation={(target, next) => void deleteFromList(target, next)}
            onDeleteMany={deleteMany}
            onRenameConversation={renameFromList}
            trail={trail}
            onNavigate={canBrowse ? navigate : undefined}
            listKeys={settled && !stopping && panel === "none"}
            onReference={canBrowse ? openReference : undefined}
            onEditCompany={() => { setEditId(null); setPanel("company"); }}
            onEditStaff={(id) => { setPanel("none"); setEditId(id); }}
            onAddStaff={() => {
              if (!runRef.current || !canSeparate(runRef.current)) return showToast(t("staff.busyNote"));
              const s = newStaff(office, office.departments[0]?.id ?? "");
              if (!updateOffice({ ...office, staff: [...office.staff, s], updatedAt: Date.now() })) return;
              setSelected(s.id);
              setEditId(s.id);
            }}
            onOpenRun={() => void openExternal(RUN_SITE_URL).catch(() => {})}
          />
          {recovering ? <main data-key-region="office" inert={leftOpen} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-sm">
            {!layout.left && <ChatButton ref={leftOpener} onClick={toggleLeft} label={t("crew.listTitle")} aria-expanded={false}>
              <PanelLeftOpen size={16} aria-hidden />
            </ChatButton>}
            {fullRun === run ? <>
              <p role="alert" className="max-w-prose">{t("office.fullReopen")}</p>
              <button type="button" className="rounded border px-3 py-2"
                onClick={unverifiedRun === run ? restoreAlone : () => setSaveTick((n) => n + 1)}>{t("office.retrySave")}</button>
              <button type="button" className="rounded border px-3 py-2" onClick={async () => {
                if (await askUser(t("company.deleteConfirm", { name: office.name }))) void releaseOffice(true);
              }}>{t("company.delete")}</button>
            </> : unverifiedRun === run ? <>
              <p role="status">{t("office.cannotCheckWindow")}</p>
              <button type="button" className="rounded border px-3 py-2" onClick={restoreAlone}>{t("office.restoreAlone")}</button>
            </> : <p role="status">{t("office.checkOtherWindow")}</p>}
            {fullRun !== run && <button type="button" className="rounded border px-3 py-2" onClick={() => switchOffice(office.id, true)}>{t("office.readAgain")}</button>}
          </main> : run.deviceMove ? <main data-key-region="office" inert={leftOpen} className="flex min-w-0 flex-1 flex-col">
            <MovedConversation key={run.deviceMove.receipt} office={office} run={run} create={()=>startChat(projectRoot(office)??undefined)}
              side={!layout.left&&<ChatButton ref={leftOpener} onClick={toggleLeft} label={t("crew.listTitle")} aria-expanded={false}>
                <PanelLeftOpen size={16} aria-hidden />
              </ChatButton>}/>
          </main> : <>
          {(gitSections.pulls || gitSections.issues) && <>
            <GitHubInbox office={office} offices={offices} sections={gitSections} entryRef={inboxEntry}
              onDetail={section => githubEntry.current?.(section)} />
            <GitHubPanel key={reviewKey} office={office} styleSettings={settings} onDraft={appendGitHubDraft} entryRef={githubEntry}
              onVisit={id => canBrowse && officeRef.current === office && visitOffice(id)}
              writing={settings.prWriting === true} guide={settings.reviewGuide === true} sections={gitSections} />
          </>}
          <main data-key-region="office" className="crew-main flex min-w-0 flex-1 flex-col" inert={leftOpen || sideOpen}>
            <ChatHeader onPopOut={isTauri() ? popouts.open : undefined} browser={supported ? { showing: showingWeb, toggle: toggleWeb } : undefined} office={office} recipient={recipient} run={run} navigation={navigation} left={layout.left}
              details={<ThreadDetails visit={canBrowse ? visitOffice : undefined} key={reviewKey} office={office} offices={offices} run={run} member={recipient}
                settings={settings} navigation={navigation} automation={navigation?.onRoutines}
                openGit={section => inboxEntry.current?.(section)} openTab={openWorkspace} />}
              right={!showingWeb && layout.right} toggleLeft={toggleLeft} sideRef={sideToggleRef} leftRef={leftOpener} slot={setHeaderSlot}
              toggleSide={() => {
                sideOpener.current = null;
                if (layout.right && here?.visible === undefined) closeSide();
                else showSide();
              }} />
            {!isTauri() ? <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-[12px] font-semibold text-amber-900">{t("demo.note")}</div> : null}
            {!showingWeb && <PendingRecording />}
            {stopping && <div className="max-h-[28%] shrink-0 overflow-auto px-3 py-2 text-sm" role="status" data-quit-saving>
              {stops.filter((item) => item.officeId === office.id).map((item) => {
                const canForce = item.phase === "slow" || item.phase === "failed";
                return <div key={item.staffId} className="flex flex-wrap items-center justify-center gap-2 py-1">
                  <span>{t(canForce ? "stop.unconfirmed" : "stop.wait", { agent: item.name })}</span>
                  {canForce && <button type="button" className="rounded-lg border border-current px-3 py-1 font-bold"
                    aria-label={t("stop.target", { agent: item.name })} onClick={async () => {
                      if (await askUser(t("stop.confirm", { agent: item.name })) && officeRef.current?.id === item.officeId) forceStop(item);
                    }}>{t("stop.force")}</button>}
                </div>;
              })}
            </div>}
            <HeaderSlot.Provider value={headerSlot}>
            {selectedStaff ? chat : (
              <ConversationPair key={office.id} office={office} list={offices}
                initial={paired?.id === office.id ? paired.other : settings.sideView === "alone" ? "" : undefined}
                onSelect={(other) => setPaired({ id: office.id, other })}
                open={canBrowse ? (id) => {
                  if (officeRef.current !== office || runRef.current !== run || !isRunCurrent(office.id) ||
                      !sameConversations(loadOffices(), officesRef.current)) return showToast(t("limit.stale"), "error");
                  if (switchOffice(id)) setPaired({ id, other: office.id });
                } : undefined}
                onQuote={(value) => {
                  const key = draftKey(office);
                  const draft = draftsRef.current[key] ?? "";
                  const next = quoteIntoDraft(draft, value);
                  if (!next || commandInput(draft) || handing.current || officeRef.current !== office) {
                    showToast(t("pair.noQuote"), "error");
                    return false;
                  }
                  setDirectDrafts((prev) => ({ ...prev, [key]: next }));
                  return true;
                }}>
                {chat}
              </ConversationPair>
            )}
            </HeaderSlot.Provider>
          </main>
          <aside ref={sideRef} data-terminal-beside={!!terminalBeside} data-closed={!layout.right}
            data-overlay={sideOpen} data-web={showingWeb} className="unicrew-side"
            aria-label={showingWeb ? commonText("web.title") : t("crew.sideOpen")}>
            {showingWeb && <RightPaneDivider kind="web" saved={settings.rightPaneWidths?.web} />}
            {here && <BrowserPane project={projectRoot(office)} folder={office.workspace} settings={settings} visit={here.visit} onClose={finishWeb}
              onReview={previewTabs.openPersonal}
              quote={recipient && !unsaved && !transferring ? { key:modelKey(office,recipient), add:addExcerpt } : undefined}
              active={active && showingWeb && !shortcutsBlocked && !leftOpen && !transferring &&
                panel === "none" && !editId && !unsaved && !creating} />}
            {!showingWeb && sideOpen && <div className="crew-side-close" ref={windowRow}>
              <ChatButton label={t("crew.sideClose")} data-close-side="" onClick={closeSide}>
                <X size={16} aria-hidden />
              </ChatButton>
            </div>}
            <div className="crew-side-body flex min-h-0">
            <OfficeSide
              key={office.id}
              changesTab={changesTab}
              threadNavigation={{
                offices, active: showThreads, remember: next => {
                  if (showThreads !== next) keepSideVisible();
                  setShowThreads(next);
                },
                open: readyToNavigate && !stopping && !run.deviceMove && panel === "none" && trail.ids[trail.index] === activeId
                  ? (target, member) => {
                    if (handing.current || preparing.current || officeRef.current !== office || runRef.current !== run ||
                        !officesRef.current.includes(target) || !isRunCurrent(office.id) ||
                        !sameConversations(loadOffices(), officesRef.current)) {
                      showToast(t("navigate.stale"), "error");
                      return;
                    }
                    if (target === office) {
                      if (member && !office.staff.some(s => s.id === member && !s.lead)) return;
                      setSelected(member ?? null);
                      setEditId(null);
                    } else if (member || !visitOffice(target.id)) return;
                    if (sideOpen) closeSide();
                    else requestAnimationFrame(() => {
                      if (officeRef.current === target && document.activeElement === document.body) {
                        sideRef.current?.querySelector<HTMLButtonElement>('.crew-related [aria-current="page"]')?.focus({preventScroll:true});
                      }
                    });
                  } : undefined,
              }}
              shown={layout.right && !showingWeb}
              direct={selectedStaff}
              onDockTerminal={onDockTerminal}
              reviewKey={reviewKey}
              memo={reviewMemos[reviewKey]}
              earlierMemos={Object.entries(reviewMemos).filter(([key, value]) =>
                value.officeId === office.id && key !== reviewKey)}
              onForget={(key) => setReviewMemos((all) => {
                if (key === reviewKey || all[key]?.officeId !== office.id) return all;
                const next = { ...all };
                delete next[key];
                return next;
              })}
              onMemo={(value) => setReviewMemos((all) => {
                const next = { ...all };
                if (value) next[reviewKey] = { ...value, officeId: office.id };
                else delete next[reviewKey];
                return next;
              })}
              onAutomatic={() => { if (!layout.right) showSide(); }}
              autoAllowed={active && !showingWeb && (layout.right || sideRoom) && !terminalBeside && !shortcutsBlocked && !leftOpen && panel === "none" && !editId && !unsaved}
              fill
              office={office}
              run={run}
              theme={theme}
              onOpenFile={openFile}
              creating={creating || !!unsaved || !!queuedMove}
              settings={settings}
              onHandoff={handoff}
              onBranch={changeBranch}
              onDraft={appendGitHubDraft}
              comparison={office.workspace && !office.worktree && isTauri() && !office.legacy && !run.deviceMove ?
                <CompareWork key={JSON.stringify([office.id,office.createdAt,office.workspace,office.folderVisit])}
                  source={office} members={offices} settings={settings} start={startComparison}
                  blocked={creating || !canSeparate(run) || !!unsaved || !!queuedMove || liveCount >= 3}
                  room={Math.max(0,4-liveCount)} open={id=>!!switchOffice(id)} append={text=>appendGitHubDraft(text,true)} /> : undefined}
              onSeparate={(name, options, reviewSetup, move) => void separate(office, name, options, reviewSetup, move)}
              onReveal={(file) => void revealInFileManager(absPath(file, office.workspace)).catch(() => {})}
              onOpenStaff={(id) => {
                if (handing.current || officeRef.current !== office || !office.staff.some((s) => s.id === id && !s.lead)) return;
                setSelected(id);
                setEditId(null);
                if (sideOpen) closeSide();
              }}
              onInquiry={(text) => {
                const live = runRef.current;
                if (handing.current || !runnerRef.current || officeRef.current !== office || live !== run ||
                    !isRunCurrent(office.id)) {
                  showToast(t("limit.stale"), "error");
                  return false;
                }
                if (!canTakeInstruction(live, office)) {
                  showToast(t(needsFileCheck(live) ? "rewind.uncertain" : "boss.queueFull"), "error");
                  return false;
                }
                dispatch({ t: "inquiry", text, at: Date.now() });
                return true;
              }}
            />
            </div>
          </aside>
          </>}

          {editStaff ? (
            <StaffPanel
              office={office}
              run={run}
              staff={editStaff}
              onReload={() => {
                if (!restart(editStaff)) showToast(t("reload.blocked", { agent: agentName(office, editStaff) }), "error");
              }}
              onSave={(next) => {
                if (!runRef.current || !canSeparate(runRef.current)) return;
                // 次の依頼で新しい指定を使う。起動し直すかどうかは runner の planSend が決める。
                const switched = editStaff.cliProfile !== next.cliProfile;
                const saved = updateOffice({ ...office, ...(switched && {autoLevel:"ask" as const,autoMode:false}),
                  staff: office.staff.map((s) => (s.id === next.id ? next : s)), updatedAt: Date.now() }, office);
                if (saved && switched) {
                  runnerRef.current?.restartStaff(office.id, next.id);
                  if (recipient?.id === next.id) setPicked(null);
                }
                return saved;
              }}
              onDelete={(id) => {
                if (!runRef.current || !canSeparate(runRef.current)) return;
                if (!updateOffice({ ...office, staff: office.staff.filter((s) => s.id !== id), updatedAt: Date.now() }, office)) return showToast(t("staff.keep"), "error");
                runnerRef.current?.restartStaff(office.id, id);
                // その人の報告を待っていたら、待つのをやめて先へ進める
                dispatch({ t: "sync", at: Date.now() });
                setSelected(null);
                setEditId(null);
              }}
              onClose={() => setEditId(null)}
            />
          ) : null}
          {panel === "company" && !editStaff ? (
            <CompanyPanel
              office={office}
              canMove={!creating && canSeparate(run)}
              onTitle={canEditTitle ? () => { if (!beginTitle()) showToast(t("staff.keep"), "error"); } : undefined}
              onChange={changeOffice}
              onOpenAutomation={onOpenAutomation}
              onAddStaff={(deptId) => {
                if (!runRef.current || !canSeparate(runRef.current)) return showToast(t("staff.busyNote"));
                const s = newStaff(office, deptId);
                if (!updateOffice({ ...office, staff: [...office.staff, s], updatedAt: Date.now() })) return;
                setPanel("none");
                setSelected(s.id);
                setEditId(s.id);
              }}
              onDeleteOffice={() => void releaseOffice(true)}
              onRelease={cleanupEnabled(settings.worktreeCleanup) ? () => void releaseOffice(false) : undefined}
              onNewOffice={() => openSetup()}
              onClose={() => setPanel("none")}
            />
          ) : null}
        </>
      ) : null}
      {unsaved && <div role="alert" className="absolute inset-x-3 bottom-3 z-50 rounded-lg border bg-amber-50 p-3 text-sm text-amber-950">
        {unmoved === unsaved.id ? <>
          <p>{t("split.moveProblem")}</p>
          <bdi dir="ltr" className="block select-text break-all">{unsaved.worktree!.root}</bdi>
        </> : <p className="break-all">{t("split.unsaved", { path: unsaved.worktree!.root })}</p>}
        <button type="button" className="underline" onClick={() => {
          if (registerConversation(unsaved)) showToast(t("split.created", { name: unsaved.name }));
        }}>{t(unmoved === unsaved.id ? "split.keepNew" : "office.retrySave")}</button>
        {unmoved === unsaved.id && <button type="button" className="ml-3 underline" onClick={() => setUnsaved(null)}>
          {t("split.recorded")}
        </button>}
      </div>}
      {saveAlert || brokenKeys.length > 0 || conflicts.length > 0 ? <div role="alert" className="office-save-alert">
            {conflicts.length > 0 && <details>
              <summary className="cursor-pointer">{t("office.conflictTitle", { count: conflicts.length })}</summary>
              <p>{t("office.conflictHint")}</p>
              <textarea readOnly aria-label={t("office.conflictCopy")} className="mt-2 h-36 w-full select-text bg-white p-2"
                value={JSON.stringify(conflicts, null, 2)} onFocus={(event) => event.target.select()} />
              <button type="button" onClick={async () => {
                if (await askUser(t("office.conflictConfirm"))) setConflicts([]);
              }}>{t("office.conflictDismiss")}</button>
            </details>}
            {saveAlert ? <p>{t("office.saveFailed")} <button type="button" onClick={() => setSaveTick((n) => n + 1)}>{t("office.retrySave")}</button></p> : null}
            {brokenKeys.length > 0 ? <p>{t("office.loadBroken", { key: brokenKeys.join(" / ") })} <button type="button" aria-label="×" onClick={() => setBrokenKeys([])}>×</button></p> : null}
          </div> : null}
      {office?.workspace && active && branchSource === office && <BranchActions
        project={projectRoot(office)} workspace={office.workspace} shortcut={{ close: () => setBranchSource(null) }}
        blocked={!navigationEnabled || terminalBusy.current} onApply={changeBranch} />}
      {setupTarget && office && active && sameTarget(setupTarget, targetOf(office)) &&
        <WorktreeSetupDialog target={setupTarget} close={() => setSetupTarget(null)} />}
      {titleEdit && <ShortTextDialog purpose="title" root={projectRoot(titleEdit.source)} current={titleEdit.source.userTitle ?? titleEdit.source.name}
        initial={localTitle(titleEdit.base.log)} prompt={titleEdit.prompt} writer={writerFor(titleEdit.settings, "title")}
        normalize={validTitle} unchanged={titleCurrent} close={() => setTitleEdit(null)}
        accept={(name) => updateOffice({ ...titleEdit.source, name, userTitle: name, updatedAt: Date.now() }, titleEdit.source)} />}
      {panel === "setup" ? <OfficeSetup key={setup.n} firstProvider={offices.length ? undefined : firstProvider} offices={offices} folder={setup.folder} topic={setup.topic} restore={restoreProject} canCancel={offices.length > 0} onCreate={createOffice} onCancel={() => setPanel("none")}
        covered={shortcutsBlocked || !active} onPrepareAi={onPrepareAi} onFreeAi={onFreeAi} /> : null}
    </div>
    </div>
    </FileLinks.Provider>
    </WebLinks.Provider>
    </AppSessions.Provider>
  );
}
