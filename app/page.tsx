"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ProjectSearch } from "@/components/ProjectSearch";
import { FileNamePicker } from "@/components/FileNamePicker";
import { projectFileWithin, type AddFileToChat } from "@/lib/project-names";
import { projectFileNames } from "@/lib/tauri";
import { askUser } from "@/lib/ask-user";
import { openThreadFind } from "@/lib/office/thread-find";
import { Building2, Search, FileText, SquareTerminal, FolderTree as IconFolderTree, Settings as IconSettings, Puzzle as IconPuzzle, Smartphone, CalendarClock, Download, Network, Github, Bug, Sparkles, RotateCcw, HelpCircle, Link2, Activity, MessageSquare, Send, Shield } from "lucide-react";
import { canRunChatKey } from "@/lib/office/navigation";
import type { ChatJump } from "@/lib/office/chat-choices";
import { inChatComposer } from "@/lib/office/conversation-list";
import { chatActions, isChatAction, matchShortcut, shortcutFor, type ChatAction, type ShortcutAction } from "@/lib/shortcuts";
import { handleComposerKey } from "@/lib/office/composer-shortcut";
import { useBackgroundFetch } from "@/lib/use-background-fetch";
import { useShortcuts } from "@/lib/use-shortcuts";
import { Sidebar, type MainView } from "@/components/Sidebar";
import { currentStaffTerminal, sameStaffTerminal, type QuoteTerminal, type SelectTerminal, type StaffTerminal } from "@/lib/staff-terminal";
import { TerminalPanes, type WorkDoneDetail } from "@/components/TerminalPanes";
import { ExplorerPanel, useExplorerOverlay } from "@/components/ExplorerPanel";
import { CommandPalette } from "@/components/CommandPalette";
import { ChatMenu } from "@/components/office/ChatMenu";
import { AppMenuBar, type MenuDef } from "@/components/AppMenuBar";
import { AddonsSection } from "@/components/AddonsSection";
import { QuitShortcut } from "@/components/QuitShortcut";
import { UpdateBand, UpdateMarked, UpdateProvider, checkForUpdate, type AvailableUpdate } from "@/components/UpdateNotice";
import { useUnicrewUpdate } from "@/lib/use-unicrew-update";
import { ReadingProvider } from "@/components/ReadingProvider";
import { TimeProvider } from "@/components/TimeFormat";
import { ChatProfile } from "@/components/UserAvatar";
import { PastConversation } from "@/components/PastConversation";
import { ClassicChat, type ClassicRequest, type ReleaseConversation } from "@/components/ClassicChat";
import RunnerView from "@/components/RunnerView";
import { PushToTalk } from "@/components/PushToTalk";
import { AiGuardModal } from "@/components/AiGuardModal";
import { FeedbackCard } from "@/components/FeedbackCard";
import type { AutomationControl } from "@/components/ConversationAutomation";
import { SettingsModal } from "@/components/SettingsModal";
import type { AddSession } from "@/components/AcpSessions";
import { FreeModeWizard } from "@/components/FreeModeWizard";
import { Walkthrough } from "@/components/Walkthrough";
import { WhatsNewModal } from "@/components/WhatsNewModal";
import { LanguagePickerModal } from "@/components/LanguagePickerModal";
import { TrustPromptModal } from "@/components/TrustPromptModal";
import { UniMcpModal } from "@/components/UniMcpModal";
import { deliverScheduledTask } from "@/lib/workflow-schedule";
import { WorkflowTracker } from "@/components/WorkflowPanel";
import { RoutinesModal } from "@/components/RoutinesModal";
import { RemoteControlModal } from "@/components/RemoteControlModal";
import { OutsidePanel } from "@/components/OutsidePanel";
import { showOutside } from "@/lib/office/outside-connect";
import { DevicesPanel, useDevicesOpen } from "@/components/DevicesPanel";
import { showDevices } from "@/lib/office/owner-link";
import type { CreateRoutineWorkspace } from "@/lib/routine-target";
import OfficeView from "@/components/office/OfficeView";
import { openPromptAction } from "@/components/office/PromptLinks";
import { sendBossInstruction, sendTerminalRequest, type BossDelivery, type TerminalRequest } from "@/lib/office/boss-bus";
import { loadOffices } from "@/lib/office/store";
import { onResumePane } from "@/lib/office/run-resume";
import type { Command } from "@/lib/commands";
import type { AppSettings, Provider } from "@/lib/types";
import { PROVIDER_CATEGORY, type ProviderCategory } from "@/lib/providerCategories";
import { loadLastWorkspace, loadSettings, saveLastWorkspace } from "@/lib/storage";
import { STOP_SLOW_MS } from "@/lib/classic-sessions";
import { useClassicThreads } from "@/lib/use-classic-threads";
import { countUserMessages, markFeedbackShown } from "@/lib/feedback";
import { sameTarget, type RoutineTarget } from "@/lib/routine-target";
import { deliveryGate, withRoutineTurn, type RoutineGate } from "@/lib/routine-delivery";
import { fireDueRoutines, loadRoutines } from "@/lib/routines";
import { startRoutineClock } from "@/lib/routine-clock";
import { isWalkthroughDone, resetWalkthrough } from "@/lib/walkthrough";
import { markFirstRunSeen, resetWhatsNew, shouldShowWhatsNew, UNICREW_VERSION } from "@/lib/whatsnew";
import { labelKeywords } from "@/lib/display-names/search";
import { t as originalLabel, isLocaleUnset, useLocaleInit, useTranslation } from "@/lib/i18n";
import { PasteGuardHost } from "@/components/PasteGuardDialog";
import { saveChanges, subscribeSettings, syncLiveSettings, updateSettings } from "@/lib/settings-store";
import { anyProviderSetUp } from "@/lib/provider-probe";
import { isWorkspaceTrusted, trustWorkspace } from "@/lib/trust";
import { editorSupports, isExternalOpenPath } from "@/lib/file-link";
import { openListedFile, openPreferredEditor } from "@/lib/document-open";
import { openFileInEditorWindow } from "@/lib/editor-window";
import { keepDroppedFiles } from "@/lib/file-drop";
import { applyAppearance } from "@/lib/appearance";
import { registerWorkJumps, openWorkNotice } from "@/lib/work-jump";
import { openOverlay } from "@/lib/office/composer-shortcut";
import { applyTrayResident, clearUnread, listenAttentionActions, reportWorkDone } from "@/lib/attention";
import { summarizeInstruction } from "@/lib/claude-title";
import { useAppVersion } from "@/lib/app-version";
import { sendLaunchPing } from "@/lib/telemetry";
import { openOutside } from "@/lib/outside-links";
import { showToast } from "@/lib/toast";
import { listenOpenFolder, type OpenRequest } from "@/lib/cli-command";
import NoticeHost from "@/components/NoticeHost";
import { useDeviceNotices } from "@/components/useDeviceNotices";
import { useStarPrompt } from "@/components/useStarPrompt";
import { defaultWorkspacePath, getApiKeyState, isTauri, pickEditorFile, pickWorkspace } from "@/lib/tauri";

import { registerWindow } from "@/lib/worktree-window";

export default function Page() {
  const [ready, setReady] = useState(false);
  useEffect(() => registerWindow(() => setReady(true)), []);
  return ready ? <Application /> : null;
}

function Application() {
  const { t: tr, nameSets } = useTranslation();
  const appVersion = useAppVersion();
  const clientReady = useLocaleInit();
  // 「過去の会話」と「前のチャット」は同じ一覧。読み込みと保存の持ち主はここだけ。
  const { threads, setThreads, hydrated, remove: removeThread } = useClassicThreads();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings>({ authMode: "subscription", showActivity: false });
  const [mainView, setMainView] = useState<MainView>("office");
  const [dockTarget, setDockTarget] = useState<string | null>(null);
  const [member, setMember] = useState<StaffTerminal | null | false>(null);
  const selectTerminal = useRef<SelectTerminal | null>(null);
  const showExistingPane = useRef<((key: string) => boolean) | null>(null);
  const quoteTerminal = useRef<QuoteTerminal | null>(null);
  const addFileToChat = useRef<AddFileToChat | null>(null);
  const [placement, setPlacement] = useState<"side" | "bottom">("side");
  const [roomBelow, setRoomBelow] = useState(false);
  const [roomForBoth, setRoomForBoth] = useState(false);
  const workArea = useRef<HTMLDivElement>(null);
  const terminalRegion = useRef<HTMLDivElement>(null);
  const dockButton = useRef<HTMLButtonElement>(null);
  const [shortcutProject, setShortcutProject] = useState<string | null>(null);
  const { bindings, system } = useShortcuts(shortcutProject);
  const hint = (action: ShortcutAction) => shortcutFor(bindings, action, mainView);
  const restartAgent = useRef<((token: string) => boolean) | null>(null);
  const [reloadTarget, setReloadTarget] = useState<{ token: string; label: string } | null>(null);
  const regenerateTitle = useRef<(() => boolean) | null>(null);
  const chatAction = useRef<((action: ChatAction) => boolean) | null>(null);
  const createChat = useRef<((folder?: string) => boolean) | null>(null);
  const chatJump = useRef<ChatJump | null>(null);
  // Ctrl+K で選んだ会話。一覧が閉じ、会話の画面に切り替わってから開く。
  const chosenChat = useRef<{ id: string; staffId?: string } | null>(null);
  const [chosenTick, setChosenTick] = useState(0);
  const addSession = useRef<AddSession | null>(null);
  // 端末の `unicrew <フォルダ>` で届いたフォルダ（追補635）。会話の画面に切り替えてから新しい会話の画面に渡す。
  const cliFolder = useRef<OpenRequest | null>(null);
  const [cliTick, setCliTick] = useState(0);
  // 前のチャット。一度開いたら取り外さず、隠れている間も返事を受け取る。
  const [classicSeen, setClassicSeen] = useState(false);
  if (mainView === "classic" && !classicSeen) setClassicSeen(true);
  const [classicRequest, setClassicRequest] = useState<ClassicRequest | null>(null);
  const [classicWorkspace, setClassicWorkspace] = useState<string | null>(null);
  const [classicOverlay, setClassicOverlay] = useState(false);
  const [classicMenu, setClassicMenu] = useState<HTMLElement | null>(null);
  const classicCommands = useRef<(() => Command[]) | null>(null);
  const releaseClassic = useRef<ReleaseConversation | null>(null);
  const [characterRevision, setCharacterRevision] = useState(0);
  const askClassic = (request: { kind: "open"; threadId: string } | { kind: "free" }) => {
    setClassicRequest((current) => ({ ...request, nonce: (current?.nonce ?? 0) + 1 }));
    setMainView("classic");
  };
  const [runnerUnseen, setRunnerUnseen] = useState(0);
  // 「この仕事に入る」：ターミナルに続きを開いたら、全体表示のターミナルへ移る。
  useEffect(() => onResumePane(() => { setDockTarget(null); setMainView("terminal"); }), []);
  const [officeWorkspace, setOfficeWorkspace] = useState<string | null>(null);
  const [hasOffice, setHasOffice] = useState(false);
  const [firstProvider, setFirstProvider] = useState<Provider>();
  useEffect(() => { if (hasOffice) setFirstProvider(undefined); }, [hasOffice]);
  const [lastWorkspace, setLastWorkspace] = useState<string | null>(null);
  const handleOfficeWorkspaceChange = useCallback((path: string | null) => {
    setOfficeWorkspace(path);
    setHasOffice(loadOffices().length > 0);
    setLastWorkspace(loadLastWorkspace());
  }, []);
  // エクスプローラだけで別のフォルダを読む場合も、会社とターミナルの作業先は変えない。
  const [explorerWorkspace, setExplorerWorkspace] = useState<string | null>(null);
  const workspace = officeWorkspace ?? (hasOffice ? null : lastWorkspace);
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [sidebarManuallyExpanded, setSidebarManuallyExpanded] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const sidebarCollapsed = sidebarHidden || ((explorerOpen || mainView === "office" || (mainView === "terminal" && !!dockTarget)) && !sidebarManuallyExpanded);
  // 起動時の確認が遅れても、本人が開いた設定を動かしたり、閉じた後に開き直したりしない。
  const [automation, setAutomation] = useState<AutomationControl | null>(null);
  const [settingsView, setSettingsView] = useState<"general" | "setup" | "automation" | "update" | "closed">();
  const settingsOpen = !!settingsView && settingsView !== "closed";
  // 「ローカルの AI」の準備へ案内するときだけ、設定のその欄を開く。
  const [setupCategory, setSetupCategory] = useState<ProviderCategory | null>(null);
  const [setupTick, setSetupTick] = useState(0);
  const openSetup = (view: "general" | "setup" | "local" = "general", category: ProviderCategory | null = view === "local" ? "open_local" : null) => {
    setSetupCategory(category);
    if (category) setSetupTick((n) => n + 1);
    setSettingsView(view === "general" ? "general" : "setup");
  };
  // 更新の確認はここで1回だけ。知らせの帯・印・設定の更新の欄は、同じ結果を見る。
  const appUpdate = useUnicrewUpdate();
  const openUpdate = useCallback(() => setSettingsView("update"), [setSettingsView]);
  const newVersion = appUpdate.info?.available ? appUpdate.info.version : null;
  const availableUpdate = useMemo<AvailableUpdate | null>(() => newVersion ? { version: newVersion, open: openUpdate } : null, [newVersion, openUpdate]);
  const updateName = newVersion ? tr("appmenu.newVersion", { version: newVersion }) : tr("appmenu.checkUpdates");
  const findUpdate = () => void checkForUpdate(appUpdate, openUpdate, appVersion, tr);
  const [freeModeOpen, setFreeModeOpen] = useState(false);
  const freeFromClassic = useRef(false);
  const startFreeMode = (classic = false) => { freeFromClassic.current = classic; setFreeModeOpen(true); };
  const [aiGuardOpen, setAiGuardOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const openFeedback = () => { markFeedbackShown(); setFeedbackOpen(true); };
  const [addonsTab, setAddonsTab] = useState("claude-plugin");
  const [uniMcpOpen, setUniMcpOpen] = useState(false);
  const stopWorkflow = useRef<((id: string, job: string) => boolean) | null>(null);
  const routineWorkspace = useRef<CreateRoutineWorkspace | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const chatShell = mainView === "office" && !!conversationId;
  const backgroundStatus = useBackgroundFetch(chatShell && clientReady ? conversationId : null, officeWorkspace, settings);
  const filesOverlay = useExplorerOverlay(chatShell && explorerOpen);
  const chatSidebar = useRef<(() => void) | null>(null);
  // 同じターミナルを左右表示と全体表示で使う。会話の切替や表示幅によって起動し直さない。
  const hasTerminal = !!conversationId && clientReady && isTauri();
  const canDock = hasTerminal && roomForBoth;
  const canShowBelow = hasTerminal && roomBelow;
  const dockKey = member ? JSON.stringify([conversationId, member.createdAt, member.staffId, member.main, member.target.workspace,
    member.target.root, member.target.branch, member.target.localBranch, member.target.folderVisit]) : conversationId;
  const docked = member !== false && (placement === "side" ? canDock : canShowBelow) && mainView === "office" && dockKey === dockTarget;
  const below = docked && placement === "bottom";
  useLayoutEffect(() => {
    const area = workArea.current;
    if (!area) return;
    const measure = () => {
      const fits = area.clientWidth >= 1080 && window.matchMedia("(min-width: 64rem)").matches;
      const tall = area.clientHeight >= 660 && area.clientWidth >= 700;
      setRoomBelow(tall);
      // 端末に入力中に窓が狭くなっても、入力先が消えないようにする。
      if (!(below ? tall : fits) && docked && terminalRegion.current?.contains(document.activeElement)) setMainView("terminal");
      setRoomForBoth(fits);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    measure();
    return () => observer.disconnect();
  }, [docked, mainView, below]);
  const openTerminal = useCallback((position: "side" | "bottom") => {
    if (member === false || (member && (member.target.id !== conversationId || !currentStaffTerminal(member, loadOffices())))) {
      showToast(tr("terminal.staffStale"), "error");
      return;
    }
    if (hasTerminal && !selectTerminal.current?.(member)) {
      showToast(tr("terminal.staffFull"), "error");
      return;
    }
    const canTile = position === "side" ? canDock : canShowBelow;
    setPlacement(position);
    setDockTarget(canTile || member ? dockKey : null);
    setMainView(canTile ? "office" : "terminal");
    if (position === "side") requestAnimationFrame(() => dockButton.current?.focus());
  }, [canDock, canShowBelow, conversationId, dockKey, hasTerminal, member, tr]);
  // 本人が別の担当のタブに移ったら全体表示にして、元の会話には重ねない。
  const onPageSwitch = useCallback((owner: StaffTerminal | null) => {
    if (dockTarget === dockKey && (owner ? member && sameStaffTerminal(owner, member) : member === null)) return;
    setDockTarget(null);
    if (docked) setMainView("terminal");
  }, [docked, member, dockKey, dockTarget]);
  const hideTerminal = () => {
    setDockTarget(null);
    setMainView("office");
    requestAnimationFrame(() => {
      for (const selector of ["[data-member-terminal]", "[data-dock-terminal]", ".unicrew-review textarea", ".unicrew-review button:enabled", "[data-boss-composer]"]) {
        const target = document.querySelector<HTMLElement>(selector);
        if (target?.getClientRects().length) {
          target.focus({ preventScroll: true });
          break;
        }
      }
    });
  };
  const [routinesOpen, setRoutinesOpen] = useState(false);
  const [rcOpen, setRcOpen] = useState(false);
  const devicesOpen = useDevicesOpen();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [projectLookup, setProjectLookup] = useState<{ id: string; folder: string; names?: boolean } | null>(null);
  const [walkthroughOpen, setWalkthroughOpen] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false);
  // GitHub のスターのお願い（4.13 の 1）。最初の案内・言語の画面・新着が出ている間は出さない
  useStarPrompt(hydrated && !walkthroughOpen && !whatsNewOpen && !languagePickerOpen);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  // stopping＝AI が止まるのを待っている（戻れる）／removing＝保存先から消している（戻れない）
  const [deleting, setDeleting] = useState<false | "stopping" | "removing">(false);
  /** 止まったことをなかなか確かめられない。理由と強制停止を窓の中に出す */
  const [deleteStuck, setDeleteStuck] = useState(false);
  const deleteWait = useRef<AbortController | null>(null);
  const [deliveryError, setDeliveryError] = useState<Exclude<BossDelivery, "accepted"> | null>(null);
  const [terminalTarget, setTerminalTarget] = useState<RoutineTarget | null>(null);
  const [pendingTerminal, setPendingTerminal] = useState<(TerminalRequest & { id: number; reason: Exclude<BossDelivery, "accepted"> })[]>([]);
  const requestSequence = useRef(0);
  const [trustPrompt, setTrustPrompt] = useState<{
    path: string;
    resolve: (value: "trusted" | "restricted" | "cancel") => void;
  } | null>(null);
  const [restrictedWorkspaces, setRestrictedWorkspaces] = useState<Set<string>>(new Set());

  // 外観設定を画面へ反映（初期ロード・保存・モーダル変更すべてに追従）。
  // 中身が変わったときだけ当て直す（別の項目を即時保存すると外観の参照だけ変わり、設定画面で試している配色を戻していた）
  const appearanceKey = JSON.stringify([settings.appearance, settings.colorThemes]);
  useEffect(() => {
    applyAppearance(settings.appearance, settings.colorThemes);
    // 「PC の明るさの設定に合わせる」のときは、PC 側の切り替えにも追従する
    if (settings.appearance?.mode !== "system" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyAppearance(settings.appearance, settings.colorThemes);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appearanceKey]);

  useEffect(() => keepDroppedFiles(window), []);

  // 作業完了の通知はイベントの中から読むので、最新の設定を ref に置く。
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // × で閉じても常駐（Rust 側は画面からの指示があるまで OFF＝画面が壊れていても終われる）
  useEffect(() => {
    void applyTrayResident(settings.trayResident ?? true);
  }, [settings.trayResident]);

  // 窓が前に来た＝見たので、通知領域・タスクバーの「終わった作業あり」の印を消す
  useEffect(() => {
    const onSeen = () => {
      if (document.visibilityState === "visible") void clearUnread();
    };
    window.addEventListener("focus", onSeen);
    document.addEventListener("visibilitychange", onSeen);
    return () => {
      window.removeEventListener("focus", onSeen);
      document.removeEventListener("visibilitychange", onSeen);
    };
  }, []);

  /** ターミナルの AI の作業が止まった（終わった・確認待ち）とき。 */
  const handleTerminalWorkDone = useCallback(
    (key: string, label: string, workedMs: number, detail?: WorkDoneDetail) => {
      const target = { kind: "terminal" as const, id: key };
      const s = settingsRef.current;
      const sec = Math.round(workedMs / 1000);
      const dur =
        sec >= 60
          ? tr("attention.durMin", { n: Math.round(sec / 60) })
          : tr("attention.durSec", { n: sec });
      if (!detail) {
        // Claude Code 以外の AI（終わりを出力の止まり方で推測している）
        void reportWorkDone({
          target, title: tr("attention.terminalDoneTitle", { label }),
          body: tr("attention.terminalDoneBody", { sec }),
          notify: s.notifyOnDone ?? true,
        });
        return;
      }
      // Claude Code（止まった瞬間をタイトルで取っている）。何の作業かを本文に書く
      const what = summarizeInstruction(detail.instruction);
      const title = detail.waiting
        ? tr("attention.terminalWaitingTitle", { label })
        : tr("attention.terminalFinishedTitle", { label });
      const body = detail.waiting
        ? what
          ? tr("attention.terminalWaitingBody", { what })
          : tr("attention.terminalWaitingBodyPlain")
        : what
          ? tr("attention.terminalFinishedBody", { what, dur })
          : tr("attention.terminalFinishedBodyPlain", { dur });
      void reportWorkDone({ target, title, body, notify: s.notifyOnDone ?? true });
    },
    [tr],
  );

  // 匿名の起動記録（インストール数を数えるためだけ・設定でオフにできる）。
  // 🚨 送るのは乱数ID・バージョン・OSの3つだけ。PRIVACY.md と必ず一致させること。
  useEffect(() => {
    void sendLaunchPing();
  }, []);

  // /mcp などターミナルだけで動く命令を、前のチャットで打ったときは対応する画面を開く。
  useEffect(() => {
    const onSlash = (event: Event) => {
      const detail = (event as CustomEvent<{ command?: string; target?: string }>).detail;
      if (!detail) return;
      if (detail.target === "addons") {
        setAddonsTab(detail.command === "/mcp" ? "claude-mcp" : detail.command === "/agents" ? "claude-skill" : "claude-plugin");
        setMainView("addons");
      } else setSettingsView("general");
    };
    window.addEventListener("unicrew:slash", onSlash);
    return () => window.removeEventListener("unicrew:slash", onSlash);
  }, []);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    listenOpenFolder((request) => {
      cliFolder.current = request;
      if (request.ok) setMainView("office");
      setCliTick((n) => n + 1);
    }).then((s) => { if (gone) s(); else stop = s; }).catch(() => {});
    return () => { gone = true; stop?.(); };
  }, []);
  useEffect(() => {
    const request = cliFolder.current;
    if (!request) return;
    const { folder } = request;
    // 開けない場所（ドライブの直下・ネットワークの場所・リンクのフォルダなど）は、黙って捨てずに理由を知らせる。
    if (!request.ok) {
      cliFolder.current = null;
      showToast(tr("cli.rejected", { folder }), "error");
      return;
    }
    if (mainView !== "office") return;
    cliFolder.current = null;
    // 作業や確認の途中なら割り込まない。勝手に会話を始めず、本人が AI を選んで作るまで何も動かさない。
    if (!createChat.current?.(folder)) showToast(tr("cli.busy", { folder }), "error");
  }, [cliTick, mainView, tr]);


  // 設定がどこで保存されても、画面の値を最新にそろえる（lib/settings-store.ts）
  useEffect(() => {
    const stop = subscribeSettings(setSettings);
    const syncOtherWindow = (event: StorageEvent) => {
      if (event.storageArea !== localStorage || (event.key !== null && event.key !== "unicrew.settings.v2")) return;
      const latest = loadSettings();
      setSettings((current) => syncLiveSettings(current, latest));
    };
    window.addEventListener("storage", syncOtherWindow);
    return () => { stop(); window.removeEventListener("storage", syncOtherWindow); };
  }, []);

  useEffect(() => {
    let alive = true;
    const s = loadSettings();
    setSettings(s);
    setLastWorkspace(loadLastWorkspace());
    setExplorerOpen(localStorage.getItem("unicrew.explorerOpen") === "1");
    if (isLocaleUnset()) setLanguagePickerOpen(true);
    else if (!isWalkthroughDone()) { markFirstRunSeen(); setWalkthroughOpen(true); }
    else if (shouldShowWhatsNew()) setWhatsNewOpen(true);
    // 準備の案内は、別の操作を始める前だけに限る。確認中に書き始めた文から焦点を奪わない。
    const startup = new AbortController();
    const stopSetup = () => startup.abort();
    for (const event of ["pointerdown", "keydown", "input"]) {
      document.addEventListener(event, stopSetup, { capture: true, signal: startup.signal });
    }
    void (async () => {
      try {
        if (!isTauri()) return;
        const def = await defaultWorkspacePath();
        if (def && !(await isWorkspaceTrusted(def))) await trustWorkspace(def);
        if (isLocaleUnset() || !isWalkthroughDone()) return;
        // Claude だけを見ない：1つでも準備が済んだ AI があれば、設定を開かない（2026-12-13 Codex の見直し R13）
        // API キーの方式でも、キーが無いだけで他の AI が使えるなら開かない
        const needsSetup = s.authMode === "apikey"
          ? !(await getApiKeyState()) && !(await anyProviderSetUp(true))
          : !(await anyProviderSetUp(true));
        if (alive && needsSetup && !startup.signal.aborted &&
            // 会話が無い人に必ず出る「プロジェクトを始める」の窓は、案内を止める理由にしない
            !document.querySelector('[role="dialog"]:not([data-office-setup]),dialog[open]')) {
          setSettingsView((current) => current ?? "setup");
        }
      } catch { /* 導入は設定からも行える */ }
      finally { stopSetup(); }
    })();
    return () => { alive = false; stopSetup(); };
    // 初回の読み込みのみ。表示文の言語は開いた時点のものを使う。
  }, []);

  useEffect(() => {
    if (hydrated) localStorage.setItem("unicrew.explorerOpen", explorerOpen ? "1" : "0");
  }, [explorerOpen, hydrated]);

  // ターミナルの選択文字は、準備不足のときも再送できるように画面に保持する。
  const deliverToOffice = useCallback((text: string, opts: { quiet?: boolean; target?: RoutineTarget; scheduled?: RoutineGate } = {}): boolean => {
    // 自分で押したときだけ AIオフィスへ切り替える（定期実行の自動の届けでは、見ている画面を変えない）
    if (!opts.quiet) setMainView("office");
    const result = sendBossInstruction(text, opts.target, opts.scheduled);
    // 別の会話を操作中は画面を奪わず、該当する会話が開かれるまで待つ。
    if (opts.quiet && (result === "differentTarget" || result === "routineBusy")) return false;
    setDeliveryError(result === "accepted" ? null : result);
    return result === "accepted";
  }, [setDeliveryError]);

  const handleTerminalTextToAi = (text: string, meta: { cwd: string | null; label: string; owner?: StaffTerminal }) => {
    if (meta.owner) {
      if (!member || !sameStaffTerminal(member, meta.owner) || !quoteTerminal.current?.(meta.owner, text)) {
        showToast(tr("terminal.cannotQuote"), "error");
        return;
      }
      setMainView("office");
      showToast(tr("terminal.quoted"));
      return;
    }
    const request = {
      id: ++requestSequence.current,
      text: tr("officeDelivery.terminalPrompt", { label: meta.label, cwd: meta.cwd || tr("palette.workspace.unset"), text }),
      target: terminalTarget,
    };
    setMainView("office");
    const reason = sendTerminalRequest(request, terminalTarget);
    if (reason !== "accepted") setPendingTerminal((items) => [...items, { ...request, reason }]);
  };

  useEffect(() => {
    if (!hydrated) return;
    let stopped = false;
    const tick = () => {
      void withRoutineTurn((opened) => {
        if (stopped) return;
        fireDueRoutines(loadRoutines(), (text, target, marked, item) =>
          deliverToOffice(text, { quiet: true, target, scheduled: deliveryGate(marked, opened, item) }));
        deliverScheduledTask(loadSettings().workflows === true, opened, Date.now(),
          (text, target, scheduled) => deliverToOffice(text, { quiet: true, target, scheduled }));
      }).catch((err) => {
        console.warn("定期の仕事を確認できませんでした", err);
        if (!stopped) showToast(tr("routines.checkFailed"), "error");
      });
    };
    const stopClock = startRoutineClock(tick);
    return () => { stopped = true; stopClock(); };
  }, [hydrated, deliverToOffice, tr]);

  const pickingFile = useRef(false);
  const chooseFile = useCallback(async (preferred = false) => {
    if (pickingFile.current) return;
    if (!isTauri()) { showToast(tr("editor.desktopOnly"), "error"); return; }
    pickingFile.current = true;
    try {
      const editor = preferred ? loadSettings().preferredEditor : undefined;
      const path = await pickEditorFile(tr(preferred ? "preferred.choose" : "editor.open"), explorerWorkspace ?? workspace);
      if (!path) return;
      if (isExternalOpenPath(path) || (preferred && editor && !editorSupports(path))) {
        showToast(tr("editor.textOnly"), "error");
        return;
      }
      if (preferred && editor) await openPreferredEditor(path, editor);
      else await openFileInEditorWindow(path);
    } catch (error) {
      console.warn("ファイルの選択またはエディタの起動に失敗しました", error);
      showToast(preferred ? tr("preferred.failed")
        : tr("editor.openFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
    } finally {
      pickingFile.current = false;
    }
  }, [explorerWorkspace, workspace, tr]);

  const shortcutReturn = useRef<HTMLElement | null>(null);
  const maySearch = chatShell && clientReady && isTauri() && !!officeWorkspace;
  const searchFiles = useCallback(() => {
    if (!maySearch || !officeWorkspace || !conversationId) return;
    if (!shortcutReturn.current && document.activeElement instanceof HTMLElement) shortcutReturn.current = document.activeElement;
    setProjectLookup({ id: conversationId, folder: officeWorkspace });
  }, [conversationId, officeWorkspace, maySearch, setProjectLookup]);
  const searchNames = useCallback(() => {
    if (!maySearch || !officeWorkspace || !conversationId) return void chooseFile();
    if (!shortcutReturn.current && document.activeElement instanceof HTMLElement) shortcutReturn.current = document.activeElement;
    setProjectLookup({ id: conversationId, folder: officeWorkspace, names: true });
  }, [maySearch, officeWorkspace, conversationId, chooseFile, setProjectLookup]);
  const activeLookup = projectLookup && maySearch && projectLookup.id === conversationId && projectLookup.folder === officeWorkspace
    ? projectLookup : null;
  // 開いた会話や作業場所を離れたら、後で同じ場所に戻っても検索結果は再表示しない。
  if (projectLookup && !activeLookup) setProjectLookup(null);
  const askAiGuard = useCallback(() => setAiGuardOpen(true), [setAiGuardOpen]);
  const pageOverlay = devicesOpen || !!activeLookup || settingsOpen || freeModeOpen || uniMcpOpen || routinesOpen || rcOpen ||
    walkthroughOpen || whatsNewOpen || languagePickerOpen || !!trustPrompt || !!deleteId || aiGuardOpen || feedbackOpen;
  const shortcutOverlay = pageOverlay || classicOverlay;
  useDeviceNotices(settings, hydrated && !shortcutOverlay && !paletteOpen && !filesOverlay, (category) => openSetup("setup", category));
  useEffect(() => {
    if (!hydrated || shortcutOverlay || paletteOpen || !shortcutReturn.current) return;
    const previous = shortcutReturn.current;
    shortcutReturn.current = null;
    if (document.activeElement === document.body && previous.isConnected && previous.getClientRects().length) {
      previous.focus({ preventScroll: true });
    }
  }, [hydrated, shortcutOverlay, paletteOpen]);
  // プロジェクトを切り替えた直後の最初のキーにも同じ一覧を使う。
  useLayoutEffect(() => {
    // 前のチャットの保管庫を読み込んでいる間も、表示済みの会話のキーは受け取る。
    if ((!hydrated && !chatShell) || shortcutOverlay) return;
    const onKey = (event: KeyboardEvent) => {
      const inTerminal = event.target instanceof Node && terminalRegion.current?.contains(event.target);
      const action = matchShortcut(bindings, event, inTerminal ? "terminal" : mainView, system);
      if (!action || (paletteOpen && action !== "palette")) return;
      if (handleComposerKey(document, event, action, { voiceInput: settings.voiceInput, windowCapture: settings.windowCapture }, paletteOpen && action === "palette")) return;
      if (isChatAction(action)) {
        if (!chatShell || !canRunChatKey(event, action)) return;
        const done = !event.repeat && !!chatAction.current?.(action);
        // 書いている欄で切り替える相手がいないときは、行をまたぐ文字の選択（Shift+上下）に使わせる。
        if (!done && (action === "previousAI" || action === "nextAI") && inChatComposer(event.target)) return;
        // 履歴の端で WebView が元のページへ戻らないようにする。
        event.preventDefault();
        event.stopPropagation();
        if (!done && !event.repeat) showToast(tr("keys.unavailable"), "error");
        return;
      }
      if (action === "projectFind") {
        if (!maySearch) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) searchFiles();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (!paletteOpen && (action === "palette" || action === "settings" || action === "routines") &&
        document.activeElement instanceof HTMLElement) shortcutReturn.current = document.activeElement;
      switch (action) {
        case "palette": setPaletteOpen((v) => !v); break;
        case "file": searchNames(); break;
        case "preferred": {
          const review = event.target instanceof Element && event.target.closest(".unicrew-review");
          const button = review && review.querySelector<HTMLButtonElement>("button[data-open-preferred]");
          if (button && button.getClientRects().length) button.click();
          else void chooseFile(true);
          break;
        }
        case "settings": setSettingsView("general"); break;
        case "routines": setRoutinesOpen(true); break;
        case "sidebar":
          if (mainView === "office" && chatSidebar.current) chatSidebar.current();
          else { setSidebarManuallyExpanded(sidebarCollapsed); setSidebarHidden(!sidebarCollapsed); }
          break;
        case "explorer": setExplorerOpen((v) => !v); break;
        case "office": setMainView("office"); break;
        case "addons": setMainView("addons"); break;
        case "classic": setMainView("classic"); break;
        case "runner": setMainView("runner"); break;
        case "terminal":
          if (mainView !== "office") setMainView("terminal");
          else if (below) setDockTarget(null);
          else openTerminal("bottom");
          break;
        case "regenerateTitle":
          if (!regenerateTitle.current?.()) showToast(tr("keys.busy"), "error");
          break;
        case "new":
          if (!createChat.current?.()) showToast(tr("keys.busy"), "error");
          break;
        case "focus": {
          const regions = Array.from(document.querySelectorAll<HTMLElement>("[data-key-region]"))
            .filter((el) => el.getClientRects().length);
          const start = regions.findIndex((el) => el.contains(document.activeElement));
          for (let n = 1; n <= regions.length; n++) {
            const region = regions[(start + n) % regions.length];
            const focus = Array.from(region.querySelectorAll<HTMLElement>(
              'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]'))
              .find((el) => el.getClientRects().length && !el.closest("[inert]"));
            if (focus) { focus.focus(); break; }
          }
          break;
        }
      }
    };
    // ターミナルではシェルに届く前に、明示的に割り当てたキーだけを取り出す。
    const capture = mainView === "terminal";
    const onDockKey = (event: KeyboardEvent) => {
      if (event.target instanceof Node && terminalRegion.current?.contains(event.target)) onKey(event);
    };
    if (docked) document.addEventListener("keydown", onDockKey, true);
    document.addEventListener("keydown", onKey, capture);
    return () => {
      document.removeEventListener("keydown", onDockKey, true);
      document.removeEventListener("keydown", onKey, capture);
    };
  }, [bindings, system, chatShell, searchFiles, searchNames, maySearch, settings.voiceInput, settings.windowCapture, hydrated, shortcutOverlay, paletteOpen, mainView, sidebarCollapsed, tr, chooseFile, docked, below, openTerminal]);

  /** フォルダを選び、信頼の確認まで済ませる。選ばなければ null。 */
  const pickTrusted = async (defaultPath: string | null): Promise<string | null> => {
    try {
      const path = await pickWorkspace({ defaultPath });
      if (!path) return null;
      if (!(await isWorkspaceTrusted(path))) {
        const decision = await new Promise<"trusted" | "restricted" | "cancel">((resolve) => setTrustPrompt({ path, resolve }));
        setTrustPrompt(null);
        if (decision === "cancel") return null;
        if (decision === "trusted") await trustWorkspace(path);
        setRestrictedWorkspaces((current) => {
          const next = new Set(current);
          if (decision === "restricted") next.add(path);
          else next.delete(path);
          return next;
        });
      }
      return path;
    } catch {
      showToast(tr("officeDelivery.folderError"), "error");
      return null;
    }
  };
  // 利用者が選んだときだけ覚える（起動や画面の切り替えでは書かない）。
  const rememberWorkspace = (path: string) => { saveLastWorkspace(path); setLastWorkspace(path); };
  const explorerPath = explorerWorkspace ?? (mainView === "classic" ? classicWorkspace ?? workspace : workspace);
  const addFromExplorer = chatShell && member && explorerPath && explorerPath === officeWorkspace
    ? async (path: string) => {
      const relative = projectFileWithin(explorerPath, path);
      if (!relative) return showToast(tr("explorer.cannotAdd"), "error");
      try {
        // 再帰検索と同じ除外・リンクの確認を通った名前だけを、最初に選んだ相手へ入れる。
        const query = relative.length > 256 ? relative.split("/").at(-1)! : relative;
        const result = await projectFileNames(explorerPath, query, "draft", crypto.randomUUID());
        if (!result.paths.includes(relative) || !addFileToChat.current?.(member, relative)) {
          return showToast(tr("explorer.cannotAdd"), "error");
        }
        if (filesOverlay) setExplorerOpen(false);
        showToast(tr("explorer.addedToChat"));
      } catch (error) {
        console.warn("選んだファイル名を確認できませんでした", error instanceof Error ? error.name : "search");
        showToast(tr("explorer.cannotAdd"), "error");
      }
    } : undefined;
  const handlePickExplorerFolder = async () => {
    const path = await pickTrusted(explorerPath);
    if (!path) return;
    setExplorerWorkspace(path);
    rememberWorkspace(path);
  };

  const closeDelete = () => {
    // 後から AI が止まっても、取りやめた会話は消さない
    deleteWait.current?.abort();
    setDeleteId(null);
    setDeleting(false);
    setDeleteStuck(false);
  };
  const handleDelete = async (force = false) => {
    const id = deleteId;
    if (!id || (deleting && !(force && deleting === "stopping"))) return;
    deleteWait.current?.abort();
    const wait = new AbortController();
    deleteWait.current = wait;
    setDeleting("stopping");
    const slow = setTimeout(() => { if (!wait.signal.aborted) setDeleteStuck(true); }, STOP_SLOW_MS);
    let undo: (() => void) | undefined;
    try {
      // 動いている AI と順番待ちを先に止める。止まったと確かめられないうちは消さない。
      try { undo = await releaseClassic.current?.(id, { force, signal: wait.signal }); }
      catch (error) {
        console.warn("会話の AI を止められませんでした", error);
        if (wait.signal.aborted) return;
        setDeleteStuck(true);
        showToast(tr("classic.deleteBusy"), "error");
        return;
      } finally { clearTimeout(slow); }
      if (wait.signal.aborted) return;
      setDeleting("removing");
      await removeThread(id);
      if (activeId === id) setActiveId(null);
      setDeleteId(null);
      setDeleteStuck(false);
    } catch {
      undo?.();
      showToast(tr("past.deleteError"), "error");
    } finally { if (deleteWait.current === wait && !wait.signal.aborted) setDeleting(false); }
  };
  const commandName = (key: string, keywords: string[] = [], vars?: Record<string, string>) => ({
    label: tr(key, vars),
    keywords: [...keywords, ...labelKeywords(key, nameSets), originalLabel(key, vars, "ja"), originalLabel(key, vars, "en")],
  });
  useEffect(() => {
    if (!chosenChat.current || mainView !== "office" || paletteOpen) return;
    const { id, staffId } = chosenChat.current;
    chosenChat.current = null;
    if (!chatJump.current?.open(id, staffId)) showToast(tr(staffId ? "attention.noLongerHere" : "keys.unavailable"), "error");
  }, [chosenTick, mainView, paletteOpen, tr]);
  useEffect(() => {
    let closed = false;
    let stop: (() => void) | undefined;
    void listenAttentionActions((action) => { if (!closed) openWorkNotice(action); }).then((off) => {
      if (closed) off(); else stop = off;
    }).catch((e) => console.warn("[attention] 通知を開く操作の準備に失敗", e));
    return () => { closed = true; stop?.(); };
  }, []);
  useLayoutEffect(() => registerWorkJumps({
    visible(target) {
      if (target.kind === "terminal") return !!document.querySelector<HTMLElement>(
        `[data-pane-key="${CSS.escape(target.id)}"]:not([inert])`)?.getClientRects().length;
      return target.kind === "chat" && mainView === "office" && conversationId === target.id &&
        !!member && member.staffId === target.staffId;
    },
    open(target) {
      if (shortcutOverlay || paletteOpen || filesOverlay || openOverlay(document)) return false;
      if (target.kind === "terminal") {
        if (!clientReady || !showExistingPane.current?.(target.id)) return false;
        setDockTarget(null);
        setMainView("terminal");
        return true;
      }
      if (target.kind === "classic") {
        if (!threads.some((thread) => thread.id === target.id)) return false;
        askClassic({ kind: "open", threadId: target.id });
        return true;
      }
      setDockTarget(null);
      chosenChat.current = { id: target.id, staffId: target.staffId };
      setChosenTick((n) => n + 1);
      setMainView("office");
      return true;
    },
  }));
  // 保存を読むのは、一覧を開いたときの1回だけ。
  const chatCommands = useMemo<Command[]>(() => !paletteOpen ? [] : (chatJump.current?.list() ?? []).map((chat) => ({
    id: "conversation." + chat.id, label: chat.name, category: tr("palette.category.thread"), icon: MessageSquare,
    description: [chat.place, chat.agent].filter(Boolean).join(" · "), keywords: chat.also, searchOnly: !chat.recent,
    run: () => {
      chosenChat.current = { id: chat.id };
      setChosenTick((n) => n + 1);
      setMainView("office");
    },
  })), [paletteOpen, tr]);
  const runChatAction = (action: ChatAction) => requestAnimationFrame(() => {
    if (!chatAction.current?.(action)) showToast(tr("keys.unavailable"), "error");
  });
  const paletteCommands: Command[] = [
    ...chatCommands,
    ...(chatShell ? chatActions.map((action) => ({
      id: "chat." + action, shortcut: hint(action), ...commandName("keys." + action),
      category: tr("palette.category.action"), icon: action === "copyReference" ? Link2 : FileText,
      run: () => { runChatAction(action); },
    })) : []),
    ...(maySearch ? [{
      id: "project.find", shortcut: hint("projectFind"),
      ...commandName("find.project", ["ファイルを検索", "全文検索", "search project", "grep", "find in files"]),
      category: tr("palette.category.action"), icon: Search, run: searchFiles,
    }] : []),
    ...(chatShell ? [{
      id: "thread.find", shortcut: hint("threadFind"),
      ...commandName("find.chat", ["会話を検索", "検索", "find", "search chat"]),
      category: tr("palette.category.action"), icon: Search,
      run: () => void requestAnimationFrame(() => { if (!openThreadFind()) showToast(tr("keys.busy"), "error"); }),
    }] : []),
    ...(mainView === "office" ? [{
      id: "thread.regenerateTitle", shortcut: hint("regenerateTitle"),
      ...commandName("title.regenerate", ["題を付け直す", "会話名", "rename", "generate title"]),
      category: tr("palette.category.action"), icon: FileText,
      run: () => void requestAnimationFrame(() => {
        if (!regenerateTitle.current?.()) showToast(tr("keys.busy"), "error");
      }),
    }] : []),
    ...(mainView === "office" && reloadTarget ? [{
      id: "thread.restartAgent",
      ...commandName("reload.action", ["再起動", "スキル", "接続", "restart", "reload", "skills", "plugins", "MCP", reloadTarget.label]),
      label: tr("reload.action") + " · " + reloadTarget.label,
      category: tr("palette.category.action"), icon: RotateCcw,
      run: () => void requestAnimationFrame(() => {
        if (!restartAgent.current?.(reloadTarget.token)) showToast(tr("keys.busy"), "error");
      }),
    }] : []),
    ...(chatShell ? (["copy", "open"] as const).map((mode) => ({
      id: "prompt." + mode,
      ...commandName("prompt." + mode, ["prompt", "link", "プロンプト", "依頼", "リンク", ...(mode === "copy"
        ? ["copy", "share", "repository", "model", "コピー", "共有"] : ["paste", "open", "貼り付け", "開く"])]),
      category: tr("palette.category.action"), icon: Link2,
      run: () => void requestAnimationFrame(() => {
        if (!openPromptAction(mode)) showToast(tr("keys.busy"), "error");
      }),
    })) : []),
    { id: "file.preferred", shortcut: hint("preferred"), ...commandName("preferred.choose"), category: tr("palette.category.action"), icon: FileText, run: () => void chooseFile(true) },
    { id: "file.open", shortcut: hint("file"), ...commandName(maySearch ? "find.name" : "editor.open"), category: tr("palette.category.action"), icon: FileText, run: searchNames },
    { id: "view.office", shortcut: hint("office"), ...commandName("sidebar.office"), category: tr("palette.category.view"), icon: Building2, run: () => setMainView("office") },
    { id: "view.terminal", shortcut: hint("terminal"), ...commandName("sidebar.terminal"), category: tr("palette.category.view"), icon: SquareTerminal, run: () => setMainView("terminal") },
    { id: "view.runner", shortcut: hint("runner"), ...commandName("sidebar.runner", ["runner", "ランナー"]), category: tr("palette.category.view"), icon: Activity, run: () => setMainView("runner") },
    { id: "view.classic", shortcut: hint("classic"), ...commandName("sidebar.chat", ["classic", "previous", "まえのちゃっと"]), category: tr("palette.category.view"), icon: MessageSquare, run: () => setMainView("classic") },
    { id: "setup.free", label: tr("officeDelivery.freeSetup"), category: tr("palette.category.action"), icon: Sparkles, run: () => startFreeMode() },
    { id: "aiGuard.open", ...commandName("palette.aiGuard.open", ["guard", "safety", "network", "egress", "room", "まもり", "通信"]), category: tr("palette.category.action"), icon: Shield, run: () => setAiGuardOpen(true) },
      {
        id: "explorer.toggle", shortcut: hint("explorer"),
        ...commandName(explorerOpen ? "palette.explorer.close" : "palette.explorer.open", ["explorer", "tree", "ファイル"]),
        category: tr("palette.category.view"),
        icon: IconFolderTree,
        run: () => setExplorerOpen((v) => !v),
      },
      {
        id: "view.addons", shortcut: hint("addons"),
        ...commandName("palette.view.addons", ["plugin", "skill", "mcp", "addons"]),
        category: tr("palette.category.view"),
        icon: IconPuzzle,
        run: () => setMainView("addons"),
        enabled: mainView !== "addons",
      },
      {
        id: "settings.open",
        ...commandName("palette.settings.open", ["settings", "config", "せってい"]),
        category: tr("palette.category.action"),
        icon: IconSettings,
        shortcut: hint("settings"),
        run: () => openSetup(),
      },
      {
        id: "uni-mcp.open",
        label: tr("palette.uniMcp.open"),
        category: tr("palette.category.action"),
        icon: Network,
        keywords: ["uni", "mcp", "connect"],
        run: () => setUniMcpOpen(true),
      },
      {
        id: "routines.open", shortcut: hint("routines"),
        ...commandName("palette.routines.open", ["routine", "schedule", "cron", "ていきじっこう"]),
        category: tr("palette.category.action"),
        icon: CalendarClock,
        run: () => setRoutinesOpen(true),
      },
      {
        id: "rc.open",
        label: tr("palette.rc.open"),
        category: tr("palette.category.action"),
        icon: Smartphone,
        keywords: ["remote", "control", "phone", "official"],
        run: () => setRcOpen(true),
      },
      {
        id: "outside.open",
        label: tr("outside.title"),
        category: tr("palette.category.action"),
        icon: Smartphone,
        keywords: ["MCP", "stdio", "connect", "external", "外部アプリ"],
        run: showOutside,
      },
      {
        id: "devices.open",
        label: tr("devices.title"),
        category: tr("palette.category.action"),
        icon: Smartphone,
        keywords: ["device", "PC", "phone", "connect", "UNIHUB", "サインイン", "スマホ", "引き継ぎ"],
        run: () => { void showDevices(); },
      },
      {
        id: "walkthrough.replay",
        ...commandName("palette.walkthrough.replay", ["walkthrough", "tutorial", "onboarding", "オンボ"]),
        category: tr("palette.category.help"),
        description: tr("palette.walkthrough.replay.desc"),
        icon: Sparkles,
        run: () => {
          resetWalkthrough();
          setWalkthroughOpen(true);
        },
      },
      {
        id: "whatsnew.show",
        ...commandName("palette.whatsnew.show", ["whats new", "release", "リリース", "新機能"], { version: UNICREW_VERSION }),
        category: tr("palette.category.help"),
        icon: Sparkles,
        run: () => {
          resetWhatsNew();
          setWhatsNewOpen(true);
        },
      },
      {
        id: "app.update",
        ...commandName("appmenu.checkUpdates", ["update", "version", "更新", "最新版", "バージョン"]),
        label: updateName,
        category: tr("palette.category.help"),
        icon: Download,
        run: findUpdate,
      },
      {
        id: "feedback.open",
        ...commandName("palette.feedback.open", ["feedback", "survey", "要望", "感想"]),
        category: tr("palette.category.help"),
        icon: Send,
        run: openFeedback,
      },
      {
        id: "trust.list",
        label: tr("palette.trust.list"),
        category: tr("palette.category.help"),
        description: tr("palette.trust.list.desc"),
        icon: HelpCircle,
        keywords: ["trust", "trusted", "workspace", "信頼"],
        run: async () => {
          const list = await import("@/lib/trust").then((m) =>
            m.listTrustedWorkspaces(),
          );
          if (list.length === 0) {
            alert(tr("page.alert.noTrustedFolders"));
          } else {
            alert(tr("page.alert.trustedFoldersList", { list: list.join("\n") }));
          }
        },
      },
      {
        id: "otel.status",
        label: tr("palette.otel.status"),
        category: tr("palette.category.help"),
        description: tr("palette.otel.status.desc"),
        icon: HelpCircle,
        keywords: ["otel", "observability", "telemetry", "観測", "ログ"],
        run: async () => {
          try {
            const { observabilityStatus } = await import("@/lib/observability");
            const state = await observabilityStatus();
            alert(state.available ? tr("page.alert.otelStatus", {
              state: tr(state.active ? "page.alert.otelActive" : "page.alert.otelInactive"),
            }) : tr("page.alert.otelEndpointUnset"));
          } catch {
            alert(tr("measure.failed"));
          }
        },
      },
      {
        id: "github.open",
        label: tr("palette.github.open"),
        category: tr("palette.category.help"),
        icon: Github,
        run: () =>
          void openOutside("https://github.com/takayukiyukii-commits/unicrew"),
      },
      {
        id: "issues.open",
        label: tr("palette.issues.open"),
        category: tr("palette.category.help"),
        icon: Bug,
        run: () =>
          void openOutside("https://github.com/takayukiyukii-commits/unicrew/issues"),
      },
      // 前のチャットは、一度開いていれば隠れていても動いている。止める・探す操作をどの画面からも選べるようにする。
      ...(paletteOpen ? classicCommands.current?.() ?? [] : []),
    ];


  const menuDefs: MenuDef[] = [
    { id: "file", label: tr("menu.file"), items: [
      { label: tr("preferred.choose"), shortcut: hint("preferred"), onSelect: () => void chooseFile(true) },
      { label: tr(maySearch ? "find.name" : "editor.open"), shortcut: hint("file"), onSelect: searchNames },
      { label: tr("menu.file.openWorkspace"), onSelect: () => { setExplorerOpen(true); void handlePickExplorerFolder(); } },
      { label: tr("menu.file.uniMcp"), onSelect: () => setUniMcpOpen(true) },
      { label: tr("menu.file.routines"), shortcut: hint("routines"), onSelect: () => setRoutinesOpen(true) },
      { label: tr("menu.file.remoteControl"), onSelect: () => setRcOpen(true) },
      { label: tr("devices.title"), onSelect: () => { void showDevices(); } },
      { label: tr("outside.title"), onSelect: showOutside },
      { label: tr("menu.file.aiGuard"), onSelect: () => setAiGuardOpen(true) },
      { divider: true },
      { label: tr("officeDelivery.freeSetup"), onSelect: () => startFreeMode() },
      { label: tr("menu.file.settings"), shortcut: hint("settings"), onSelect: () => openSetup() },
    ] },
    { id: "edit", label: tr("menu.edit"), items: [
      ...(chatShell ? [{ label: tr("keys.copyReference"), shortcut: hint("copyReference"), onSelect: () => { runChatAction("copyReference"); } }] : []),
      { label: tr("menu.edit.copy"), shortcut: "Ctrl+C", onSelect: () => { document.execCommand("copy"); } },
      { label: tr("menu.edit.paste"), shortcut: "Ctrl+V", onSelect: () => { document.execCommand("paste"); } },
      ...(maySearch ? [{ label: tr("find.project"), shortcut: hint("projectFind"), onSelect: searchFiles }] : []),
      { label: tr("menu.edit.selectAll"), shortcut: "Ctrl+A", onSelect: () => { document.execCommand("selectAll"); } },
    ] },
    { id: "view", label: tr("menu.view"), items: [
      { label: tr("keys.palette"), shortcut: hint("palette"), onSelect: () => setPaletteOpen(true) },
      { label: tr("sidebar.office"), shortcut: hint("office"), onSelect: () => setMainView("office") },
      { label: tr("sidebar.terminal"), shortcut: hint("terminal"), onSelect: () => setMainView("terminal") },
      { label: tr("sidebar.runner"), shortcut: hint("runner"), onSelect: () => setMainView("runner") },
      { label: tr("sidebar.chat"), shortcut: hint("classic"), onSelect: () => setMainView("classic") },
      { label: tr("sidebar.addons"), shortcut: hint("addons"), onSelect: () => setMainView("addons") },
      { label: tr("sidebar.explorer"), shortcut: hint("explorer"), onSelect: () => setExplorerOpen((value) => !value) },
    ] },
    { id: "help", label: tr("menu.help"), items: [
      { label: tr("palette.walkthrough.replay"), onSelect: () => { resetWalkthrough(); setWalkthroughOpen(true); } },
      { label: tr("palette.whatsnew.show", { version: UNICREW_VERSION }), onSelect: () => setWhatsNewOpen(true) },
      { label: updateName, onSelect: findUpdate },
      { label: tr("menu.help.feedback"), onSelect: openFeedback },
      { label: tr("menu.help.github"), onSelect: () => { void openOutside("https://github.com/takayukiyukii-commits/unicrew"); } },
      { label: tr("menu.help.issues"), onSelect: () => { void openOutside("https://github.com/takayukiyukii-commits/unicrew/issues"); } },
      { label: tr("menu.help.version"), onSelect: () => alert(`UNICREW ${tr("app.beta")} v${appVersion}\n\n${tr("page.alert.versionInfo")}`) },
    ] },
  ];
  const toggleExplorer = () => { setExplorerOpen(!explorerOpen); if (explorerOpen) setSidebarManuallyExpanded(false); };
  const expandSidebar = () => { setSidebarHidden(false); setSidebarManuallyExpanded(true); };
  const sidebar = <Sidebar compactChat={chatShell} threads={threads} activeThreadId={activeId} mainView={mainView}
          onSelect={(id) => { setActiveId(id); setMainView("past"); }}
          onOpenOffice={() => setMainView("office")} onOpenTerminal={() => setMainView("terminal")}
          onOpenRunner={() => setMainView("runner")} runnerUnseen={runnerUnseen} onOpenClassic={() => setMainView("classic")}
          onOpenAddons={() => setMainView("addons")} onOpenSettings={() => openSetup()}
          onDelete={setDeleteId} explorerOpen={explorerOpen} onToggleExplorer={toggleExplorer}
          collapsed={sidebarCollapsed} onExpand={expandSidebar} />;

  return (
    <TimeProvider value={settings.timeFormat}>
    <ReadingProvider settings={settings}>
    <ChatProfile settings={settings}>
    <UpdateProvider value={availableUpdate}>
      <QuitShortcut enabled={hydrated && !shortcutOverlay && !paletteOpen && mainView !== "terminal"}
        mode={settings.confirmQuit} system={system} />
    <div data-chat-active={chatShell} className="h-screen w-screen flex flex-col bg-white overflow-hidden">
      <div inert={shortcutOverlay || paletteOpen} className="flex min-h-0 flex-1 flex-col">
      {/* 前のチャットのメニューは、その画面の操作を足して同じ場所に出す。 */}
      {!chatShell && (mainView === "classic" ? <div ref={setClassicMenu} /> : <AppMenuBar menus={menuDefs} />)}
      <UpdateBand />
      {pendingTerminal.length > 0 && <div className="max-h-[28vh] shrink-0 overflow-y-auto border-b border-amber-300 bg-amber-50 text-sm text-amber-950">
        {pendingTerminal.map((item) => {
          const ready = !!item.target && sameTarget(item.target, terminalTarget);
          return <div key={item.id} className="flex flex-wrap items-center gap-3 border-b px-4 py-2">
            <details className="min-w-0 flex-1 basis-64">
              <summary className="cursor-pointer break-all">
                {tr("terminalDock.unsent")} · <bdi>{item.target?.name ?? tr("palette.workspace.unset")}</bdi>
              </summary>
              <p className="break-all"><bdi>{item.target?.workspace}</bdi></p>
              <p>{item.target && !ready ? tr("terminalDock.original") : tr(`officeDelivery.${item.reason}`)}</p>
              <textarea aria-label={tr("terminalDock.unsent")} className="mt-1 w-full rounded border bg-white p-2" readOnly rows={4}
                value={item.text} onFocus={(e) => e.currentTarget.select()} />
            </details>
            {ready && <button type="button" className="underline" onClick={() => {
              setMainView("office");
              const reason = sendTerminalRequest(item, terminalTarget);
              setPendingTerminal((items) => reason === "accepted" ? items.filter((v) => v.id !== item.id) :
                items.map((v) => v.id === item.id ? { ...v, reason } : v));
            }}>{tr("officeDelivery.retry")}</button>}
            <button type="button" className="underline" onClick={async () => {
              if (await askUser(tr("terminalDock.discard"))) setPendingTerminal((items) => items.filter((v) => v.id !== item.id));
            }}>{tr("common.close")}</button>
          </div>;
        })}
      </div>}
      {deliveryError && <div role="alert" className="shrink-0 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm flex flex-wrap items-center gap-3">
        <span>{tr(`officeDelivery.${deliveryError}`)}</span>
        <button type="button" className="underline" onClick={() => setMainView("office")}>{tr("past.openOffice")}</button>
        <button type="button" className="underline" onClick={() => setDeliveryError(null)}>{tr("common.close")}</button>
      </div>}
      <div className="relative flex-1 min-h-0 flex">
        {!chatShell && mainView !== "classic" && sidebar}
        {filesOverlay && <div aria-hidden className="crew-files-backdrop" onClick={() => setExplorerOpen(false)} />}
        {explorerOpen && <ExplorerPanel overlay={filesOverlay} workspace={explorerPath} restricted={!!explorerPath && restrictedWorkspaces.has(explorerPath)}
          onPickWorkspace={() => void handlePickExplorerFolder()} onClose={() => setExplorerOpen(false)}
          onAddToChat={addFromExplorer}
          onSelectFile={(path) => openListedFile(path).catch(error => {
            console.warn("ファイルを開けませんでした", error instanceof Error ? error.name : "editor");
            showToast(tr("find.openFailed"), "error");
          })} />}
        {/* 表示を切り替えても会話とターミナルを取り外さず、進行中の仕事を保つ。 */}
        <div ref={workArea} inert={filesOverlay} className={mainView === "office" || mainView === "terminal" ?
          "flex min-h-0 min-w-0 flex-1" + (below ? " flex-col" : "") : "hidden"}>
        <div data-key-region={chatShell ? undefined : "office"} className={mainView === "office" ? "relative flex-1 min-w-0 min-h-0" : "hidden"}>
          <OfficeView firstProvider={hasOffice ? undefined : firstProvider} chatAction={chatAction} chatJump={chatJump} navigation={chatShell ? {
              hint,
              menu: <UpdateMarked><ChatMenu menus={menuDefs} /></UpdateMarked>, tools: sidebar, sidebar: chatSidebar, findKey: hint("threadFind"),
              projectFindKey: hint("projectFind"), onProjectFind: maySearch ? searchFiles : undefined,
              explorer: explorerOpen, onExplorer: () => setExplorerOpen((v) => !v),
              below, onTerminal: hasTerminal ? () => below ? setDockTarget(null) : openTerminal("bottom") : undefined,
              pickFolder: () => { setExplorerOpen(true); void handlePickExplorerFolder(); },
            } : undefined}
            onAutomationChange={setAutomation} onOpenAutomation={() => setSettingsView("automation")} quoteTerminal={quoteTerminal} addFileToChat={addFileToChat} onTerminalMember={setMember} openMemberTerminal={hasTerminal ? () => openTerminal("bottom") : undefined} onTerminalTarget={setTerminalTarget} terminalBeside={docked && !below} onHideSideTerminal={() => setDockTarget(null)} onDockTerminal={canDock ? () => openTerminal("side") : undefined} createChat={createChat} addSession={addSession} regenerateTitle={regenerateTitle} restartAgent={restartAgent} onReloadTarget={setReloadTarget} onShortcutProjectChange={setShortcutProject} stopWorkflow={stopWorkflow} routineWorkspace={routineWorkspace} onConversationChange={setConversationId} active={mainView === "office"} settings={settings} onWorkspaceChange={handleOfficeWorkspaceChange}
            shortcutsBlocked={shortcutOverlay || paletteOpen || filesOverlay}
            onPrepareAi={(id) => openSetup("setup", id && PROVIDER_CATEGORY[id])} onFreeAi={() => startFreeMode()} />
        </div>
        <div ref={terminalRegion} data-key-region="terminal" data-docked={docked}
          className={below ? "flex h-[40%] min-h-0 shrink-0 flex-col border-t bg-[#faf9f6]" :
            docked ? "flex w-[46%] min-w-0 shrink-0 flex-col border-l bg-[#faf9f6]" :
            mainView === "terminal" ? "flex min-h-0 min-w-0 flex-1 flex-col bg-[#faf9f6]" : "hidden"}>
          {(hasTerminal || dockTarget) && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b bg-white px-2 py-1 text-xs text-slate-800">
            {docked && <span className="mr-auto">{tr("terminalDock.folder")}</span>}
            {canShowBelow && !below && <button type="button" className="rounded border px-2 py-1 hover:bg-slate-100"
              onClick={() => openTerminal("bottom")}>{tr("terminalDock.below")}</button>}
            {canDock && (!docked || below) && <button type="button" className="rounded border px-2 py-1 hover:bg-slate-100"
              onClick={() => openTerminal("side")}>{tr("terminalDock.tile")}</button>}
            {docked && <button type="button" ref={dockButton} className="rounded border px-2 py-1 font-semibold hover:bg-slate-100"
              onClick={() => setMainView("terminal")}>{tr("terminalDock.max")}</button>}
            {(dockTarget || (hasTerminal && mainView === "terminal")) && <button type="button" className="rounded border px-2 py-1 hover:bg-slate-100"
              onClick={hideTerminal}>{tr("terminalDock.hide")}</button>}
          </div>}
          {/* 端末はデスクトップ接続と保存済みの分割数が分かってから一度だけ組み立てる。 */}
          {clientReady && <TerminalPanes selectTerminal={selectTerminal} showExistingPane={showExistingPane} onPageSwitch={onPageSwitch} workspace={workspace} worktrees={[]} onSendToAi={handleTerminalTextToAi} onWorkDone={handleTerminalWorkDone} />}
        </div>
        </div>
        {/* RUNner も置いたまま隠す。ほかの画面を見ている間も、仕事が始まった知らせを受け取る。 */}
        <div data-key-region="runner" className={mainView === "runner" ? "flex min-h-0 min-w-0 flex-1 bg-[#faf9f6]" : "hidden"}>
          <RunnerView active={mainView === "runner"} onUnseenChange={setRunnerUnseen} />
        </div>
        {(classicSeen || mainView === "classic") && <ClassicChat active={mainView === "classic"} blocked={pageOverlay || paletteOpen}
          threads={threads} setThreads={setThreads} settings={settings} appVersion={appVersion}
          onSettings={(patch) => setSettings(updateSettings(patch).settings)}
          request={classicRequest} onShow={() => setMainView("classic")} onOpenSettings={openSetup} onStartFreeMode={() => startFreeMode(true)}
          onDelete={setDeleteId} pickFolder={pickTrusted} onRememberWorkspace={rememberWorkspace} onActiveWorkspace={setClassicWorkspace}
          onOverlay={setClassicOverlay} characterRevision={characterRevision} menus={menuDefs} menuSlot={classicMenu}
          commands={classicCommands} release={releaseClassic}
          navigation={{
            mainView, runnerUnseen, explorerOpen, collapsed: sidebarCollapsed,
            onOpenOffice: () => setMainView("office"), onOpenTerminal: () => setMainView("terminal"),
            onOpenRunner: () => setMainView("runner"), onOpenAddons: () => setMainView("addons"),
            onToggleExplorer: toggleExplorer, onExpand: expandSidebar,
          }} />}
        {mainView === "past" && <PastConversation format={settings} thread={threads.find((thread) => thread.id === activeId) ?? null}
          onOpenOffice={() => setMainView("office")} onContinue={(threadId) => askClassic({ kind: "open", threadId })} />}
        {mainView === "addons" && <main data-key-region="addons" className="flex-1 min-w-0 min-h-0 overflow-y-auto bg-white">
          <div className="max-w-5xl mx-auto px-6 py-8">
            <header className="mb-6"><h1 className="text-[22px] font-bold">{tr("page.addons.title")}</h1>
              <p className="text-sm text-[var(--color-muted)]">{tr("page.addons.subtitle1")}<br />{tr("page.addons.subtitle2")}</p></header>
            <AddonsSection key={addonsTab} initialTab={addonsTab} workspace={workspace} advancedMode={settings.advancedMode ?? false}
              autoCheckAddonUpdates={settings.autoCheckAddonUpdates ?? true} autoApplyAddonUpdates={settings.autoApplyAddonUpdates ?? false}
              onAdvancedModeChange={(advancedMode) => { const r = updateSettings({ advancedMode }); setSettings(r.settings); }} />
          </div>
        </main>}
      </div>
      </div>
      <PasteGuardHost />
      <PushToTalk />
      <SettingsModal activity={{ id: chatShell ? conversationId : null, workspace: officeWorkspace, status: backgroundStatus }}
        automation={automation} showAutomation={settingsView === "automation"} shortcutProject={shortcutProject} open={settingsOpen} showProviders={settingsView === "setup"} showUpdate={settingsView === "update"} appUpdate={appUpdate} settings={settings} onClose={() => setSettingsView("closed")}
        forceOpenCategory={setupCategory} forceOpenAccordionKey={setupTick} onCharactersChanged={() => setCharacterRevision((n) => n + 1)}
        onAddSession={(session) => addSession.current?.(session) ?? "failed" /* plainwords-ok 保存結果の値。画面では AcpSessions が保存できない理由と対処を示す。 */}
        onOpenAiGuard={() => { setSettingsView("closed"); setAiGuardOpen(true); }}
        onOpenRoutines={() => { setSettingsView("closed"); setRoutinesOpen(true); }} onSave={(next, base) => {
        // 変わった項目だけを、保存されている最新に重ねる（古い画面の全体で、別の所で変えた値を戻さない＝R1）。
        // 末尾の［保存］は開いたときの値を base に渡す（開いている間に別の所で変えた値を戻さない）
        const r = saveChanges(base ?? settings, next);
        setSettings(r.settings);
        return r.ok;
      }} />
      <FreeModeWizard open={freeModeOpen} onClose={() => setFreeModeOpen(false)} onCompleted={() => {
        setFreeModeOpen(false);
        if (freeFromClassic.current) askClassic({ kind: "free" });
        else setMainView("office");
      }} />
      <AiGuardModal open={aiGuardOpen} onClose={() => setAiGuardOpen(false)} onAsk={askAiGuard} />
      {feedbackOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label={tr("palette.feedback.open")}>
        <div className="max-h-full w-full max-w-2xl overflow-y-auto">
          <FeedbackCard appVersion={appVersion} userMessageCount={countUserMessages(threads)} onClose={() => setFeedbackOpen(false)} />
        </div>
      </div>}
      <UniMcpModal open={uniMcpOpen} onClose={() => setUniMcpOpen(false)} />
      {hydrated && <WorkflowTracker />}
      <RoutinesModal workflows={settings.workflows === true} stopWorkflow={(id, job) => stopWorkflow.current?.(id, job) ?? false}
        createWorkspace={(source, title) => routineWorkspace.current?.(source, title) ?? Promise.resolve(null)} conversationId={conversationId} open={routinesOpen} onRunNow={(text, target, scheduled) => deliverToOffice(text, { target, scheduled })} onClose={() => setRoutinesOpen(false)} />
      <RemoteControlModal open={rcOpen} onClose={() => setRcOpen(false)} workspace={workspace} />
      <DevicesPanel />
      <OutsidePanel />
      {activeLookup && (activeLookup.names
        ? <FileNamePicker folder={activeLookup.folder} dismiss={() => setProjectLookup(null)} browse={() => void chooseFile()} />
        : <ProjectSearch folder={activeLookup.folder} dismiss={() => setProjectLookup(null)} />)}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={paletteCommands} />
      <LanguagePickerModal open={languagePickerOpen} onClose={() => {
        setLanguagePickerOpen(false);
        if (!isWalkthroughDone()) { markFirstRunSeen(); setWalkthroughOpen(true); }
        else if (shouldShowWhatsNew()) setWhatsNewOpen(true);
      }} />
      <Walkthrough onConnect={(category) => openSetup("setup", category)} onFree={() => startFreeMode()}
        onStart={hasOffice ? undefined : (provider) => {
          if (!loadOffices().length) setFirstProvider(provider);
          setMainView("office");
        }} open={walkthroughOpen} onClose={() => setWalkthroughOpen(false)} onOpenOffice={() => setMainView("office")} onOpenChat={() => setMainView("classic")} />
      <WhatsNewModal open={whatsNewOpen} onClose={() => setWhatsNewOpen(false)} />
      <NoticeHost />
      <TrustPromptModal open={!!trustPrompt} path={trustPrompt?.path ?? null}
        onTrust={() => trustPrompt?.resolve("trusted")} onRestricted={() => trustPrompt?.resolve("restricted")} onCancel={() => trustPrompt?.resolve("cancel")} />
      {deleteId && <div className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="past-delete-title">
        <div className="bg-white rounded-xl p-6 max-w-md space-y-4">
          <h2 id="past-delete-title" className="font-bold">{tr("past.deleteTitle")}</h2>
          <p className="break-words">{tr("past.deleteConfirm", { title: threads.find((thread) => thread.id === deleteId)?.title ?? "" })}</p>
          {(deleteStuck || deleting === "stopping") && <p role="status" className="break-words text-sm">{tr(deleteStuck ? "classic.deleteStuck" : "classic.deleteWaiting")}</p>}
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" disabled={deleting === "removing"} onClick={closeDelete}>{tr("common.cancel")}</button>
            {deleteStuck && <button type="button" disabled={deleting === "removing"} onClick={() => void handleDelete(true)} className="rounded border border-red-600 px-3 py-2 text-red-700">{tr("classic.deleteForce")}</button>}
            <button type="button" disabled={!!deleting} onClick={() => void handleDelete()} className="rounded bg-red-600 text-white px-3 py-2 disabled:opacity-40">{tr("sidebar.deleteThread")}</button>
          </div>
        </div>
      </div>}
    </div>
    </UpdateProvider>
    </ChatProfile>
    </ReadingProvider>
    </TimeProvider>
  );
}
