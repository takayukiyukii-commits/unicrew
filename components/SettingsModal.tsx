"use client";

import { SettingGroup, SettingRow, SettingTile } from "@/components/SettingsLayout";
import { CircleCheck } from "lucide-react";
import { Measurements } from "./Measurements";
import { DocumentLicenses } from "./DocumentLicenses";

import { BetaBadge } from "@/components/BetaBadge";
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useSyncExternalStore } from "react";
import {
  X,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Sparkles,
  Key,
  Download,
  LogIn,
} from "lucide-react";
import { askUser } from "@/lib/ask-user";
import { HIDDEN_PROVIDERS, type AppSettings, type AuthMode, type Provider } from "@/lib/types";
import { PROVIDERS } from "@/lib/provider-registry";
import { isUsagePingEnabled, setUsagePingEnabled } from "@/lib/telemetry";
import {
  applyAppearance,
  isStandardChat,
  DEFAULT_APPEARANCE,
  normalizeTextScale,
  TEXT_SCALES,
  type AppearanceSettings,
} from "@/lib/appearance";
import {
  acpCliStatus,
  antigravityStatus,
  claudeStatus,
  cliVersions,
  codexStatus,
  geminiStatus,
  getApiKeyState,
  getOpenAiApiKeyState,
  forgetKey,
  type KeyState,
  installAcpCli,
  installClaudeCode,
  installCodex,
  installGemini,
  listenAcpInstallProgress,
  listenAntigravityLoginProgress,
  listenCliUpdate,
  listenCodexInstallProgress,
  listenCodexLoginProgress,
  listenGeminiInstallProgress,
  listenInstallProgress,
  listenLoginProgress,
  setApiKey,
  setOpenAiApiKey,
  startAntigravityLogin,
  startClaudeLogin,
  startCodexLogin,
  updateCli,
  type AcpCliAutoInstallProvider,
  type AcpCliProvider,
  type AcpCliStatus,
  type AntigravityStatus,
  type ClaudeStatus,
  type CliVersions,
  type CodexStatus,
  type GeminiStatus,
} from "@/lib/tauri";
import { InstallFailedFallback } from "@/components/InstallFailedFallback";
import clsx from "clsx";
import { sendMode, sendModifier } from "@/lib/office/composer-enter";
import { agentTitle } from "@/lib/office/agents";
import { AgentIcon, AgentMark, OfficialMark } from "./office/AgentIcon";
import { announcementLevel } from "@/lib/office/chat-announcements";
import { MicrophoneTest } from "./MicrophoneTest";
import { VoiceSettings } from "./VoiceSettings";
import { tapAvailable } from "@/lib/voice/system";
import { UserAvatar } from "./UserAvatar";
import {
  pickAndSaveAvatar,
  deleteAvatar,
  saveAvatarFromFile,
} from "@/lib/tauri";
import { CategoryDot } from "@/lib/providerVisuals";
import {
  categoryLabel,
  categoryDescription,
  type ProviderCategory,
} from "@/lib/providerCategories";
import { t as originalLabel, useTranslation, type Locale } from "@/lib/i18n";
import { tokenBudgets, validBudget } from "@/lib/office/token-budget";
import { turnModels, validTurnModel } from "@/lib/office/turn-model";
import { modelTitle } from "@/lib/office/model-options";
import { CloseConfirm } from "./CloseConfirm";
import { QuitSetting } from "./QuitShortcut";
import { chatWidth } from "@/lib/office/chat-layout";
import { PaletteSettings } from "./PaletteSettings";
import { SurfaceSettingsPanel } from "./SurfaceSettingsPanel";
import { ReadingSettings } from "./ReadingSettings";
import { TimeFormatSetting } from "./TimeFormat";
import { GitWritingSettings } from "./GitWritingSettings";
import { ShortWriterSettings } from "./ShortWriterSettings";
import { ModelListSettings } from "./ModelListSettings";
import { NewChatSettings } from "./NewChatSettings";
import { RecentWorkspaces } from "./RecentWorkspaces";
import { ConversationToolSettings } from "./ConversationToolSettings";
import { McpSettings } from "./McpSettings";
import { SkillSettings } from "./SkillSettings";
import { ProjectSettings } from "./ProjectSettings";
import { ConversationSettings } from "./ConversationSettings";
import { SideTabsSettings } from "./SideTabsSettings";
import { androidAvailable, AndroidSettings } from "./AndroidPreview";
import { BrowserSettings } from "./BrowserSettings";
import { BrowserAuthSettings } from "./browser-auth";
import { InspectionHistorySettings } from "./site-inspection/InspectionHistorySettings";
import { PreviewWidthSetting } from "./PreviewWidth";
import { fileOpenMode } from "@/lib/document-open";
import { PreferredEditorSetting } from "./PreferredEditorSetting";
import { ReviewSettings } from "./ReviewSettings";
import { AccountUsage } from "./AccountUsage";
import { DeviceUsage } from "./DeviceUsage";
import { PriceSettings } from "./PriceSettings";
import { CompactSettings } from "./CompactSettings";
import { CodexSpeedSettings } from "./CodexSpeedSettings";
import { CliProfiles } from "./CliProfiles";
import { CodexPlaceSettings } from "./CodexPlaceSettings";
import { ClaudeConnectionSettings } from "./ClaudeConnectionSettings";
import { ShortcutSettings } from "./ShortcutSettings";
import { normalizeForSearch, providerDestination } from "@/lib/settings-search";
import { ConversationAutomation, type AutomationControl } from "./ConversationAutomation";
import type { UnicrewUpdate } from "@/lib/use-unicrew-update";
import { DisplayNameSettings } from "./DisplayNameSettings";
import { SettingsNav, type SettingsSearchControl } from "@/components/SettingsNav";
import { archivedCount, onArchivedCount } from "@/lib/office/archive-jump";

// いまの状態では画面に出ない項目を検索で選んだときの行き先と、その理由（T3 と同じく、理由のある代替先へ移る）
const WHEN_HIDDEN: Partial<Record<string, { to?: string; reason: string }>> = {
  voiceLive: { to: "voiceInput", reason: "settingsNav.hidden.voiceLive" },
  codexWsl: { reason: "settingsNav.hidden.codexWsl" },
};

// Tab で止まる所（使えないもの・tabIndex -1 は除く）
const TAB_STOPS = ':is(a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex], [contenteditable="true"]):not([tabindex="-1"])';
import { ProviderSummary } from "@/components/ProviderOverview";
import { isTauri } from "@/lib/tauri";
import { CustomScreenSettings } from "./CustomScreenSettings";
import { cliStatus, listenCliStatus, setCliCommand, type CliStatus } from "@/lib/cli-command";
import { activityPolicy, backgroundPower, pauseReason } from "@/lib/background-activity";
import { BackgroundSettings, type ActivityView } from "./BackgroundSettings";
import { useProviderLogin } from "./useProviderLogin";
import { AntigravityCard } from "./AntigravityCard";
import { ProviderLogout } from "./ProviderLogout";
import { workingInTerminal } from "@/lib/sign-out";
import { AcpSessions, type AddSession } from "./AcpSessions";
import { appliesToInstalled, checkMinutes, CHECK_MINUTES, providerChecks, scheduleProviderCheck, statusReader, summarizeStatuses } from "@/lib/provider-refresh";
import { applyResets, plannedResets, SETTINGS_SECTIONS, type SettingsSectionId } from "@/lib/settings-registry";
import { CRASH_RESUME_KEY, KEEP_AWAKE_KEY, readOnByDefault, writeOnOff } from "@/lib/pane-work-state";
import { WorktreeSettings } from "./WorktreeSettings";
import { Diagnostics } from "./Diagnostics";
import { UNICREW_VERSION } from "@/lib/whatsnew";
import { showToast } from "@/lib/toast";

interface Props {
  shortcutProject?: string | null;
  activity?: ActivityView;
  automation?: AutomationControl | null;
  showAutomation?: boolean;
  showProviders?: boolean;
  /** アプリの更新の欄を開く */
  showUpdate?: boolean;
  /** 更新の確認と入れ替えの状態。持ち主は app/page.tsx（2か所で確認すると、結果が食い違う） */
  appUpdate: UnicrewUpdate;
  open: boolean;
  settings: AppSettings;
  onClose: () => void;
  /**
   * 保存。base＝変わったかを比べる元（省略時は最新の settings）。保存できたら true。
   * 末尾の［保存］は開いたときの値を base に渡す（別の所で変えた値を古い値で戻さない）
   */
  onSave: (s: AppSettings, base?: AppSettings) => boolean;
  /** AI に残っていた会話を、会話の一覧に足す */
  onAddSession?: AddSession;
  /** AI の守りの画面を開く */
  onOpenAiGuard?: () => void;
  /**
   * 「無料で試す」など特定セットアップに誘導する deep-link。
   * 指定されたカテゴリの CategoryAccordion を自動展開する。
   * 同じ値を渡しても展開を作り直したい場合は呼び出し側で counter を上げる
   * `forceOpenAccordionKey` を別に渡す（変化検出用）。
   */
  forceOpenCategory?: ProviderCategory | null;
  forceOpenAccordionKey?: number;
  /** 定期の仕事の画面を開く（12 定期の仕事） */
  onOpenRoutines?: () => void;
  /** 端末をつなぐ画面を開く（設定は閉じる） */
  onOpenDevices?: () => void;
  /** 会話の一覧の「対応済み」を開く（設定は閉じる） */
  onOpenArchive?: () => void;
}

type InstallStage = "idle" | "running" | "done" | "failed";

/** 完了イベントが来ないままボタンが押せなくなるのを防ぐ上限（Walkthrough と同じ値） */
const INSTALL_TIMEOUT_MS = 15 * 60 * 1000;

export function SettingsModal({
  shortcutProject = null,
  activity,
  automation,
  showAutomation = false,
  showProviders = false,
  showUpdate = false,
  appUpdate,
  open,
  settings,
  onClose,
  onSave,
  forceOpenCategory,
  forceOpenAccordionKey,
  onOpenRoutines,
  onOpenAiGuard,
  onOpenDevices,
  onOpenArchive,
  onAddSession,
}: Props) {
  const { locale, t: tr, setLocale: applyLocale } = useTranslation();
  // 非表示のページも維持して、キーの入力途中やインストールの進行状況を残す。
  const bodyRef = useRef<HTMLDivElement>(null);
  const [guardVersion, setGuardVersion] = useState(0);
  const projectAgent = useRef<() => void>(null);
  const projectPermission = useRef<() => void>(null);
  const [nameQuery, setNameQuery] = useState("");
  const [page, setPage] = useState<{ sec: SettingsSectionId; item?: string; query: string }>({ sec: "general", query: "" });
  const activeSec = page.sec;
  const jumpTo = useCallback((sec: SettingsSectionId, item?: string, query = "") => {
    setPage({ sec, item, query });
    setNameQuery(item === "displayNames" ? query : "");
  }, []);
  const noteRef = useRef<HTMLParagraphElement>(null);
  const flashTimer = useRef(0);
  const handled = useSyncExternalStore(onArchivedCount, archivedCount, () => null);
  // 理由を結んだ行。理由を消すときに aria-describedby からも外す
  const described = useRef<HTMLElement | null>(null);
  const clearNote = useCallback(() => {
    if (noteRef.current) noteRef.current.textContent = "";
    const el = described.current;
    described.current = null;
    if (!el) return;
    const rest = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((id) => id && id !== "settings-note");
    if (rest.length) el.setAttribute("aria-describedby", rest.join(" "));
    else el.removeAttribute("aria-describedby");
  }, []);
  // 理由を出したあとで本文の設定を変えたら（音声の入力先を切り替えた等）、古い理由を残さない
  useEffect(() => {
    const body = bodyRef.current;
    if (!open || !body) return;
    // 画像を外すなど、change を出さないボタンもあるので、押したときも消す
    body.addEventListener("change", clearNote);
    body.addEventListener("click", clearNote);
    return () => { body.removeEventListener("change", clearNote); body.removeEventListener("click", clearNote); };
  }, [open, clearNote]);
  useLayoutEffect(() => {
    if (!open || !bodyRef.current) return;
    bodyRef.current.scrollTop = 0;
    clearNote();
    let reason = "";
    // 検索で選んだ行は、フォーカスを移したうえで少しのあいだ枠で示す（動きを減らす設定では動かさない）
    const flash = (el: HTMLElement) => {
      bodyRef.current?.querySelectorAll("[data-settings-flash]").forEach((old) => old.removeAttribute("data-settings-flash"));
      el.setAttribute("data-settings-flash", "");
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => el.removeAttribute("data-settings-flash"), 1600);
    };
    let { item } = page;
    const { query } = page;
    const ai = item === "providers" ? providerDestination(query) : undefined;
    if (ai && bodyRef.current) {
      const group = bodyRef.current.querySelector<HTMLDetailsElement>('[data-ai-group="' + ai.group + '"]');
      // 認証方式で隠れている項目を探しても、本人に代わって設定を変えない。
      if (!group) item = "authMode";
      else {
        group.open = true;
        const row = group.querySelector<HTMLElement>('[data-ai-row="' + ai.id + '"]') ?? group.querySelector("summary");
        const more = row?.closest<HTMLDetailsElement>("details[data-manual-agents]");
        if (more) more.open = true;
        row?.scrollIntoView({ block: "center" });
        row?.focus({ preventScroll: true });
        if (row) flash(row);
        return;
      }
    }
    const lookup = (id: string) => bodyRef.current?.querySelector<HTMLElement>('[data-testid="setting-' + id + '"]');
    let target = item ? lookup(item) : undefined;
    if (item === "apiKey") {
      const q = normalizeForSearch(query);
      const claude = /anthropic|claude|くろーど/.test(q);
      const voice = /openai|音声|voice/.test(q);
      if (claude !== voice) target = voice ? lookup("voiceKey") : lookup("claudeKey") ?? lookup("authMode");
    }
    // 自分の画像を使っている間は、文字と背景色を変える欄が隠れる。画像は外さない。
    if (!target && (item === "userEmoji" || item === "userAccent")) {
      target = lookup("userAvatar");
      if (target) reason = "settingsNav.hidden.avatar";
    }
    // いまの状態では出ない項目は、理由を出して代わりの行へ（代わりが無ければ節の先頭）
    if (!target && item && item !== "providers") {
      const hidden = WHEN_HIDDEN[item];
      reason = hidden?.reason ?? "settingsNav.hidden.other";
      if (hidden?.to) target = lookup(hidden.to);
      // 代わりの行が無ければ、いまの節の先頭の見出しへ
      if (!target) {
        const sec = bodyRef.current?.querySelector<HTMLElement>('[data-settings-sec="' + page.sec + '"]');
        target = sec?.querySelector<HTMLElement>("h3, h4, legend") ?? sec ?? undefined;
        if (target && !target.hasAttribute("tabindex")) target.tabIndex = -1;
      }
    }
    if (reason && noteRef.current) noteRef.current.textContent = tr(reason);
    if (target?.matches(":disabled")) target = target.closest<HTMLElement>("label,section") ?? target;
    if (target) {
      // 音声の鍵など、検索上の分類と実際に入力するページが違う場合もある。
      const owner = target.closest<HTMLElement>("[data-settings-sec]")?.dataset.settingsSec;
      if (owner && owner !== page.sec) {
        setPage({ ...page, sec: owner as SettingsSectionId });
        return;
      }
      for (let details = target.closest("details"); details; details = details.parentElement?.closest("details") ?? null) {
        details.open = true;
      }
      if (!target.hasAttribute("tabindex") && target.matches("label,section")) target.tabIndex = -1;
      if (reason) {
        const ids = (target.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
        if (!ids.includes("settings-note")) target.setAttribute("aria-describedby", [...ids, "settings-note"].join(" "));
        described.current = target;
      }
      target.scrollIntoView?.({ block: "center" });
      target.focus({ preventScroll: true });
      flash(target);
      return;
    }
  }, [open, page, tr, clearNote]);
  useEffect(() => {
    if (open && showProviders) jumpTo("ai", "providers");
    else if (open && showAutomation) jumpTo("permissions", "automation");
    else if (open && showUpdate) jumpTo("about", "selfUpdate");
    else if (open && forceOpenCategory) jumpTo("ai", "providers");
  }, [open, showProviders, showAutomation, showUpdate, forceOpenCategory, forceOpenAccordionKey, jumpTo]);

  // 幅が変わって一覧が上に移ると、検索から選んだ項目も画面の外へ動く。
  // 自分でスクロールして離れた場合は、元の場所に引き戻さない。
  useEffect(() => {
    const body = bodyRef.current;
    if (!open || !body) return;
    let width = body.clientWidth;
    let height = body.clientHeight;
    let visible: HTMLElement | null = null;
    const remember = () => {
      if (width !== body.clientWidth || height !== body.clientHeight) return;
      const field = document.activeElement;
      if (!(field instanceof HTMLElement) || !body.contains(field)) { visible = null; return; }
      const rect = field.getBoundingClientRect();
      const area = body.getBoundingClientRect();
      visible = rect.bottom > area.top && rect.top < area.bottom ? field : null;
    };
    const resize = () => {
      width = body.clientWidth;
      height = body.clientHeight;
      if (visible && document.activeElement === visible && body.contains(visible)) {
        const rect = visible.getBoundingClientRect();
        const area = body.getBoundingClientRect();
        if (rect.top < area.top || rect.bottom > area.bottom) visible.scrollIntoView({ block: "center" });
      }
      remember();
    };
    remember();
    body.addEventListener("focusin", remember);
    body.addEventListener("scroll", remember);
    window.addEventListener("resize", resize);
    return () => {
      body.removeEventListener("focusin", remember);
      body.removeEventListener("scroll", remember);
      window.removeEventListener("resize", resize);
    };
  }, [open]);

  const [authMode, setAuthMode] = useState<AuthMode>(settings.authMode);
  // 外観は手元に写さず、いま保存されている設定から読む（別の窓で変えた項目を、古い値で上書きしないため）
  const appearance: AppearanceSettings = settings.appearance ?? DEFAULT_APPEARANCE;
  // 匿名の起動情報を送るか。localStorage はSSR時に読めないので、
  // 既定（オン）で描いてからマウント後に実際の値へ合わせる
  const [usagePing, setUsagePing] = useState<boolean>(true);
  useEffect(() => {
    setUsagePing(isUsagePingEnabled());
  }, []);
  const [apiKey, setApiKeyLocal] = useState("");
  const [openaiKey, setOpenaiKeyLocal] = useState("");
  const [status, setStatus] = useState<ClaudeStatus | null>(null);
  const [cxStatus, setCxStatus] = useState<CodexStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [versions, setVersions] = useState<CliVersions | null>(null);
  const [updatingCli, setUpdatingCli] = useState<"claude" | "codex" | null>(null);
  const [updateLine, setUpdateLine] = useState("");
  const [installStage, setInstallStage] = useState<InstallStage>("idle");
  const [installLine, setInstallLine] = useState("");
  const [cxInstallStage, setCxInstallStage] = useState<InstallStage>("idle");
  const [cxInstallLine, setCxInstallLine] = useState("");
  const [gmStatus, setGmStatus] = useState<GeminiStatus | null>(null);
  const [agStatus, setAgStatus] = useState<AntigravityStatus | null>(null);
  const showAntigravity = !HIDDEN_PROVIDERS.has("antigravity");
  const [gmInstallStage, setGmInstallStage] = useState<InstallStage>("idle");
  const [gmInstallLine, setGmInstallLine] = useState("");
  // ACP / ローカル LLM 系（Goose / OpenCode / Ollama / codex-acp / kiro / qwen）の status + install 進捗。
  // - 自動インストール対応の 5 種（opencode/ollama/codex-acp/qwen/grok）は stage/line も使う
  // - 手動インストール限定（goose/kiro/kimi/cursor/pi/muse/fx）は status のみ参照
  type AcpCliState = {
    status: AcpCliStatus | null;
    startedAt?: number;
    stage: InstallStage;
    line: string;
  };
  const initialAcpState: Record<AcpCliProvider, AcpCliState> = {
    goose: { status: null, stage: "idle", line: "" },
    opencode: { status: null, stage: "idle", line: "" },
    ollama: { status: null, stage: "idle", line: "" },
    "codex-acp": { status: null, stage: "idle", line: "" },
    kiro: { status: null, stage: "idle", line: "" },
    qwen: { status: null, stage: "idle", line: "" },
    kimi: { status: null, stage: "idle", line: "" },
    grok: { status: null, stage: "idle", line: "" },
    cursor: { status: null, stage: "idle", line: "" },
    pi: { status: null, stage: "idle", line: "" },
    muse: { status: null, stage: "idle", line: "" },
    fx: { status: null, stage: "idle", line: "" },
  };
  const [acpStates, setAcpStates] =
    useState<Record<AcpCliProvider, AcpCliState>>(initialAcpState);
  const updateAcpState = useCallback(
    (provider: AcpCliProvider, patch: Partial<AcpCliState>) => {
      setAcpStates((prev) => ({
        ...prev,
        [provider]: { ...prev[provider], ...patch },
      }));
    },
    [],
  );
  /** 開くたび・閉じるたびに進める番号（古い「閉じる」の処理が、開き直した窓を閉じないように） */
  const latestSettings = useRef(settings);
  latestSettings.current = settings;
  const openGenRef = useRef(0);
  const latestQuery = useRef(0);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [readStatus] = useState(statusReader);
  const [checks] = useState(() => providerChecks(async (versionsToo) => {
    const generation = openGenRef.current;
    setRefreshing(true);
    try {
      if (versionsToo) {
        // 最新版の問い合わせだけ遅いときも手元の一覧は先に出す。
        const request = ++latestQuery.current;
        setVersions(null);
        void cliVersions().then((value) => {
          if (generation === openGenRef.current && request === latestQuery.current) setVersions(value);
        }, () => {
          if (generation === openGenRef.current && request === latestQuery.current) {
            console.warn("最新版を確認できなかったため、手元の版だけ表示します");
          }
        });
      }
      // 定期確認では最新版を問い合わせない。失敗した項目を、前の「使えます」のままにしない。
      const results = await Promise.allSettled([
        readStatus("claude", claudeStatus),
        readStatus("codex", codexStatus),
        readStatus("gemini", geminiStatus),
        readStatus("goose", () => acpCliStatus("goose")),
        readStatus("opencode", () => acpCliStatus("opencode")),
        readStatus("ollama", () => acpCliStatus("ollama")),
        readStatus("codex-acp", () => acpCliStatus("codex-acp")),
        readStatus("kiro", () => acpCliStatus("kiro")),
        readStatus("qwen", () => acpCliStatus("qwen")),
        readStatus("kimi", () => acpCliStatus("kimi")),
        readStatus("grok", () => acpCliStatus("grok")),
        readStatus("cursor", () => acpCliStatus("cursor")),
        showAntigravity ? readStatus("antigravity", antigravityStatus) : null,
        readStatus("pi", () => acpCliStatus("pi")),
        readStatus("muse", () => acpCliStatus("muse")),
        readStatus("fx", () => acpCliStatus("fx")),
      ]);
      if (generation !== openGenRef.current) return;
      const val = <T,>(i: number): T | null =>
        results[i].status === "fulfilled"
          ? ((results[i] as PromiseFulfilledResult<T>).value as T)
          : null;
      const c = val<Awaited<ReturnType<typeof claudeStatus>>>(0);
      const x = val<Awaited<ReturnType<typeof codexStatus>>>(1);
      const g = val<Awaited<ReturnType<typeof geminiStatus>>>(2);
      setStatus(c);
      setCxStatus(x);
      setGmStatus(g);
      setAgStatus(val<AntigravityStatus | null>(12));
      const acpAt = (i: number) =>
        val<Awaited<ReturnType<typeof acpCliStatus>>>(i);
      setAcpStates((prev) => ({
        goose: { ...prev.goose, status: acpAt(3) },
        opencode: { ...prev.opencode, status: acpAt(4) },
        ollama: { ...prev.ollama, status: acpAt(5) },
        "codex-acp": {
          ...prev["codex-acp"],
          status: acpAt(6),
        },
        kiro: { ...prev.kiro, status: acpAt(7) },
        qwen: { ...prev.qwen, status: acpAt(8) },
        kimi: { ...prev.kimi, status: acpAt(9) },
        grok: { ...prev.grok, status: acpAt(10) },
        cursor: { ...prev.cursor, status: acpAt(11) },
        pi: { ...prev.pi, status: acpAt(13) },
        muse: { ...prev.muse, status: acpAt(14) },
        fx: { ...prev.fx, status: acpAt(15) },
      }));
      setCheckedAt(new Date());
    } finally {
      setRefreshing(false);
    }
  }));
  const refreshStatus = checks.refresh;
  const { minutes, pauseBattery, pauseSaving } = activityPolicy(settings);
  const presetMinutes = activityPolicy({ backgroundActivity: settings.backgroundActivity }).minutes;
  const installing = [installStage, cxInstallStage, gmInstallStage, ...Object.values(acpStates).map((s) => s.stage)].includes("running");
  const claudeLogin = useProviderLogin({
    provider: "claude", open, listen: listenLoginProgress, launch: startClaudeLogin, status: claudeStatus, refresh: checks.afterLogin,
  });
  const codexLogin = useProviderLogin({
    provider: "codex-acp", open, listen: listenCodexLoginProgress, launch: startCodexLogin, status: codexStatus, refresh: checks.afterLogin,
  });
  const { stage: loginStage, url: loginUrl, start: startLogin } = claudeLogin;
  const { stage: cxLoginStage, url: cxLoginUrl, start: startCxLogin } = codexLogin;
  // やり直すと、今のログインが外れる。何が起きるかを見せてから始める。
  const loginAgain = async (provider: "claude" | "codex") => {
    const codex = provider === "codex";
    if (!await askUser(`${tr("settings.loginAgain.title", { name: agentTitle(provider) })}\n\n${tr(codex ? "settings.loginAgain.codex" : "settings.loginAgain.claude")}`,
      { ok: tr("settings.loginAgain"), cancel: tr("common.cancel") })) return;
    // 作業中かどうかは選んだ後に見る（会話の AI は Rust が決める）。
    if (codex && workingInTerminal("codex-acp")) return showToast(tr("settings.loginAgain.busy"), "error");
    await (codex ? startCxLogin : startLogin)(true);
  };
  const antigravityLogin = useProviderLogin({
    provider: "antigravity", open, listen: listenAntigravityLoginProgress, launch: startAntigravityLogin, status: antigravityStatus, refresh: checks.afterLogin,
  });
  const signingIn = claudeLogin.pending || codexLogin.pending || antigravityLogin.pending;
  useEffect(() => {
    if (!open || !checkedAt || refreshing || installing || signingIn || updatingCli) return;
    return scheduleProviderCheck(minutes, checkedAt.getTime(), checks.local, isTauri() ? async () =>
      !pauseReason({ pauseBattery, pauseSaving }, await backgroundPower()) : undefined);
  }, [open, checkedAt, refreshing, installing, signingIn, updatingCli, minutes, checks, pauseBattery, pauseSaving]);

  // 🚨 「インストール中…」で永久に固まらないための保険。
  // done イベントを取りこぼすと、このモーダルは常駐マウントなので閉じて開き直しても
  // running のまま残り、再試行ボタンも手動コマンドも出ない（＝ユーザーが詰む）。
  // ① 実際に入っていたら done 扱い ② 15分でタイムアウトして failed（再試行できる状態）
  useEffect(() => {
    if (installStage === "running" && status?.installed) setInstallStage("done");
  }, [installStage, status?.installed]);
  useEffect(() => {
    if (cxInstallStage === "running" && cxStatus?.installed) setCxInstallStage("done");
  }, [cxInstallStage, cxStatus?.installed]);
  useEffect(() => {
    if (gmInstallStage === "running" && gmStatus?.installed) setGmInstallStage("done");
  }, [gmInstallStage, gmStatus?.installed]);

  useEffect(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const arm = (
      stage: InstallStage,
      setStage: (s: InstallStage) => void,
      setLine: (l: string) => void,
    ) => {
      if (stage !== "running") return;
      timers.push(
        setTimeout(() => {
          setLine(tr("settings.installTimeout"));
          setStage("failed");
        }, INSTALL_TIMEOUT_MS),
      );
    };
    arm(installStage, setInstallStage, setInstallLine);
    arm(cxInstallStage, setCxInstallStage, setCxInstallLine);
    arm(gmInstallStage, setGmInstallStage, setGmInstallLine);
    return () => timers.forEach(clearTimeout);
  }, [installStage, cxInstallStage, gmInstallStage, tr]);

  // 導入の進み具合が届いても、開始からの制限時間は延ばさない。
  useEffect(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    for (const provider of Object.keys(acpStates) as AcpCliProvider[]) {
      const { stage, startedAt } = acpStates[provider];
      if (stage !== "running" || startedAt === undefined) continue;
      timers.push(setTimeout(() => {
        setAcpStates((prev) => {
          const current = prev[provider];
          if (current.stage !== "running" || current.startedAt !== startedAt) return prev;
          return { ...prev, [provider]: { ...current, stage: "failed", line: tr("settings.installTimeout") } };
        });
      }, Math.max(0, startedAt + INSTALL_TIMEOUT_MS - Date.now())));
    }
    return () => timers.forEach(clearTimeout);
  }, [acpStates, tr]);

  // CLI 更新進捗 listen
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listenCliUpdate((line) => setUpdateLine(line)).then((u) => {
      unlisten = u;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleUpdateCli = useCallback(
    async (provider: "claude" | "codex") => {
      const info = versions?.[provider];
      if (!info?.update_available || updatingCli || installing || signingIn) return;
      const generation = openGenRef.current;
      const inUse = () => workingInTerminal(provider === "codex" ? "codex-acp" : provider);
      if (inUse()) return showToast(tr("resources.busy"),"error");
      setUpdatingCli(provider);
      setUpdateLine("");
      try {
        if (!await askUser(tr("resources.confirm", {name:info.name, current:info.current ?? "—", latest:info.latest ?? "—"})) ||
            generation !== openGenRef.current) return;
        const latest = (await cliVersions())?.[provider];
        if (generation !== openGenRef.current) return;
        if (!latest?.update_available || info.current !== latest.current || info.latest !== latest.latest)
          return showToast(tr("resources.changed"), "error");
        if (inUse()) return showToast(tr("resources.busy"),"error");
        await updateCli(provider);
        // 完了後にバージョン再取得
        await refreshStatus();
      } catch (e) {
        setUpdateLine("");
        showToast(tr(String(e).includes("CLI_BUSY") ? "resources.busy" : "resources.updateFailed"), "error");
      } finally {
        setUpdatingCli(null);
      }
    },
    [refreshStatus, tr, versions, updatingCli, installing, signingIn],
  );

  // モーダルを開くたびに「保存済みの settings」から編集用 state を再同期する。
  // 本コンポーネントはアプリ起動時に常駐マウントされるため、useState 初期値は
  // 読み込み前の既定値を持つため、開くときに上級者向け設定と外観も同期する。
  // 🚨 2026-12-13（Codex の見直し R4）：開いたときに1回だけ読み直す。
  //    settings を依存に入れると、画面の中で別の項目を保存するたびに打ちかけの合言葉が消え、
  //    AI の状態の確認も毎回走っていた。
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [footerFailed, setFooterFailed] = useState(false);
  /** 閉じる途中（鍵を書いている間）。鍵の欄を止める */
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  // 値や参照先を読み戻さない。登録の有無と種類だけを表示する。
  const [keyStates, setKeyStates] = useState<{ anthropic: KeyState; openai: KeyState }>({ anthropic: null, openai: null });
  /** 開いてから打ち直した鍵（読み込みが遅くても、打った値を読み込んだ値で消さない・閉じるときに必ず書く） */
  const dirtyKeysRef = useRef({ anthropic: false, openai: false });
  /** 鍵の読み込みが終わるのを待つための約束 */
  const keysLoadRef = useRef<Promise<unknown>>(Promise.resolve());
  /** 欄にいま入っている鍵（保存を待っている間に打ち直した値も読めるように） */
  const keyInputRef = useRef({ anthropic: "", openai: "" });
  keyInputRef.current = { anthropic: apiKey, openai: openaiKey };
  /** 保存を1本ずつ順に通す（前の保存を待っている間の打ち直しを、次の保存で拾う） */
  const flushChainRef = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    openGenRef.current += 1;
    closingRef.current = false;
    setClosing(false);
    if (open) {
      const s = settingsRef.current;
      setCheckedAt(null);
      setFooterFailed(false);
      setAuthMode(s.authMode);
      const generation = openGenRef.current;
      setKeyStates({ anthropic: null, openai: null });
      dirtyKeysRef.current = { anthropic: false, openai: false };
      setApiKeyLocal("");
      setOpenaiKeyLocal("");
      const load = (name: "anthropic" | "openai", read: () => Promise<KeyState>) =>
        read().then((state) => {
          if (generation === openGenRef.current) setKeyStates((prev) => ({ ...prev, [name]: state }));
          return true;
        }).catch(() => false);
      keysLoadRef.current = Promise.all([
        load("anthropic", getApiKeyState),
        load("openai", getOpenAiApiKeyState),
      ]).then((loaded) => {
        if (generation === openGenRef.current && loaded.includes(false)) showToast(tr("settings.keyReadFailed"), "error");
      });
      refreshStatus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // 窓ごと消えたら、待っている古い「閉じる」の処理を無効にする
  useEffect(() => () => { openGenRef.current += 1; }, []);

  // Subscribe to install progress
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listenInstallProgress({
      onLine: (line) => setInstallLine(line),
      onDone: (success) => {
        setInstallStage(success ? "done" : "failed");
        // Refresh status to reflect new install
        setTimeout(refreshStatus, 500);
      },
    }).then((u) => {
      unlisten = u;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [refreshStatus]);

  // Codex の導入が終わったら一覧も更新する。
  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    listenCodexInstallProgress({
      onLine: (line) => setCxInstallLine(line),
      onDone: (success) => {
        setCxInstallStage(success ? "done" : "failed");
        setTimeout(refreshStatus, 500);
      },
    }).then((u) => unlisteners.push(u));
    return () => { unlisteners.forEach((u) => u()); };
  }, [refreshStatus]);

  // Gemini インストール進捗を listen（gemini はブラウザ login 経路を CLI が自前で処理するので、
  // UNICREW としてはインストール進捗だけ拾えれば十分）
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listenGeminiInstallProgress({
      onLine: (line) => setGmInstallLine(line),
      onDone: (success) => {
        setGmInstallStage(success ? "done" : "failed");
        setTimeout(refreshStatus, 500);
      },
    }).then((u) => {
      unlisten = u;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [refreshStatus]);

  // ACP CLI（goose/opencode/ollama）の install 進捗。
  // 同じ acp_install:line / acp_install:done を共有するため、payload の provider で振り分ける。
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listenAcpInstallProgress({
      onLine: (ev) => updateAcpState(ev.provider, { line: ev.line }),
      onDone: (ev) => {
        updateAcpState(ev.provider, { stage: ev.success ? "done" : "failed" });
        setTimeout(refreshStatus, 500);
      },
    }).then((u) => {
      unlisten = u;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [refreshStatus, updateAcpState]);

  // 開いた所へ、閉じたあとにフォーカスを戻す（ほかの画面がフォーカスを取っていたらそのまま）。
  // 開いた瞬間には検索の欄がフォーカスを取っているので、閉じている間に最後にフォーカスがあった所を覚えておく
  const openerRef = useRef<HTMLElement | null>(null);
  const searchControl = useRef<SettingsSearchControl>(null);
  useEffect(() => {
    if (open) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) openerRef.current = document.activeElement;
    // 開いた直後の検索の欄の自動フォーカスは、開いた所として覚えない
    const keep = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && !event.target.closest(".settings-overlay")) openerRef.current = event.target;
    };
    document.addEventListener("focusin", keep);
    return () => document.removeEventListener("focusin", keep);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    return () => {
      const back = openerRef.current;
      requestAnimationFrame(() => {
        if (back?.isConnected && (!document.activeElement || document.activeElement === document.body)) back.focus();
      });
    };
  }, [open]);

  if (!open) return null;

  /**
   * 鍵をその場で保存する（入力欄から離れたとき・閉じるとき）。鍵は OS の保管庫に入る。
   * 打ち直していない鍵は書かない（開いて閉じただけで保管庫に触らない）。打ち直した鍵は、読み込みが終わるのを待ってから書く
   */
  const flushOnce = async (): Promise<boolean> => {
    const dirty = dirtyKeysRef.current;
    if (!dirty.anthropic && !dirty.openai) return true;
    const generation = openGenRef.current;
    await keysLoadRef.current;
    if (generation !== openGenRef.current) return false;
    try {
      for (const name of ["anthropic", "openai"] as const) {
        if (!dirty[name]) continue;
        const value = keyInputRef.current[name].trim();
        // 空欄は「変更なし」。削除は本人が削除ボタンで確認した場合だけ。
        if (value) {
          await (name === "anthropic" ? setApiKey(value) : setOpenAiApiKey(value));
          if (generation !== openGenRef.current) return false;
          setKeyStates((prev) => ({ ...prev, [name]: value.startsWith("op://") ? "vault" : "device" }));
          showToast(tr("settings.keySaved"));
        }
        if (keyInputRef.current[name].trim() === value) {
          dirty[name] = false;
          keyInputRef.current[name] = "";
          (name === "anthropic" ? setApiKeyLocal : setOpenaiKeyLocal)("");
        }
      }
      return true;
    } catch {
      showToast(tr("settings.keySaveFailed"), "error");
      return false;
    }
  };
  const flushKeys = (): Promise<boolean> => {
    const run = flushChainRef.current.then(flushOnce);
    flushChainRef.current = run.catch(() => false);
    return run;
  };
  const removeRegistration = async (name: "anthropic" | "openai") => {
    const generation = openGenRef.current;
    if (!await askUser(tr("keyStore.removeConfirm", { name: name === "openai" ? "OpenAI" : "Anthropic" }))) return;
    if (generation !== openGenRef.current || closingRef.current) return;
    const run = flushChainRef.current.then(async () => {
      await keysLoadRef.current;
      if (generation !== openGenRef.current || dirtyKeysRef.current[name]) throw new Error("KEY_CHANGED");
      await forgetKey(name);
    });
    flushChainRef.current = run.catch(() => false);
    try {
      await run;
      if (generation !== openGenRef.current) return;
      setKeyStates((prev) => ({ ...prev, [name]: null }));
      showToast(tr("keyStore.removed"));
    } catch {
      showToast(tr("keyStore.removeFailed"), "error");
    }
  };
  /**
   * この窓を離れる（閉じる・定期の仕事へ移る）。離れる間は鍵の欄を止め（打ち直しで追いかけっこにしない）、
   * 打ち直した鍵が全部書けてから then を呼ぶ。待っている間に窓が閉じた・開き直したら、古い処理は何もしない
   */
  const leave = async (then: () => void) => {
    if (closingRef.current) return;
    const gen = openGenRef.current;
    closingRef.current = true;
    setClosing(true);
    let ok = true;
    try {
      for (let i = 0; i < 5; i++) {
        if (!(await flushKeys())) {
          ok = false;
          break;
        }
        if (!dirtyKeysRef.current.anthropic && !dirtyKeysRef.current.openai) break;
      }
    } finally {
      if (gen === openGenRef.current) {
        closingRef.current = false;
        setClosing(false);
      }
    }
    if (gen !== openGenRef.current) return;
    if (!ok) {
      setFooterFailed(true);
      return;
    }
    then();
  };
  const close = () => leave(onClose);
  /** その場で保存する項目。保存できなかったら知らせる（値は保存されている最新に戻る） */
  const saveNow = (next: AppSettings) => {
    const saved = onSave(next);
    if (!saved) showToast(tr("settings.saveFailed"), "error");
    return saved;
  };
  /** 外観を変えた：見た目に当てて、その場で保存する */
  const changeAppearance = (next: AppearanceSettings) => {
    saveNow({ ...settings, appearance: next });
  };
  const resets = plannedResets(settings, undefined, readOnByDefault).filter((d) => !d.notInSettingsScreen);
  const resetSelected = async (items: typeof resets) => {
    if (!items.length || !await askUser(tr("settings.resetConfirm", { items: items.map((d) => originalLabel(d.labelKey, locale)).join(" / ") }))) return;
    // 答えを待つ間に変わった設定を、古い値で上書きしない。
    const next = applyResets(latestSettings.current, items);
    const changed: string[] = [];
    const rollback = () => {
      for (const key of changed) {
        if (!writeOnOff(key, false)) console.warn("設定を戻せませんでした", key);
      }
      setGuardVersion((v) => v + 1);
      showToast(tr("settings.saveFailed"), "error");
    };
    for (const item of items) {
      if (item.store.kind !== "local" || readOnByDefault(item.store.key)) continue;
      if (!writeOnOff(item.store.key, true)) return rollback();
      changed.push(item.store.key);
    }
    if (items.some((d) => d.store.kind === "app") && !onSave(next)) return rollback();
    if (changed.length) setGuardVersion((v) => v + 1);
    if (items.some((d) => d.id === "authMode")) setAuthMode(next.authMode);
    if (items.some((d) => d.id === "appearance")) applyAppearance(next.appearance ?? DEFAULT_APPEARANCE, next.colorThemes, next.appearanceContrast);
  };
  const changeAuthMode = (next: AuthMode) => {
    setAuthMode(next);
    saveNow({ ...settings, authMode: next });
  };

  // 🚨 invoke が reject したときに stage を戻す。捕まえないと「インストール中…」の
  // まま永久に固まり、ボタンも出ない（Rust 側が Err を返す経路が実在する）。
  const startInstall = async () => {
    setInstallStage("running");
    setInstallLine("");
    try {
      await installClaudeCode();
    } catch (e) {
      setInstallLine(e instanceof Error ? e.message : String(e));
      setInstallStage("failed");
    }
  };

  const startCxInstall = async () => {
    setCxInstallStage("running");
    setCxInstallLine("");
    try {
      await installCodex();
    } catch (e) {
      setCxInstallLine(e instanceof Error ? e.message : String(e));
      setCxInstallStage("failed");
    }
  };

  const startGmInstall = async () => {
    setGmInstallStage("running");
    setGmInstallLine("");
    try {
      await installGemini();
    } catch (e) {
      // 例: Node/npm が入っていない PC では npm の spawn 自体が失敗して Err が返る
      setGmInstallLine(e instanceof Error ? e.message : String(e));
      setGmInstallStage("failed");
    }
  };

  const startAcpInstall = async (provider: AcpCliAutoInstallProvider) => {
    updateAcpState(provider, { stage: "running", startedAt: Date.now(), line: "" });
    try {
      await installAcpCli(provider);
    } catch (e) {
      updateAcpState(provider, {
        stage: "failed",
        line: e instanceof Error ? e.message : String(e),
      });
    }
  };

  return (
    // 窓の形は T3 Code v0.1.16 の設定（AppRouteModal）に合わせる：狭い窓（40rem 未満）は全画面、
    // それより広ければ周りに24px（64rem 以上は40px）空け、最大 80rem × 60rem・角16px・枠線。
    // 本文の列の上に48pxの見出し（いまの節と閉じる）を置き、節の列と本文は別々に送る
    <div role="dialog" aria-modal="true" aria-label={tr("settings.title")}
      onKeyDown={(e) => {
        // Tab は設定の窓の中だけを回る（端まで来たら反対の端へ）。中の確認画面にいるときは、その画面に任せる
        if (e.key === "Tab" && !e.defaultPrevented && !(e.target instanceof Element && e.target.closest("dialog"))) {
          const panel = e.currentTarget.querySelector<HTMLElement>(".settings-panel");
          // 細い列で検索を本文の上に重ねている間は、覆われた本文へは進まない
          const covered = !!panel?.querySelector(".settings-nav[data-searching]") && window.matchMedia("(max-width: 47.99rem)").matches;
          const stops = panel ? Array.from(panel.querySelectorAll<HTMLElement>(TAB_STOPS))
            .filter((el) => el.getClientRects().length > 0 && !el.closest("[inert]") && !(covered && !el.closest(".settings-nav"))) : [];
          if (!stops.length) return;
          const now = document.activeElement as HTMLElement | null;
          const at = now ? stops.indexOf(now) : -1;
          if (at === -1 || covered) {
            // 検索で移った見出し（tabIndex -1）など一覧に無い所からは、文書の順で次・前を決める
            const next = at !== -1 ? at + 1 : now && panel?.contains(now)
              ? stops.findIndex((s) => now.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING) : 0;
            const after = next === -1 ? stops.length : next;
            const before = at !== -1 ? at - 1 : after - 1;
            e.preventDefault();
            (e.shiftKey ? stops[before >= 0 ? before : stops.length - 1] : stops[after < stops.length ? after : 0]).focus();
            return;
          }
          if (e.shiftKey ? at === 0 : at === stops.length - 1) {
            e.preventDefault();
            (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
          }
          return;
        }
        // Esc は閉じるボタンと同じ道で閉じる（打ち直した鍵の保存の確認を通す）。中の確認画面・キーの記録中は、その画面に任せる
        if (e.key !== "Escape" || e.defaultPrevented || e.repeat || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.target instanceof Element && e.target.closest("dialog,[data-record-shortcut]")) return;
        e.preventDefault();
        // 検索中なら、どこにフォーカスがあっても検索だけを閉じる
        if (searchControl.current?.active()) { searchControl.current.close(); return; }
        void close();
      }}
      className="settings-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/30">
      <div data-standard={isStandardChat(appearance)}
        className="settings-panel [--color-accent:var(--color-panel-accent)] [--color-muted:var(--color-secondary-text)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] shadow-xl overflow-hidden flex flex-col">
        <div className="settings-columns relative flex flex-1 min-h-0">
        <SettingsNav active={activeSec} onJump={jumpTo} hasProject={!!shortcutProject} control={searchControl} />
        <div className="settings-main flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="settings-head">
          <SettingTile item={SETTINGS_SECTIONS.find(s=>s.id===activeSec)!} size="page"/>
          <div className="min-w-0 flex-1">
            <h2 data-settings-current="">{tr("settingsNav."+activeSec)}</h2>
            <p>{tr("settingsIntro."+activeSec)}</p>
          </div>
          <button
            onClick={() => void close()}
            className="shrink-0 rounded-md p-1.5 hover:bg-[var(--color-surface)] transition"
            aria-label={tr("common.close")}
          >
            <X size={18} />
          </button>
        </header>
        <div ref={bodyRef} className="settings-body overflow-y-auto flex-1 min-h-0 min-w-0 [overflow-wrap:anywhere]">
          <p ref={noteRef} id="settings-note" role="status" data-settings-note="" className="settings-note" />
          <div id="settings-sec-general" data-settings-sec="general" hidden={activeSec !== "general"} className="settings-page">
          <SettingGroup item="language" heading={<h3 data-testid="setting-language" tabIndex={-1} className="font-semibold text-sm mb-2">{tr("settings.language")}</h3>}>
            <p className="text-[12px] text-[var(--color-muted)] mb-3 leading-relaxed">
              {tr("settings.languageHint")}
            </p>
            <div className="set-languages">
              {(["ja", "en"] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => applyLocale(l as Locale)} aria-pressed={locale===l}
                  className={clsx(
                    "border rounded-xl p-3 text-left transition",
                    locale === l
                      ? "border-[var(--color-accent)] bg-[var(--color-picked)]"
                      : "border-[var(--color-border)] hover:bg-[var(--color-surface)]",
                  )}
                >
                  <div className="font-semibold text-[13px]">
                    <SettingTile item="language" />{l === "ja" ? tr("settings.languageJa") : tr("settings.languageEn")}
                  </div>
                  <div className="text-[11px] text-[var(--color-muted)] mt-0.5">
                    {l === "ja" ? tr("settings.languageSubJa") : tr("settings.languageSubEn")}
                  </div>
                </button>
              ))}
            </div>
          </SettingGroup>

          <UserProfileSection
            displayName={settings.userDisplayName ?? ""}
            avatarPath={settings.userAvatarPath ?? null}
            emoji={settings.userEmoji ?? ""}
            accentColor={settings.userAccentColor ?? "#111827"}
            onChange={(patch) => saveNow({ ...settings, ...patch })}
          />
          <section className="set-box">
          <TimeFormatSetting value={settings.timeFormat} change={(timeFormat) => saveNow({ ...settings, timeFormat })} />
          <DisplayNameSettings initialQuery={nameQuery} />
          </section>


          <SettingGroup item="addonAutoCheck" heading={<h4 className="font-semibold text-[13px]">{tr("settings.display.heading")}</h4>} className="border border-[var(--color-border)] rounded-xl p-4 space-y-3">

            <SettingRow item="addonAutoCheck">
              <input
                type="checkbox" role="switch"
                data-testid="setting-addonAutoCheck" checked={settings.autoCheckAddonUpdates ?? true}
                onChange={(e) =>
                  saveNow({
                    ...settings,
                    autoCheckAddonUpdates: e.target.checked,
                  })
                }
                className="w-4 h-4 mt-0.5"
              />
              <span className="flex-1">
                <span className="font-medium">
                  {tr("settings.display.autoCheckTitle")}
                </span>
                <span className="block text-[var(--color-muted)] text-[11.5px] mt-0.5 leading-relaxed">
                  {tr("settings.display.autoCheckBody1")}<strong>{tr("settings.display.autoCheckBody1Strong")}</strong>{tr("settings.display.autoCheckBody2")}
                </span>
              </span>
            </SettingRow>

            <SettingRow item="addonAutoApply">
              <input
                type="checkbox" role="switch"
                data-testid="setting-addonAutoApply" checked={settings.autoApplyAddonUpdates ?? false}
                disabled={!(settings.autoCheckAddonUpdates ?? true)}
                onChange={(e) =>
                  saveNow({
                    ...settings,
                    autoApplyAddonUpdates: e.target.checked,
                  })
                }
                className="w-4 h-4 mt-0.5"
              />
              <span className="flex-1">
                <span className="font-medium">
                  {tr("settings.display.autoApplyTitle")}
                </span>
                <span className="block text-[var(--color-muted)] text-[11.5px] mt-0.5 leading-relaxed">
                  {tr("settings.display.autoApplyBody1")}<strong>{tr("settings.display.autoApplyBody1Strong")}</strong>{tr("settings.display.autoApplyBody2")}
                </span>
              </span>
            </SettingRow>
            <details className="text-xs text-[var(--color-muted)]">
              <summary className="cursor-pointer"><SettingTile item="addonAutoCheck" />{tr("settings.display.details")}</summary>
              <p className="mt-1 leading-relaxed">{tr("settings.display.scope")}</p>
            </details>
          </SettingGroup>

          <SettingGroup item="autoPreview" heading={<h4 className="font-semibold text-[13px]">{tr("settings.work.heading")}</h4>} className="border border-[var(--color-border)] rounded-xl p-4 space-y-3">
            <SettingRow item="autoPreview">
              <input
                type="checkbox" role="switch"
                checked={settings.autoPreview ?? true}
                onChange={(e) => saveNow({ ...settings, autoPreview: e.target.checked })}
                className="w-4 h-4 mt-0.5"
                data-testid="setting-autoPreview"
              />
              <span className="flex-1">
                <span className="font-medium">{tr("settings.work.autoPreviewTitle")}</span>
                <span className="block text-[var(--color-muted)] text-[11.5px] mt-0.5 leading-relaxed">
                  {tr("settings.work.autoPreviewBody")}
                </span>
              </span>
            </SettingRow>
            <SettingRow item="notifyOnDone">
              <input
                type="checkbox" role="switch"
                checked={settings.notifyOnDone ?? true}
                onChange={(e) => saveNow({ ...settings, notifyOnDone: e.target.checked })}
                className="w-4 h-4 mt-0.5"
                data-testid="setting-notifyOnDone"
              />
              <span className="flex-1">
                <span className="font-medium">{tr("settings.work.notifyTitle")}</span>
                <span className="block text-[var(--color-muted)] text-[11.5px] mt-0.5 leading-relaxed">
                  {tr("settings.work.notifyBody")}
                </span>
              </span>
            </SettingRow>
            <SettingRow item="trayResident">
              <input
                type="checkbox" role="switch"
                checked={settings.trayResident ?? true}
                onChange={(e) => saveNow({ ...settings, trayResident: e.target.checked })}
                className="w-4 h-4 mt-0.5"
                data-testid="setting-trayResident"
              />
              <span className="flex-1">
                <span className="font-medium">{tr("settings.work.trayTitle")}</span>
                <span className="block text-[var(--color-muted)] text-[11.5px] mt-0.5 leading-relaxed">
                  {tr("settings.work.trayBody")}
                </span>
              </span>
            </SettingRow>
          </SettingGroup>
          <SettingGroup item={{icon:"ShieldCheck"}} heading={<h4 id="close-confirm-heading">{tr("check.before")}</h4>}>
            <CloseConfirm settings={settings} change={(key,value) => saveNow({ ...latestSettings.current, [key]:value })} />
            <QuitSetting value={settings.confirmQuit} change={(confirmQuit) => saveNow({ ...settings, confirmQuit })} />
          </SettingGroup>

          </div>
          <div id="settings-sec-appearance" data-settings-sec="appearance" hidden={activeSec !== "appearance"} className="settings-page">
          <SettingGroup item="appearance" heading={<h3 data-testid="setting-appearance" tabIndex={-1} className="font-semibold text-sm mb-2">{tr("appearance.heading")}</h3>}>
            <PaletteSettings settings={settings} onSave={onSave} />
          </SettingGroup>
          <section className="set-box">
              {([
                ["mode", "system", undefined, "appearance.followSystem", "appearance.followSystemHint"],
                ["contrast", "high", "normal", "appearance.highContrast", "appearance.highContrastHint"],
                ["motion", "reduce", "normal", "appearance.reduceMotion", "appearance.reduceMotionHint"],
                ["grayscale", true, undefined, "appearance.grayscale", "appearance.grayscaleHint"],
              ] as const).map(([field, onValue, offValue, label, hint]) => (
                <SettingRow item={field} key={field}>
                  <input
                    type="checkbox" role="switch"
                    className="mt-0.5"
                    data-palette-option={field}
                    checked={appearance[field] === onValue}
                    onChange={(e) => {
                      const next = { ...appearance, [field]: e.target.checked ? onValue : offValue };
                      if (next[field] === undefined) delete (next as Record<string, unknown>)[field];
                      changeAppearance(next);
                    }}
                  />
                  <span>
                    <span className="font-medium">{tr(label)}</span>
                    <span className="block text-[11.5px] text-[var(--color-muted)]">{tr(hint)}</span>
                  </span>
                </SettingRow>
              ))}
            <div className="set-row"><SettingTile item="textScale"/><div>
              <div className="set-name">{tr("appearance.textScale")}</div>
              <div className="text-[11.5px] text-[var(--color-muted)]">{tr("appearance.textScaleHint")}</div></div>
              <div className="set-choices" role="radiogroup" aria-label={tr("appearance.textScale")}>
                {TEXT_SCALES.map((sc) => {
                  const on = normalizeTextScale(appearance.textScale) === sc;
                  return (
                    <button
                      key={sc}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => {
                        const next: AppearanceSettings = { ...appearance, textScale: sc };
                        if (sc === 1) delete next.textScale;
                        changeAppearance(next);
                      }}
                      className={clsx(
                        "rounded-lg border px-2.5 py-1 text-[12px]",
                        on ? "border-[var(--color-accent)] bg-[var(--color-picked)] font-semibold" : "border-[var(--color-border)] hover:bg-[var(--color-surface)]",
                      )}
                    >
                      {Math.round(sc * 100)}%
                    </button>
                  );
                })}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                changeAppearance(DEFAULT_APPEARANCE);
              }}
              className="mt-2 text-[11px] text-[var(--color-muted)] underline hover:text-[var(--color-text)]"
            >
              {tr("appearance.reset")}
            </button>
          </section>

          <section className="set-box">
            <SettingRow item="chatWidth">
              {tr("settingsItem.chatWidth")}
              <select data-testid="setting-chatWidth" className="max-w-full rounded-lg bg-[var(--color-bg)] px-2 py-2"
                value={chatWidth(settings.chatWidth)} onChange={(e) => {
                  const width = chatWidth(e.target.value);
                  saveNow({ ...settings, chatWidth: width === "comfortable" ? undefined : width });
                }}>
                <option value="comfortable">{tr("width.comfortable")}</option>
                <option value="wide">{tr("width.wide")}</option>
                <option value="full">{tr("width.full")}</option>
              </select>
            </SettingRow>

            <SettingRow item="effortDisplay">
              {tr("settingsItem.effortDisplay")}
              <select data-testid="setting-effortDisplay" className="max-w-full rounded-lg bg-[var(--color-panel)] px-2 py-2"
                value={settings.effortDisplay === "bars" ? "bars" : "label"}
                onChange={(e) => saveNow({ ...settings, effortDisplay: e.target.value === "bars" ? "bars" : undefined })}>
                <option value="label">{tr("effort.label")}</option>
                <option value="bars">{tr("effort.bars")}</option>
              </select>
            </SettingRow>

            <SurfaceSettingsPanel settings={settings} change={(patch) => saveNow({ ...settings, ...patch })} />
            <ReadingSettings settings={settings} change={(patch) => saveNow({ ...settings, ...patch })} />
          </section>

          <section className="space-y-2 break-words text-[13px]">
            <SettingRow item="mathRendering">
              <input data-testid="setting-mathRendering" type="checkbox" role="switch" aria-describedby="math-help"
                checked={settings.mathRendering === true} onChange={(event) => saveNow({ ...settings, mathRendering: event.target.checked || undefined })} />
              {tr("settingsItem.mathRendering")}
            </SettingRow>
            <p className="text-xs leading-relaxed" id="math-help">{tr("format.mathHelp")}</p>
            <SettingRow item="renderDiagrams">
              <input data-testid="setting-renderDiagrams" type="checkbox" role="switch" aria-describedby="diagram-help"
                checked={settings.renderDiagrams !== false} onChange={(event) => saveNow({ ...settings, renderDiagrams: event.target.checked ? undefined : false })} />
              {tr("settingsItem.renderDiagrams")}
            </SettingRow>
            <p className="text-xs leading-relaxed" id="diagram-help">{tr("format.diagramHelp")}</p>
            <SettingRow item="readerLevel">
              <span className="font-medium">{tr("settingsItem.readerLevel")}</span>
              <select data-testid="setting-readerLevel" aria-describedby="reader-detail" value={announcementLevel(settings.readerLevel)}
                className="max-w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-1.5"
                onChange={(event) => {
                  const level = announcementLevel(event.target.value);
                  saveNow({ ...settings, readerLevel: level === "status" ? undefined : level });
                }}>
                {(["status", "messages", "everything"] as const).map((level) => <option key={level} value={level}>{tr("reader." + level)}</option>)}
              </select>
            </SettingRow>
            <p className="text-xs leading-relaxed" id="reader-detail">{tr("reader.help")}</p>
            <SettingRow item="readerTitle">
              <input data-testid="setting-readerTitle" type="checkbox" role="switch" aria-describedby="reader-title-help"
                checked={settings.readerTitle === true} onChange={(event) => saveNow({ ...settings, readerTitle: event.target.checked || undefined })} />
              {tr("settingsItem.readerTitle")}
            </SettingRow>
            <p className="text-xs leading-relaxed" id="reader-title-help">{tr("reader.private")}</p>
          </section>

          </div>
          <div id="settings-sec-conversation" data-settings-sec="conversation" hidden={activeSec !== "conversation"} className="settings-page">
          <section className="space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] p-4 text-[13px] text-[var(--color-text)]">
            <button type="button" className="set-link" onClick={() => jumpTo("permissions", "automation")}><SettingTile item="automation" />
              {tr("settingsItem.automation")}
            </button>
            <SettingRow item="parallelJobs">
              <span className="min-w-0">
                {tr("settingsItem.parallelJobs")}
                <span id="parallel-jobs-help" className="mt-0.5 block text-xs opacity-75">{tr("parallelJobs.help")}</span>
              </span>
              <input type="checkbox" role="switch" data-testid="setting-parallelJobs" className="shrink-0" aria-describedby="parallel-jobs-help"
                checked={settings.parallelJobs !== false}
                onChange={(e)=>saveNow({...settings,parallelJobs:e.target.checked?undefined:false})} />
            </SettingRow>
            <SettingRow item="promptSuggestions">
              <span className="min-w-0">
                {tr("settingsItem.promptSuggestions")}
                <span className="mt-0.5 block text-xs opacity-75">{tr("nextSuggestion.help")}</span>
              </span>
              <input type="checkbox" role="switch" data-testid="setting-promptSuggestions" className="shrink-0"
                checked={settings.promptSuggestions === true}
                onChange={(e)=>saveNow({...settings,promptSuggestions:e.target.checked||undefined})} />
            </SettingRow>
            <SettingRow item="keepWorkspaceVisible">
              {tr("settingsItem.keepWorkspaceVisible")}
              <input data-testid="setting-keepWorkspaceVisible" type="checkbox" role="switch"
                className="h-4 w-4 shrink-0 accent-indigo-600"
                checked={settings.keepWorkspaceVisible === true}
                onChange={(e) => saveNow({ ...settings, keepWorkspaceVisible: e.target.checked || undefined })} />
            </SettingRow>
            <ShortWriterSettings kind="titleWriter" settings={settings} change={(patch) => saveNow({ ...settings, ...patch })} />
            <SettingRow item="responseStreamingMode">
              {tr("settingsItem.responseStreamingMode")}
              <select data-testid="setting-responseStreamingMode" className="max-w-full rounded-lg bg-[var(--color-panel)] px-2 py-2"
                value={settings.responseStreamingMode === "turn" ? "turn" : "paragraph"}
                onChange={(e) => saveNow({ ...settings, responseStreamingMode: e.target.value === "turn" ? "turn" : undefined })}>
                <option value="paragraph">{tr("stream.paragraph")}</option>
                <option value="turn">{tr("stream.turn")}</option>
              </select>
            </SettingRow>
          </section>


          </div>
          <div id="settings-sec-chat" data-settings-sec="chat" hidden={activeSec !== "chat"} className="settings-page">
          <SettingGroup item="sendKey" heading={<h4 className="font-semibold">{tr("settingsGroup.send")}</h4>} className="space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] p-4 text-[13px] text-[var(--color-text)]">
            <SettingRow item="sendKey">
              {tr("settingsItem.sendKey")}
              <select data-testid="setting-sendKey" className="min-w-0 max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-2 py-1 text-[var(--color-text)]"
                value={sendMode(settings.ctrlEnterToSend)}
                onChange={(e) => saveNow({ ...settings, ctrlEnterToSend:
                  e.target.value === "multiline" ? "multiline" : e.target.value === "ctrl" ? true : undefined })}>
                <option value="enter">Enter</option>
                <option value="multiline">{tr("send.multiline", { key: sendModifier() })}</option>
                <option value="ctrl">{sendModifier()}</option>
              </select>
            </SettingRow>
            <SettingRow item="followUpBehavior">
              <span className="min-w-0">
                {tr("settingsItem.followUpBehavior")}
                <span className="mt-0.5 block text-xs opacity-75">{tr("followUp.help")}</span>
              </span>
              <select data-testid="setting-followUpBehavior" className="max-w-full shrink-0 rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1"
                value={settings.followUpBehavior==="steer"?"steer":"queue"}
                onChange={(e)=>saveNow({...settings,followUpBehavior:e.target.value==="steer"?"steer":undefined})}>
                <option value="queue">{tr("followUp.later")}</option>
                <option value="steer">{tr("followUp.now")}</option>
              </select>
            </SettingRow>
            <SettingRow item="showSkillsInSlashMenu">
              {tr("settingsItem.showSkillsInSlashMenu")}
              <input data-testid="setting-showSkillsInSlashMenu" type="checkbox" role="switch" className="shrink-0"
                checked={settings.showSkillsInSlashMenu !== false}
                onChange={(e) => saveNow({ ...settings, showSkillsInSlashMenu: e.target.checked ? undefined : false })} />
            </SettingRow>
          </SettingGroup>
          <SettingGroup item="assignmentView" heading={<h4>{tr("settingsGroup.chatLayout")}</h4>} className="space-y-3 text-[13px] text-[var(--color-text)]">
            <SettingRow item="assignmentView">
              {tr("settingsItem.assignmentView")}
              <select data-testid="setting-assignmentView" className="max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-2 py-1 text-[var(--color-text)]"
                value={settings.assignmentView === "center" ? "center" : "panel"}
                onChange={(e) => saveNow({ ...settings, assignmentView: e.target.value === "center" ? "center" : undefined })}>
                <option value="panel">{tr("conversationView.panel")}</option>
                <option value="center">{tr("conversationView.center")}</option>
              </select>
            </SettingRow>
            <SettingRow item="sideView">
              {tr("settingsItem.sideView")}
              <select data-testid="setting-sideView" aria-describedby="side-view-hint"
                className="max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-2 py-1 text-[var(--color-text)]"
                value={settings.sideView === "alone" ? "alone" : "pair"}
                onChange={(e) => saveNow({ ...settings, sideView: e.target.value === "alone" ? "alone" : undefined })}>
                <option value="pair">{tr("conversationView.pair")}</option>
                <option value="alone">{tr("conversationView.alone")}</option>
              </select>
            </SettingRow>
            <p id="side-view-hint" className="text-xs text-[var(--color-muted)]">{tr("conversationView.hint")}</p>
          </SettingGroup>
          </div>
          <div id="settings-sec-shortcuts" data-settings-sec="shortcuts" hidden={activeSec !== "shortcuts"} className="settings-page">
          <ShortcutSettings project={shortcutProject} />
          </div>
          <div id="settings-sec-ai" data-settings-sec="ai" hidden={activeSec !== "ai"} className="settings-page">
          <section className="space-y-2" data-testid="setting-providers" tabIndex={-1}>
            <ProviderSummary list={checkedAt ? summarizeStatuses(status, cxStatus, gmStatus, acpStates, agStatus) : null}
              checkedAt={checkedAt} busy={refreshing} refresh={refreshStatus}
              onChoose={(name) => jumpTo("ai", "providers", name)} />
            <SettingRow item="providerCheckMinutes">
              {tr("settingsItem.providerCheckMinutes")}
              <select data-testid="setting-providerCheckMinutes" className="rounded-md border bg-[var(--color-surface)] px-2 py-1.5"
                value={settings.providerCheckMinutes === undefined ? "profile" : minutes} onChange={(event) => {
                  const value = event.target.value;
                  saveNow({ ...settings, providerCheckMinutes: value === "profile" ? undefined : checkMinutes(Number(value)) });
                }}>
                <option value="profile">{tr("background.defaultMinutes", { n: presetMinutes })}</option>
                {CHECK_MINUTES.map((n) => <option key={n} value={n}>
                  {n === 1 ? tr("providerOverview.minute") : n ? tr("providerOverview.interval", { n }) : tr("providerOverview.off")}
                </option>)}
              </select>
            </SettingRow>
            <p className="text-[12px] text-[var(--color-muted)]">{tr("providerOverview.intervalHint")}</p>
            <SettingRow item="cliUpdateNotices">
              <input type="checkbox" role="switch" data-testid="setting-cliUpdateNotices" aria-describedby="cli-notices-info"
                checked={settings.cliUpdateNotices === true} onChange={(e) => saveNow({...settings,cliUpdateNotices:e.target.checked})} />
              {tr("settingsItem.cliUpdateNotices")}
            </SettingRow>
            <p id="cli-notices-info" className="text-xs text-[var(--color-muted)]">{tr("resources.cliInfo")}</p>
          </section>
          <section className="set-box">
          <NewChatSettings part="agent" target={automation?.project} projectRef={projectAgent} />
          <ModelListSettings />
          <ShortWriterSettings kind="shortWriter" settings={settings} change={(patch) => saveNow({ ...settings, ...patch })} />
          </section>
          <ClaudeConnectionSettings settings={settings} onChange={saveNow} />
          <CompactSettings settings={settings} onChange={saveNow} />
          <CodexSpeedSettings settings={settings} onChange={saveNow} />
          <CodexPlaceSettings settings={settings} onChange={saveNow} />
          <CliProfiles />
          <SettingGroup item="authMode" heading={<h3 className="font-semibold text-sm mb-2" data-testid="setting-authMode" tabIndex={-1}>{tr("settings.auth.heading")}</h3>}>
            <p className="text-[12px] text-[var(--color-muted)] mb-3 leading-relaxed">
              {tr("settings.auth.intro")}
            </p>

            <div className="set-auth grid grid-cols-1 gap-2 min-[30rem]:grid-cols-2">
              <button
                aria-pressed={authMode === "subscription"}
                onClick={() => changeAuthMode("subscription")}
                className={clsx(
                  "border rounded-xl p-3 text-left transition",
                  authMode === "subscription"
                    ? "border-[var(--color-accent)] bg-[var(--color-picked)]"
                    : "border-[var(--color-border)] hover:bg-[var(--color-surface)]",
                )}
              >
                <div className="flex items-center gap-2 mb-1">
                  <Sparkles size={15} className="text-[var(--color-accent)]" />
                  <span className="font-semibold text-[13px]">
                    {tr("settings.auth.subscriptionTitle")}
                  </span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-accent)] text-[var(--color-surface)] font-medium">
                    {tr("settings.auth.recommendedBadge")}
                  </span>
                </div>
                <p className="text-[11.5px] text-[var(--color-muted)] leading-relaxed">
                  {tr("settings.auth.subscriptionDesc")}
                </p>
              </button>

              <button
                aria-pressed={authMode === "apikey"}
                onClick={() => changeAuthMode("apikey")}
                className={clsx(
                  "border rounded-xl p-3 text-left transition",
                  authMode === "apikey"
                    ? "border-[var(--color-accent)] bg-[var(--color-picked)]"
                    : "border-[var(--color-border)] hover:bg-[var(--color-surface)]",
                )}
              >
                <div className="flex items-center gap-2 mb-1">
                  <Key size={15} className="text-[var(--color-text)]" />
                  <span className="font-semibold text-[13px]">
                    {tr("settings.auth.apikeyTitle")}
                  </span>
                </div>
                <p className="text-[11.5px] text-[var(--color-muted)] leading-relaxed">
                  {tr("settings.auth.apikeyDesc")}
                </p>
              </button>
            </div>
          </SettingGroup>

          {/* ── 接続済みエージェント（カテゴリ accordion） ── */}
          <SettingGroup item="providers" heading={<h3>{tr("settings.connectedAgents")}</h3>}>
          {authMode === "subscription" && (
            <CategoryAccordion
              category="claude_family"
              connectedCount={status?.installed && status?.logged_in ? 1 : 0}
              totalCount={1}
              forceOpenSignal={forceOpenCategory === "claude_family" ? forceOpenAccordionKey ?? 0 : undefined}
            >
              <div className="flex items-center justify-between mb-2">
                <strong className="font-semibold text-[12.5px]"><OfficialMark inline provider="claude" />{tr("settings.claude.title")}</strong>
                <button
                  onClick={refreshStatus}
                  disabled={refreshing}
                  className="text-[11px] text-[var(--color-accent)] hover:underline disabled:opacity-50"
                >
                  {tr("settings.recheck")}
                </button>
              </div>

              {!status ? (
                <div className="flex items-center gap-2 text-[12px] text-[var(--color-muted)]">
                  {refreshing && <Loader2 size={14} className="animate-spin" />}
                  {tr(refreshing ? "common.checking" : "providerOverview.state.unknown")}
                </div>
              ) : (
                <>
                  <StatusRow
                    label={<><AgentIcon provider="claude" />{tr("settings.statusLabelClaudeCode")}</>}
                    ok={status.installed}
                    detail={status.version ?? tr("settings.notInstalled")}
                  />
                  <StatusRow
                    label={tr("settings.statusLabelLogin")}
                    ok={status.logged_in}
                    detail={
                      status.logged_in
                        ? tr("settings.loggedInStatus")
                        : status.installed
                          ? tr("settings.notLoggedIn")
                          : tr("settings.claudeInstallRequired")
                    }
                  />
                  {versions && appliesToInstalled(versions.claude, status) && (
                    <CliUpdateBanner
                      info={versions.claude}
                      busy={updatingCli === "claude"}
                      line={updatingCli === "claude" ? updateLine : ""}
                      onUpdate={() => handleUpdateCli("claude")}
                    />
                  )}

                  {/* インストール進捗 */}
                  {!status.installed && (installStage === "idle" || installStage === "failed") && (
                    <div className="pt-2 border-t border-[var(--color-border)]">
                      <p className="text-[11.5px] text-[var(--color-muted)] mb-2 leading-relaxed">
                        {tr("settings.claude.installIntro")}
                      </p>
                      <button
                        onClick={startInstall}
                        className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-[12.5px] bg-[var(--color-accent)] text-[var(--color-surface)] rounded-md hover:opacity-90 font-medium"
                      >
                        <Download size={13} />
                        {tr("settings.claude.installCta")}
                      </button>
                    </div>
                  )}

                  {installStage === "running" && (
                    <div className="pt-2 border-t border-[var(--color-border)]">
                      <div className="flex items-center gap-2 text-[12px] text-[var(--color-text)] mb-1.5">
                        <Loader2 size={14} className="animate-spin text-[var(--color-accent)]" />
                        <span>{tr("settings.claude.installing")}</span>
                      </div>
                      <div className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded p-2 font-mono text-[10.5px] text-[var(--color-muted)] truncate max-w-full">
                        {installLine || "..."}
                      </div>
                    </div>
                  )}

                  {installStage === "done" && (
                    <div className="pt-2 border-t border-[var(--color-border)]">
                      <div className="flex items-center gap-2 text-[12px] text-emerald-600">
                        <CheckCircle2 size={14} />
                        {tr("settings.claude.installDone")}
                      </div>
                    </div>
                  )}

                  {installStage === "failed" && (
                    <InstallFailedFallback
                      product="claude"
                      productLabel="Claude"
                      lastLine={installLine}
                      helpUrl="https://github.com/takayukiyukii-commits/unicrew#claude-code-が入らない時"
                    />
                  )}

                  {/* ログイン進捗 */}
                  {status.installed && !status.logged_in && !claudeLogin.pending && (
                    <div className="pt-2 border-t border-[var(--color-border)]">
                      <p className="text-[11.5px] text-[var(--color-muted)] mb-2 leading-relaxed">
                        {tr("settings.claude.loginIntro")}
                      </p>
                      <button
                        onClick={() => void startLogin()}
                        className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-[12.5px] bg-[var(--color-accent)] text-[var(--color-surface)] rounded-md hover:opacity-90 font-medium"
                      >
                        <LogIn size={13} />
                        {tr("settings.claude.loginCta")}
                      </button>
                    </div>
                  )}

                  {(loginStage === "starting" ||
                    loginStage === "waiting_browser" ||
                    loginStage === "polling") && (
                    <div className="pt-2 border-t border-[var(--color-border)] space-y-2">
                      <div className="flex items-center gap-2 text-[12px] text-[var(--color-text)]">
                        <Loader2 size={14} className="animate-spin text-[var(--color-accent)]" />
                        {loginStage === "starting" && tr("settings.claude.preparing")}
                        {loginStage === "waiting_browser" &&
                          tr("settings.claude.waitBrowser")}
                        {loginStage === "polling" && tr("settings.claude.confirmingLogin")}
                      </div>
                      {loginUrl && (
                        <div className="text-[11px] text-[var(--color-muted)] break-all">
                          {tr("settings.claude.openUrlHint")}
                          <br />
                          <a
                            href={loginUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[var(--color-accent)] hover:underline font-mono"
                          >
                            {loginUrl}
                          </a>
                        </div>
                      )}
                    </div>
                  )}

                  {loginStage === "done" && status.logged_in && (
                    <div className="pt-2 border-t border-[var(--color-border)]">
                      <div className="flex items-center gap-2 text-[12px] text-emerald-600">
                        <CheckCircle2 size={14} />
                        {tr("settings.claude.loginDone")}
                      </div>
                    </div>
                  )}

                  {loginStage === "failed" && (claudeLogin.again || !status.logged_in) && (
                    <div className="pt-2 border-t border-[var(--color-border)]">
                      <div className="flex items-center gap-2 text-[12px] text-red-600">
                        <AlertCircle size={14} />
                        {tr("settings.claude.loginFailed")}
                      </div>
                    </div>
                  )}

                  {status.installed && status.logged_in && !claudeLogin.pending && (
                    <div className="pt-2 border-t border-[var(--color-border)] space-y-1">
                      {!(loginStage === "failed" && claudeLogin.again) && <p className="text-[11.5px] text-[var(--color-text)] leading-relaxed flex items-center gap-1.5">
                        <CheckCircle2 size={13} />
                        {tr("settings.claude.ready")}
                      </p>}
                      <button type="button" onClick={() => void loginAgain("claude")} className="text-[11.5px] text-[var(--color-accent)] underline">
                        {tr("settings.loginAgain")}
                      </button>
                    </div>
                  )}
                </>
              )}
            </CategoryAccordion>
          )}

          {/* Codex（OpenAI 系カテゴリ） */}
          <CategoryAccordion
            category="openai_family"
            connectedCount={cxStatus?.installed && cxStatus?.logged_in ? 1 : 0}
            totalCount={1}
            forceOpenSignal={forceOpenCategory === "openai_family" ? forceOpenAccordionKey ?? 0 : undefined}
          >
            <div className="flex items-center justify-between mb-2">
              <strong className="font-semibold text-[12.5px]"><OfficialMark inline provider="codex" />{tr("settings.codex.title")}</strong>
              <button
                onClick={refreshStatus}
                disabled={refreshing}
                className="text-[11px] text-[var(--color-accent)] hover:underline disabled:opacity-50"
              >
                {tr("settings.recheck")}
              </button>
            </div>
            <p className="text-[11.5px] text-[var(--color-muted)] leading-relaxed mb-2">
              {tr("settings.codex.intro")}
            </p>

            {!cxStatus && <p className="text-xs">{tr(refreshing ? "common.checking" : "providerOverview.state.unknown")}</p>}
            {cxStatus && (
              <>
                <StatusRow
                  label={<><AgentIcon provider="codex" />{tr("settings.statusLabelCodexCli")}</>}
                  ok={cxStatus.installed}
                  detail={cxStatus.version ?? tr("settings.notInstalled")}
                />
                <StatusRow
                  label={tr("settings.statusLabelLogin")}
                  ok={cxStatus.logged_in}
                  detail={
                    cxStatus.logged_in
                      ? tr("settings.loggedInStatus")
                      : cxStatus.installed
                        ? tr("settings.notLoggedIn")
                        : tr("settings.codexInstallRequired")
                  }
                />
                {versions && appliesToInstalled(versions.codex, cxStatus) && (
                  <CliUpdateBanner
                    info={versions.codex}
                    busy={updatingCli === "codex"}
                    line={updatingCli === "codex" ? updateLine : ""}
                    onUpdate={() => handleUpdateCli("codex")}
                  />
                )}

                {/* Install */}
                {!cxStatus.installed && (cxInstallStage === "idle" || cxInstallStage === "failed") && (
                  <div className="pt-2 border-t border-[var(--color-border)]">
                    <p className="text-[11.5px] text-[var(--color-muted)] mb-2 leading-relaxed">
                      {tr("settings.codex.installIntro")}
                    </p>
                    <button
                      onClick={startCxInstall}
                      className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-[12.5px] bg-[var(--color-accent)] text-[var(--color-surface)] rounded-md hover:opacity-90 font-medium"
                    >
                      <Download size={13} />
                      {tr("settings.codex.installCta")}
                    </button>
                  </div>
                )}
                {cxInstallStage === "running" && (
                  <div className="pt-2 border-t border-[var(--color-border)]">
                    <div className="flex items-center gap-2 text-[12px] text-[var(--color-text)] mb-1.5">
                      <Loader2 size={14} className="animate-spin text-[var(--color-accent)]" />
                      <span>{tr("settings.codex.installing")}</span>
                    </div>
                    <div className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded p-2 font-mono text-[10.5px] text-[var(--color-muted)] truncate max-w-full">
                      {cxInstallLine || "..."}
                    </div>
                  </div>
                )}
                {cxInstallStage === "done" && (
                  <div className="pt-2 border-t border-[var(--color-border)]">
                    <div className="flex items-center gap-2 text-[12px] text-emerald-600">
                      <CheckCircle2 size={14} />
                      {tr("settings.codex.installDone")}
                    </div>
                  </div>
                )}
                {cxInstallStage === "failed" && (
                  <InstallFailedFallback
                    product="codex"
                    productLabel="Codex CLI"
                    lastLine={cxInstallLine}
                    helpUrl="https://github.com/takayukiyukii-commits/unicrew#codex-cli-が入らない時"
                  />
                )}

                {/* Login */}
                {cxStatus.installed &&
                  !cxStatus.logged_in &&
                  !codexLogin.pending && (
                    <div className="pt-2 border-t border-[var(--color-border)]">
                      <p className="text-[11.5px] text-[var(--color-muted)] mb-2 leading-relaxed">
                        {tr("settings.codex.loginIntro")}
                      </p>
                      <button
                        onClick={() => void startCxLogin()}
                        className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-[12.5px] bg-[var(--color-accent)] text-[var(--color-surface)] rounded-md hover:opacity-90 font-medium"
                      >
                        <LogIn size={13} />
                        {tr("settings.codex.loginCta")}
                      </button>
                    </div>
                  )}
                {(cxLoginStage === "starting" ||
                  cxLoginStage === "waiting_browser" ||
                  cxLoginStage === "polling") && (
                  <div className="pt-2 border-t border-[var(--color-border)] space-y-2">
                    <div className="flex items-center gap-2 text-[12px] text-[var(--color-text)]">
                      <Loader2 size={14} className="animate-spin text-[var(--color-accent)]" />
                      {cxLoginStage === "starting" && tr("settings.codex.preparing")}
                      {cxLoginStage === "waiting_browser" &&
                        tr("settings.codex.waitBrowser")}
                      {cxLoginStage === "polling" && tr("settings.codex.confirmingLogin")}
                    </div>
                    {cxLoginUrl && (
                      <div className="text-[11px] text-[var(--color-muted)] break-all">
                        {tr("settings.codex.openUrlHint")}
                        <br />
                        <a
                          href={cxLoginUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[var(--color-accent)] hover:underline font-mono"
                        >
                          {cxLoginUrl}
                        </a>
                      </div>
                    )}
                  </div>
                )}
                {cxLoginStage === "done" && cxStatus.logged_in && (
                  <div className="pt-2 border-t border-[var(--color-border)]">
                    <div className="flex items-center gap-2 text-[12px] text-emerald-600">
                      <CheckCircle2 size={14} />
                      {tr("settings.codex.loginDone")}
                    </div>
                  </div>
                )}
                {cxLoginStage === "failed" && (codexLogin.again || !cxStatus.logged_in) && (
                  <div className="pt-2 border-t border-[var(--color-border)]">
                    <div className="flex items-center gap-2 text-[12px] text-red-600">
                      <AlertCircle size={14} />
                      {tr("settings.codex.loginFailed")}
                    </div>
                  </div>
                )}
                {cxStatus.installed && cxStatus.logged_in && !codexLogin.pending && (
                  <button type="button" onClick={() => void loginAgain("codex")} className="text-[11.5px] text-[var(--color-accent)] underline">
                    {tr("settings.loginAgain")}
                  </button>
                )}
              </>
            )}
          </CategoryAccordion>

          {/* Gemini（Google 系カテゴリ） */}
          <CategoryAccordion
            category="google_family"
            connectedCount={
              (gmStatus?.installed && gmStatus.has_api_key_env ? 1 : 0) + (agStatus?.installed && agStatus.logged_in ? 1 : 0)
            }
            totalCount={showAntigravity ? 2 : 1}
            forceOpenSignal={forceOpenCategory === "google_family" ? forceOpenAccordionKey ?? 0 : undefined}
          >
            {showAntigravity && <AntigravityCard status={agStatus} refreshing={refreshing} login={antigravityLogin} refresh={checks.afterLogin} />}
            <div className="flex items-center justify-between mb-2">
              <strong className="font-semibold text-[12.5px]"><OfficialMark inline provider="gemini" />{tr("settings.gemini.title")}</strong>
              <button
                onClick={refreshStatus}
                disabled={refreshing}
                className="text-[11px] text-[var(--color-accent)] hover:underline disabled:opacity-50"
              >
                {tr("settings.recheck")}
              </button>
            </div>
            <p className="text-[11.5px] text-[var(--color-muted)] leading-relaxed mb-2">
              {tr("settings.gemini.intro1")}<span className="font-mono">@google/gemini-cli</span>{tr("settings.gemini.intro2")}<span className="font-mono">GEMINI_API_KEY</span>{tr("settings.gemini.intro3")}
              {showAntigravity && ` ${tr("settings.gemini.personalMoved")}`}
            </p>

            {gmStatus && (
              <>
                <StatusRow
                  label={<><AgentIcon provider="gemini" />{tr("settings.statusLabelGeminiCli")}</>}
                  ok={gmStatus.installed}
                  detail={gmStatus.version ?? tr("settings.notInstalled")}
                />
                <StatusRow
                  label={tr("settings.statusLabelAuth")}
                  ok={gmStatus.has_api_key_env}
                  detail={
                    gmStatus.has_api_key_env
                      ? tr("settings.gemini.envKeyDetected")
                      : gmStatus.logged_in
                        ? tr("settings.gemini.recordOnly")
                        : gmStatus.installed
                          ? tr("settings.gemini.notAuthenticated")
                          : tr("settings.geminiInstallRequired")
                  }
                />

                {/* Install */}
                {!gmStatus.installed && (gmInstallStage === "idle" || gmInstallStage === "failed") && (
                  <div className="pt-2 border-t border-[var(--color-border)]">
                    <p className="text-[11.5px] text-[var(--color-muted)] mb-2 leading-relaxed">
                      {tr("settings.gemini.installIntro")}
                    </p>
                    <button
                      onClick={startGmInstall}
                      className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-[12.5px] bg-[var(--color-accent)] text-[var(--color-surface)] rounded-md hover:opacity-90 font-medium"
                    >
                      <Download size={13} />
                      {tr("settings.gemini.installCta")}
                    </button>
                  </div>
                )}
                {gmInstallStage === "running" && (
                  <div className="pt-2 border-t border-[var(--color-border)]">
                    <div className="flex items-center gap-2 text-[12px] text-[var(--color-muted)] mb-1">
                      <Loader2 size={13} className="animate-spin" />
                      {tr("settings.gemini.installing")}
                    </div>
                    <div className="text-[10.5px] text-[var(--color-muted)] font-mono truncate">
                      {gmInstallLine}
                    </div>
                  </div>
                )}
                {gmInstallStage === "done" && (
                  <div className="pt-2 border-t border-[var(--color-border)] text-[12px] text-emerald-600 flex items-center gap-1.5">
                    <CheckCircle2 size={13} />
                    {tr("settings.gemini.installDone")}
                  </div>
                )}
                {gmInstallStage === "failed" && (
                  <InstallFailedFallback
                    product="gemini"
                    productLabel="Gemini CLI"
                    lastLine={gmInstallLine}
                    helpUrl="https://github.com/takayukiyukii-commits/unicrew#gemini-cli-が入らない時"
                  />
                )}
                {gmStatus.installed && !gmStatus.logged_in && !gmStatus.has_api_key_env && (
                  <div className="pt-2 border-t border-[var(--color-border)] text-[11.5px] text-[var(--color-muted)] leading-relaxed">
                    {tr("settings.gemini.authMethodsHint")}
                    <ul className="list-disc pl-4 mt-1 space-y-0.5">
                      <li>
                        <span className="font-mono">gemini</span>{tr("settings.gemini.authMethod1Post")}
                      </li>
                      <li>
                        {tr("settings.gemini.authMethod2Pre")}<span className="font-mono">GEMINI_API_KEY</span>{tr("settings.gemini.authMethod2Post")}
                      </li>
                    </ul>
                  </div>
                )}
              </>
            )}
            {!gmStatus && (
              <div className="flex items-center gap-2 text-[12px] text-[var(--color-muted)]">
                {refreshing && <Loader2 size={14} className="animate-spin" />}
                {tr(refreshing ? "common.checking" : "providerOverview.state.unknown")}
              </div>
            )}
          </CategoryAccordion>

          {/* ローカル / OSS 系。自動で入れられるかは、下の表の kind に書く。 */}
          {(() => {
            type AcpRow = {
              provider: AcpCliProvider;
              label: string;
              description: string;
              installHelpUrl: string;
              /** "auto" = installAcpCli 実行可。"manual" = 手動インストール案内のみ。 */
              kind: "auto" | "manual";
            };
            const acpRows: AcpRow[] = [
              {
                provider: "goose",
                label: "Goose",
                description: tr("settings.acp.goose.desc"),
                installHelpUrl:
                  "https://github.com/block/goose/releases/latest",
                kind: "manual",
              },
              {
                provider: "opencode",
                label: "OpenCode",
                description: tr("settings.acp.opencode.desc"),
                installHelpUrl: "https://opencode.ai/docs/install/",
                kind: "auto",
              },
              {
                provider: "ollama",
                label: "Ollama",
                description: tr("settings.acp.ollama.desc"),
                installHelpUrl: "https://ollama.com/download",
                kind: "auto",
              },
              {
                provider: "codex-acp",
                label: "Codex-ACP",
                description: tr("settings.acp.codexAcp.desc"),
                installHelpUrl:
                  "https://github.com/zed-industries/codex-acp",
                kind: "auto",
              },
              {
                provider: "kiro",
                label: "Kiro CLI",
                description: tr("settings.acp.kiro.desc"),
                installHelpUrl: "https://kiro.dev/",
                kind: "manual",
              },
              {
                provider: "qwen",
                label: "Qwen Code",
                description: tr("settings.acp.qwen.desc"),
                installHelpUrl: "https://github.com/QwenLM/qwen-code",
                kind: "auto",
              },
              {
                provider: "kimi",
                label: "Kimi Code CLI",
                description: tr("settings.acp.kimi.desc"),
                installHelpUrl: "https://github.com/MoonshotAI/kimi-code",
                kind: "manual",
              },
              {
                provider: "grok",
                label: "Grok CLI",
                description: tr("settings.acp.grok.desc"),
                installHelpUrl: "https://docs.x.ai/build/cli/reference",
                kind: "auto",
              },
              {
                provider: "fx",
                label: "fx",
                description: tr("settings.acp.fx.desc"),
                installHelpUrl: "https://fx.sh/docs/getting-started/installation",
                kind: "manual",
              },
              {
                provider: "muse",
                label: "Muse Code",
                description: tr("settings.acp.muse.desc"),
                installHelpUrl: "https://dev.meta.ai/docs/muse-code",
                kind: "manual",
              },
              {
                provider: "pi",
                label: "Pi",
                description: tr("settings.acp.pi.desc"),
                installHelpUrl: "https://pi.dev/",
                kind: "manual",
              },
              {
                provider: "cursor",
                label: "Cursor Agent",
                description: tr("settings.acp.cursor.desc"),
                installHelpUrl: "https://cursor.com/docs/cli/overview",
                kind: "manual",
              },
            ];
            const manual = acpRows.filter(r => r.kind === "manual" && r.provider !== "cursor" && !acpStates[r.provider].status?.installed);
            const renderAgent = (r: AcpRow) => {
              const s = acpStates[r.provider];
              const installed = !!s.status?.installed;
              const version = s.status?.version ?? null;
              const running = s.stage === "running";
              return (
                <div
                  key={r.provider}
                  tabIndex={-1}
                  data-ai-row={r.provider}
                  className="border border-[var(--color-border)] rounded-xl p-3 bg-[var(--color-surface)]"
                >
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-semibold text-[12.5px]">
                      <OfficialMark inline provider={r.provider} fallback={<CategoryDot category="open_local" size={8} className="mr-2" />} />{agentTitle(r.provider, r.label)}
                    </span>
                    {installed ? (
                      <span className="inline-flex items-center gap-1 text-[10.5px] text-emerald-600">
                        <CheckCircle2 size={12} />
                        {version ?? tr("settings.acp.installedShort")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--color-muted)]">
                        <AlertCircle size={12} />
                        {tr(s.status ? "settings.acp.notInstalledShort" : refreshing ? "common.checking" : "providerOverview.state.unknown")}
                      </span>
                    )}
                    {r.kind === "manual" && (
                      <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-surface)] text-[var(--color-secondary-text)]">
                        {tr("settings.acp.manualOnly")}
                      </span>
                    )}
                    <a
                      href={r.installHelpUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto inline-flex items-center gap-1 text-[10.5px] text-[var(--color-accent)] hover:underline"
                    >
                      {r.kind === "manual" ? tr("settings.acp.installSteps") : tr("settings.acp.manualSteps")}
                      <ExternalLink size={10} />
                    </a>
                  </div>
                  <p className="text-[11.5px] text-[var(--color-muted)] leading-relaxed mb-2">
                    {r.description}
                  </p>
                  {r.kind === "auto" && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void startAcpInstall(
                            r.provider as AcpCliAutoInstallProvider,
                          )
                        }
                        disabled={running}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--color-accent)] text-[var(--color-surface)] text-[11.5px] font-semibold hover:opacity-90 disabled:opacity-50 disabled:cursor-wait"
                      >
                        {running ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Download size={12} />
                        )}
                        {installed
                          ? running
                            ? tr("settings.acp.updating")
                            : tr("settings.acp.reinstall")
                          : running
                            ? tr("settings.acp.installingShort")
                            : tr("settings.acp.autoInstall")}
                      </button>
                      {s.stage === "done" && (
                        <span className="text-[10.5px] text-emerald-600 inline-flex items-center gap-1">
                          <CheckCircle2 size={12} />
                          {tr("settings.acp.done")}
                        </span>
                      )}
                      {s.stage === "failed" && (
                        <span className="text-[10.5px] text-rose-600 inline-flex items-center gap-1">
                          <AlertCircle size={12} />
                          {tr("settings.acp.failed")}
                        </span>
                      )}
                    </div>
                  )}
                  {r.kind === "auto" &&
                    s.line &&
                    (running || s.stage === "failed") && (
                      <pre className="mt-2 text-[10.5px] text-[var(--color-muted)] bg-[var(--color-surface)] rounded p-2 max-h-20 overflow-auto whitespace-pre-wrap break-all">
                        {s.line}
                      </pre>
                    )}
                  {installed && PROVIDERS.find((p) => p.id === r.provider)?.canLogout && (
                    <ProviderLogout provider={r.provider} refresh={checks.afterLogin} />
                  )}
                  {installed && onAddSession && PROVIDERS.find((p) => p.id === r.provider)?.savedSessions && (
                    <AcpSessions key={shortcutProject} provider={r.provider as Provider} folder={shortcutProject} add={onAddSession} />
                  )}
                </div>
              );
            };
            const connected = acpRows.filter(
              (r) => acpStates[r.provider].status?.installed,
            ).length;
            return (
              <CategoryAccordion
                category="open_local"
                connectedCount={connected}
                totalCount={acpRows.length}
                forceOpenSignal={
                  forceOpenCategory === "open_local"
                    ? forceOpenAccordionKey ?? 0
                    : undefined
                }
              >
                <p className="text-[11.5px] text-[var(--color-muted)] leading-relaxed mb-3">
                  {tr("settings.acp.intro")}
                  <strong>Ollama → OpenCode → UNICREW</strong>
                  {tr("settings.acp.introMid")}
                </p>
                <div className="space-y-2">
                  {acpRows.filter(r => !manual.includes(r)).map(renderAgent)}
                  {!!manual.length && <details data-manual-agents="" className="space-y-2">
                    <summary className="cursor-pointer py-2 text-xs"><SettingTile item="providers" />{tr("settings.acp.moreManual", { names: manual.map(r => r.label).join(", ") })}</summary>
                    {manual.map(renderAgent)}
                  </details>}
                </div>
                <p className="text-[10.5px] text-[var(--color-muted)] italic mt-3">
                  {tr("settings.acp.footnote")}
                </p>
              </CategoryAccordion>
            );
          })()}
          </SettingGroup>
          </div>
          <div id="settings-sec-permissions" data-settings-sec="permissions" hidden={activeSec !== "permissions"} className="settings-page">
          {onOpenAiGuard && <section className="text-[13px]"><div className="flex flex-wrap items-center justify-between gap-2">
              <span>{tr("settings.aiGuard.body")}</span>
              <button type="button" data-testid="setting-aiGuard" onClick={() => void leave(onOpenAiGuard)}
                className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-[12.5px] hover:bg-[var(--color-surface)]"><SettingTile item="aiGuard" />
                {tr("settingsItem.aiGuard")}
              </button>
            </div></section>}
          <ConversationAutomation key={automation?.id} target={automation} />
          <NewChatSettings part="permission" target={automation?.project} projectRef={projectPermission} />
          <SettingGroup item="androidProposals" heading={<h4>{tr("settingsGroup.project")}</h4>} className="space-y-3 text-[13px] text-[var(--color-text)]">
            <SettingRow item="androidProposals">
              <input type="checkbox" role="switch" data-testid="setting-androidProposals" aria-describedby="android-allow-help"
                checked={settings.androidProposals === true} disabled={!androidAvailable() && !settings.androidProposals}
                onChange={(event) => saveNow({ ...settings, androidProposals: event.target.checked || undefined })} />
              {tr("settingsItem.androidProposals")}
            </SettingRow>
            <p id="android-allow-help" className="text-xs leading-relaxed">{tr(androidAvailable() ? "android.scope" : "android.windows")}</p>
            <button type="button" className="set-link" onClick={() => jumpTo("preview", "androidPreview")}><SettingTile item="androidPreview" />
              {tr("settingsItem.androidPreview")}
            </button>
            {settings.conversationTools !== true && <button type="button" className="set-link"
              onClick={() => jumpTo("tools", "conversationTools")}><SettingTile item="conversationTools" />{tr("settingsItem.conversationTools")}</button>}
            <SettingRow item="projectTools">
              <input type="checkbox" role="switch" data-testid="setting-projectTools" aria-describedby="project-tools-help"
                checked={settings.projectTools === true} disabled={settings.conversationTools !== true && !settings.projectTools}
                onChange={(event) => saveNow({ ...settings, projectTools: event.target.checked || undefined })} />
              {tr("settingsItem.projectTools")}
            </SettingRow>
            <p id="project-tools-help" className="text-xs">{tr(settings.conversationTools === true ? "projectTools.help" : "settingsTools.needsTools")}</p>
            <SettingRow item="workspaceTools">
              <input type="checkbox" role="switch" data-testid="setting-workspaceTools" aria-describedby="workspace-tools-help"
                checked={settings.workspaceTools === true} disabled={settings.conversationTools !== true && !settings.workspaceTools}
                onChange={(event) => saveNow({ ...settings, workspaceTools: event.target.checked || undefined,
                  ...(!event.target.checked && {browserTools:undefined,githubTools:undefined,privateTools:undefined,linkTools:undefined,feedbackTools:undefined}) })} />
              {tr("settingsItem.workspaceTools")}
            </SettingRow>
            <p id="workspace-tools-help" className="text-xs">{tr(settings.conversationTools === true ? "workspaceTools.help" : "settingsTools.needsTools")}</p>
          </SettingGroup>
          <SettingGroup item="browserTools" heading={<h4>{tr("settingsGroup.external")}</h4>} className="space-y-3 text-[13px] text-[var(--color-text)]">
            <SettingRow item="browserTools">
              <input type="checkbox" role="switch" data-testid="setting-browserTools" aria-describedby="browser-tools-help"
                checked={settings.browserTools === true} disabled={(!settings.workspaceTools || !settings.conversationTools) && !settings.browserTools}
                onChange={(event) => saveNow({ ...settings, browserTools:event.target.checked || undefined })}/>
              {tr("settingsItem.browserTools")}
            </SettingRow>
            <p id="browser-tools-help" className="text-xs">{tr("browserTools.help")}</p>
            <SettingRow item="githubTools">
              <input type="checkbox" role="switch" data-testid="setting-githubTools" aria-describedby="github-tools-help"
                checked={settings.githubTools === true} disabled={(!settings.workspaceTools || !settings.conversationTools) && !settings.githubTools}
                onChange={(event) => saveNow({ ...settings, githubTools:event.target.checked || undefined })}/>
              {tr("settingsItem.githubTools")}
            </SettingRow>
            <p id="github-tools-help" className="text-xs">{tr("githubTools.help")}</p>
            <SettingRow item="feedbackTools">
              <input type="checkbox" role="switch" data-testid="setting-feedbackTools" aria-describedby="feedback-tools-help"
                checked={settings.feedbackTools === true} disabled={(!settings.workspaceTools || !settings.conversationTools) && !settings.feedbackTools}
                onChange={(event) => saveNow({ ...settings, feedbackTools:event.target.checked || undefined })}/>
              {tr("settingsItem.feedbackTools")}
            </SettingRow>
            <p id="feedback-tools-help" className="text-xs">{tr("feedbackTools.help")}</p>
            <SettingRow item="linkTools">
              <input type="checkbox" role="switch" data-testid="setting-linkTools" aria-describedby="link-tools-help"
                checked={settings.linkTools === true} disabled={(!settings.workspaceTools || !settings.conversationTools) && !settings.linkTools}
                onChange={(event) => saveNow({ ...settings, linkTools:event.target.checked || undefined })}/>
              {tr("settingsItem.linkTools")}
            </SettingRow>
            <p id="link-tools-help" className="text-xs">{tr("linkTools.help")}</p>
          </SettingGroup>
          <SettingGroup item="privateTools" heading={<h4>{tr("settingsGroup.private")}</h4>} className="space-y-3 text-[13px] text-[var(--color-text)]">
            <SettingRow item="privateTools">
              <input type="checkbox" role="switch" data-testid="setting-privateTools" aria-describedby="private-tools-help"
                checked={settings.privateTools === true} disabled={(!settings.workspaceTools || !settings.conversationTools) && !settings.privateTools}
                onChange={(event) => saveNow({ ...settings, privateTools:event.target.checked || undefined })}/>
              {tr("settingsItem.privateTools")}
            </SettingRow>
            <p id="private-tools-help" className="text-xs">{tr("privateTools.help")}</p>
            <SettingRow item="mcpTools">
              <input type="checkbox" role="switch" data-testid="setting-mcpTools" aria-describedby="mcp-tools-help"
                checked={settings.mcpTools === true} disabled={settings.conversationTools !== true && !settings.mcpTools}
                onChange={(event) => saveNow({ ...settings, mcpTools: event.target.checked || undefined })} />
              {tr("settingsItem.mcpTools")}
            </SettingRow>
            <p id="mcp-tools-help" className="text-xs">{tr(settings.conversationTools === true ? "mcpTools.help" : "settingsTools.needsTools")}</p>
            <SettingRow item="questionTools">
              <input type="checkbox" role="switch" data-testid="setting-questionTools" aria-describedby="question-tools-help"
                checked={settings.questionTools === true} disabled={settings.conversationTools !== true && !settings.questionTools}
                onChange={(event) => saveNow({ ...settings, questionTools: event.target.checked || undefined })} />
              {tr("settingsItem.questionTools")}
            </SettingRow>
            <p id="question-tools-help" className="text-xs">{tr(settings.conversationTools === true ? "questionTools.help" : "settingsTools.needsTools")}</p>
            <SettingRow item="settingsTools">
              <input type="checkbox" role="switch" data-testid="setting-settingsTools" aria-describedby="settings-tools-help"
                checked={settings.settingsTools === true} disabled={settings.conversationTools !== true && !settings.settingsTools}
                onChange={(event) => saveNow({ ...settings, settingsTools: event.target.checked || undefined })} />
              {tr("settingsItem.settingsTools")}
            </SettingRow>
            <p id="settings-tools-help" className="text-xs leading-relaxed">
              {tr(settings.conversationTools === true ? "settingsTools.help" : "settingsTools.needsTools")}
            </p>
          </SettingGroup>
          </div>
          <div id="settings-sec-usage" data-settings-sec="usage" hidden={activeSec !== "usage"} className="settings-page">
          <AccountUsage on={activeSec === "usage"} spent={settings.usageSpent === true} />
          <section className="space-y-3 rounded-xl border border-[var(--color-border)] p-4 text-[13px]">
            <SettingRow item="usageSpent">
              <input type="checkbox" role="switch" data-testid="setting-usageSpent" checked={settings.usageSpent === true}
                onChange={(e) => saveNow({ ...settings, usageSpent: e.target.checked || undefined })} />
              {tr("settingsItem.usageSpent")}
            </SettingRow>
            <SettingRow item="limitFallbackModel">
              {tr("settingsItem.limitFallbackModel")}
              <select data-testid="setting-limitFallbackModel" className="rounded-md border bg-[var(--color-surface)] px-2 py-1.5"
                value={validTurnModel(settings.limitFallbackModel) ? settings.limitFallbackModel : ""}
                onChange={(e) => saveNow({ ...settings, limitFallbackModel: validTurnModel(e.target.value) ? e.target.value : undefined })}>
                <option value="">{tr("usageSettings.none")}</option>
                {turnModels.map((m) => <option key={m} value={m}>{modelTitle(m)}</option>)}
              </select>
            </SettingRow>
            <p className="text-xs leading-relaxed text-[var(--color-secondary-text)]">{tr("usageSettings.switchHelp")}</p>
            <p className="text-xs leading-relaxed text-[var(--color-secondary-text)]">{tr("usageSettings.waitHelp")}</p>
            <SettingRow item="jobTokenBudget">
              {tr("settingsItem.jobTokenBudget")}
              <select data-testid="setting-jobTokenBudget" className="rounded-md border bg-[var(--color-surface)] px-2 py-1.5"
                value={validBudget(settings.jobTokenBudget) ? settings.jobTokenBudget : ""}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  saveNow({ ...settings, jobTokenBudget: validBudget(value) ? value : undefined });
                }}>
                <option value="">{tr("usageSettings.unlimited")}</option>
                {tokenBudgets.map((n) => <option key={n} value={n}>{n.toLocaleString()}</option>)}
              </select>
            </SettingRow>
            <p className="text-xs leading-relaxed text-[var(--color-secondary-text)]">{tr("usageSettings.budgetHelp")}</p>
          </section>
          <DeviceUsage />
          <PriceSettings />

          </div>
          <div id="settings-sec-organization" data-settings-sec="organization" hidden={activeSec !== "organization"} className="settings-page">
          <ConversationSettings settings={settings} change={(patch) => saveNow({ ...settings, ...patch })} />
          <SideTabsSettings settings={settings} change={(patch) => saveNow({ ...settings, ...patch })} />
          </div>
          <div id="settings-sec-project" data-settings-sec="project" hidden={activeSec !== "project"} className="settings-page">
          <ProjectSettings settings={settings} target={automation?.project} onStart={(part) => {
            if (part === "agent") {
              projectAgent.current?.();
              jumpTo("ai", "startAgent");
            } else {
              projectPermission.current?.();
              jumpTo("permissions", "startPermission");
            }
          }} />
          <SettingRow item="ghqCloneLayout">
            <span>{tr("settingsItem.ghqCloneLayout")}<small className="block">{tr("repo.layout")}</small></span>
            <input type="checkbox" role="switch" data-testid="setting-ghqCloneLayout" className="h-4 w-4 accent-indigo-600"
              checked={settings.ghqCloneLayout === true}
              onChange={(e) => saveNow({ ...settings, ghqCloneLayout: e.target.checked || undefined })} />
          </SettingRow>
          <RecentWorkspaces />
          </div>
          <div id="settings-sec-diffs" data-settings-sec="diffs" hidden={activeSec !== "diffs"} className="settings-page">
          <ReviewSettings settings={settings} onChange={saveNow} />
          <button type="button" className="set-link"
            data-web-pr-settings="" onClick={() => jumpTo("preview", "browserPulls")}><SettingTile item="browserPulls" />
            {tr("web.pullSettings")}
          </button>
          </div>
          <div id="settings-sec-changes" data-settings-sec="changes" hidden={activeSec !== "changes"} className="settings-page">
          <section className="space-y-2 rounded-xl border border-[var(--color-border)] p-4 text-[13px]">
            <p>{tr("worktree.shared")}</p>
            <SettingRow item="autoUpdateDefault">
              <input type="checkbox" role="switch" data-testid="setting-autoUpdateDefault" aria-describedby="default-branch-help"
                checked={settings.autoUpdateDefault === true}
                onChange={(event) => saveNow({ ...settings, autoUpdateDefault: event.target.checked || undefined })} />
              {tr("settingsItem.autoUpdateDefault")}
            </SettingRow>
            <p id="default-branch-help">{tr("settingsHint.autoUpdateDefault")}</p>
            <ShortWriterSettings kind="changeWriter" settings={settings} change={(patch) => saveNow({ ...settings, ...patch })} />
            <GitWritingSettings settings={settings} change={(patch) => { saveNow({ ...settings, ...patch }); }} />
            <SettingRow item="prWriting">
              <input type="checkbox" role="switch" data-testid="setting-prWriting" aria-describedby="prWriting-help"
                checked={settings.prWriting === true}
                onChange={(event) => saveNow({ ...settings, prWriting: event.target.checked || undefined })} />
              {tr("settingsItem.prWriting")}
            </SettingRow>
            <p id="prWriting-help">{tr("settingsHint.prWriting")}</p>
          </section>
          </div>
          <div id="settings-sec-worktrees" data-settings-sec="worktrees" hidden={activeSec !== "worktrees"} className="settings-page">
          <WorktreeSettings settings={settings} onChange={(patch) => {
            const current = settingsRef.current;
            if (!onSave({ ...current, ...patch }, current)) showToast(tr("settings.saveFailed"), "error");
          }} />
          </div>
          <div id="settings-sec-devices" data-settings-sec="devices" hidden={activeSec !== "devices"} className="settings-page">
          <section className="border border-[var(--color-border)] rounded-xl p-4 space-y-2">
            <p id="devices-help" className="text-[12px] text-[var(--color-muted)] leading-relaxed">{tr("devices.description")}</p>
            {onOpenDevices && (
              <button type="button" data-testid="setting-devicesOpen" aria-describedby="devices-help" onClick={() => void leave(onOpenDevices)}
                className="px-3 py-1.5 text-[12.5px] rounded-md border border-[var(--color-border)] hover:bg-[var(--color-surface)]"><SettingTile item="devicesOpen" />
                {tr("settingsItem.devicesOpen")}
              </button>
            )}
          </section>
          </div>
          <div id="settings-sec-routines" data-settings-sec="routines" hidden={activeSec !== "routines"} className="settings-page">
          <section className="border border-[var(--color-border)] rounded-xl p-4 space-y-2">
            <p className="text-[12px] text-[var(--color-muted)] leading-relaxed">{tr("settings.routinesIntro")}</p>
            <SettingRow item="workflows">
              <input type="checkbox" role="switch" data-testid="setting-workflows" aria-describedby="workflow-help"
                checked={settings.workflows === true}
                onChange={(event) => saveNow({ ...settings, workflows: event.target.checked || undefined })} />
              {tr("settingsItem.workflows")}
            </SettingRow>
            <p id="workflow-help" className="text-xs leading-relaxed">{tr("settingsHint.workflows")}</p>
            <SettingRow item="emptyWorkflowLimit">
              {tr("settingsItem.emptyWorkflowLimit")}
              <select className="rounded border p-1" data-testid="setting-emptyWorkflowLimit" value={settings.emptyWorkflowLimit ?? 10}
                onChange={(event) => saveNow({ ...settings, emptyWorkflowLimit: event.target.value === "10" ? undefined : Number(event.target.value) })}>
                {[0, 5, 10, 30].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </SettingRow>
            {onOpenRoutines && (
              <button type="button" data-testid="setting-routines" onClick={() => void leave(onOpenRoutines)} className="px-3 py-1.5 text-[12.5px] rounded-md border border-[var(--color-border)] hover:bg-[var(--color-surface)]"><SettingTile item="routines" />
                {tr("settings.routinesOpen")}
              </button>
            )}
          </section>
          </div>
          <div id="settings-sec-tools" data-settings-sec="tools" hidden={activeSec !== "tools"} className="settings-page">
          <section className="space-y-2 rounded-xl p-4">
            <ConversationToolSettings settings={settings} onSave={onSave} />
            <McpSettings target={automation?.project} />
            <SkillSettings key={JSON.stringify(automation?.project)} target={automation?.project} />
          </section>
          </div>
          <div id="settings-sec-audio" data-settings-sec="audio" hidden={activeSec !== "audio"} className="settings-page">
          <VoiceSettings settings={settings} project={shortcutProject} update={(patch) => {
            const current = settingsRef.current;
            const ok = onSave({ ...current, ...patch }, current);
            if (!ok) showToast(tr("settings.saveFailed"), "error");
            return ok;
          }} />
          <MicrophoneTest choices={settings.voiceMicrophones} />
          <SettingGroup item="pushToTalk" heading={<h4 data-testid="setting-pushToTalk" tabIndex={-1} className="font-semibold">{tr("settings.openaiKey.heading")}</h4>} className="space-y-3 rounded-xl border border-[var(--color-border)] p-4 text-[13px]">
            <p className="text-[12px] leading-relaxed text-[var(--color-muted)]">{tr("settings.pushToTalk.body")}</p>
            <p className="text-[12px] leading-relaxed text-[var(--color-muted)]">
              {tr(settings.voiceInput === "local" ? "settings.pushToTalk.local" : "settings.openaiKey.intro")}
            </p>
            {tapAvailable() && settings.voiceInput === undefined && (
              <div>
                <SettingRow item="pttTap">
                  <input type="checkbox" role="switch" data-testid="setting-pttTap" checked={settings.pttTap !== false}
                    onChange={(e) => saveNow({ ...settings, pttTap: e.target.checked ? undefined : false })} />
                  <span>{tr("settingsItem.pttTap")}</span>
                </SettingRow>
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-muted)]">{tr("settings.pttTap.help")}</p>
              </div>
            )}
          </SettingGroup>
          <SettingGroup item="voiceKey" heading={<h4><label htmlFor="openai-registration">{tr("settingsGroup.openAIKey")}</label></h4>} className="space-y-3">
            <div className="relative">
              <input id="openai-registration"
                data-testid="setting-voiceKey"
                aria-label={tr("settings.openaiKey.label")}
                type="password" autoComplete="off" spellCheck={false} data-registration={keyStates.openai ?? "empty"}
                value={openaiKey}
                onChange={(e) => { dirtyKeysRef.current.openai = true; setOpenaiKeyLocal(e.target.value); }}
                disabled={closing}
                onBlur={() => void flushKeys()}
                placeholder={tr("keyStore." + (keyStates.openai ?? "empty"))}
                className="w-full rounded-md border border-[var(--color-border)] px-3 py-2 pr-9 font-mono text-sm"
              />
              <p className="pt-1 text-xs text-[var(--color-muted)]">{tr("keyStore.help")}</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <a
                href="https://platform.openai.com/api-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[var(--color-accent)] hover:underline"
              >
                {tr("settings.openaiKey.cta")}
                <ExternalLink size={11} />
              </a>
              {/* 鍵を読めなかったときも消せるように、欄が空でも押せる */}
              <button type="button" className="underline" disabled={closing} onClick={() => void removeRegistration("openai")}>
                {tr("settings.openaiKey.remove")}
              </button>
            </div>
          </SettingGroup>
          </div>
          <div id="settings-sec-capture" data-settings-sec="capture" hidden={activeSec !== "capture"} className="settings-page">
          <VoiceSettings part="capture" settings={settings} project={shortcutProject} update={(patch) => {
            const current = settingsRef.current;
            const ok = onSave({ ...current, ...patch }, current);
            if (!ok) showToast(tr("settings.saveFailed"), "error");
            return ok;
          }} />
          </div>
          <div id="settings-sec-preview" data-settings-sec="preview" hidden={activeSec !== "preview"} className="settings-page">
          <BrowserSettings settings={settings} onChange={(patch) => {
            const current = settingsRef.current;
            const ok = onSave({ ...current, ...patch }, current);
            if (!ok) showToast(tr("settings.saveFailed"), "error");
            return ok;
          }} />
          {activeSec === "preview" && <><BrowserAuthSettings /><InspectionHistorySettings /></>}
          <AndroidSettings enabled={settings.androidPreview === true}
            onEnable={(enable) => saveNow({ ...settings, androidPreview: enable || undefined })}
            permissions={() => jumpTo("permissions", "androidProposals")} />
          <PreviewWidthSetting settings={settings} onChange={(patch) => {
            const current = settingsRef.current;
            if (!onSave({ ...current, ...patch }, current)) showToast(tr("settings.saveFailed"), "error");
          }} />
          <div className="space-y-1.5 text-xs">
            <SettingRow item="fileOpenMode">
              {tr("settingsItem.fileOpenMode")}
              <select data-testid="setting-fileOpenMode" className="min-w-0 max-w-full rounded-lg bg-[var(--color-surface)] p-1.5 text-[var(--color-text)]"
                aria-describedby="file-open-help" value={fileOpenMode(settings.fileOpenMode) ?? ""}
                onChange={(event) => saveNow({ ...settings, fileOpenMode: fileOpenMode(event.currentTarget.value) })}>
                <option value="">{tr("openMode.default")}</option>
                <option value="preview">{tr("openMode.preview")}</option>
                <option value="editor">{tr("openMode.editor")}</option>
                <option value="system">{tr("openMode.system")}</option>
              </select>
            </SettingRow>
            <p id="file-open-help" className="leading-relaxed text-[var(--color-muted)]">
              {settings.fileOpenMode === "system" ? tr("openMode.systemHelp") : tr("openMode.help")}
            </p>
          </div>
          <PreferredEditorSetting value={settings.preferredEditor} project={shortcutProject}
            onChange={(preferredEditor) => saveNow({ ...settings, preferredEditor })} />
          <details className="space-y-2 text-xs leading-relaxed">
            <summary data-testid="setting-fileLimits" className="cursor-pointer font-medium"><SettingTile item="fileLimits" />{tr("settingsItem.fileLimits")}</summary>
            <p>{tr("fileLimits.image")}</p>
            <p>{tr("fileLimits.pdf")}</p>
            <p>{tr("fileLimits.font")}</p>
            <p>{tr("fileLimits.zip")}</p>
            <p>{tr("fileLimits.sqlite")}</p>
            <p>{tr("fileLimits.docx")}</p>
            <p>{tr("fileLimits.xlsx")}</p>
            <p>{tr("fileLimits.pptx")}</p>
            <p>{tr("fileLimits.epub")}</p>
            <p>{tr("fileLimits.packed")}</p>
            <p>{tr("fileLimits.table")}</p>
            <p>{tr("fileLimits.text")}</p>
            <p>{tr("fileLimits.html")}</p>
            <p>{tr("fileLimits.notebook")}</p>
            <p>{tr("fileLimits.graph")}</p>
          </details>
          </div>
          <div id="settings-sec-privacy" data-settings-sec="privacy" hidden={activeSec !== "privacy"} className="settings-page">
          <SettingGroup item="apiKey" heading={<h3 data-testid="setting-apiKey" tabIndex={-1}>{tr("settingsItem.apiKey")}</h3>}>
            <button type="button" className="set-link" onClick={() => jumpTo("audio", "voiceKey")}><SettingTile item="voiceKey" />
              {tr("settingsItem.voiceKey")}
            </button>
          </SettingGroup>
          {authMode === "apikey" && (
            <SettingGroup item="apiKey" heading={<h4 data-testid="setting-claudeKey" tabIndex={-1} className="font-semibold text-[13px]">{tr("settings.apikey.heading")}</h4>} className="border border-[var(--color-border)] rounded-xl p-4 space-y-3">
              <p className="text-[12px] text-[var(--color-muted)] leading-relaxed">
                {tr("settings.apikey.intro")}
              </p>
              <div className="flex items-center gap-2">
                <div className="flex-1 relative">
                  <input
                    aria-label={tr("settings.apikey.heading")}
                    type="password" autoComplete="off" spellCheck={false} data-registration={keyStates.anthropic ?? "empty"}
                    value={apiKey}
                    onChange={(e) => { dirtyKeysRef.current.anthropic = true; setApiKeyLocal(e.target.value); }}
                    disabled={closing}
                    onBlur={() => void flushKeys()}
                    placeholder={tr("keyStore." + (keyStates.anthropic ?? "empty"))}
                    className="w-full border border-[var(--color-border)] rounded-md px-3 py-2 text-sm pr-9 font-mono"
                  />
                  <p className="pt-1 text-xs text-[var(--color-muted)]">{tr("keyStore.help")}</p>
                  <button type="button" className="mt-1 text-xs underline" disabled={closing} onClick={() => void removeRegistration("anthropic")}>
                    {tr("settings.openaiKey.remove")}
                  </button>
                </div>
              </div>
              <a
                href="https://console.anthropic.com/settings/keys"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[12px] text-[var(--color-accent)] hover:underline"
              >
                {tr("settings.apikey.cta")}
                <ExternalLink size={11} />
              </a>
            </SettingGroup>
          )}

          {activeSec === "privacy" && <Measurements />}
          <section className="border border-[var(--color-border)] rounded-xl p-4 space-y-3">
            <SettingRow item="telemetry">
              <input
                type="checkbox" role="switch"
                data-testid="setting-telemetry" checked={usagePing}
                onChange={(e) => {
                  setUsagePingEnabled(e.target.checked);
                  setUsagePing(e.target.checked);
                }}
                className="w-4 h-4 mt-0.5"
              />
              <span className="flex-1">
                <span className="font-medium">{tr("settingsItem.telemetry")}</span>
                <span className="block text-[var(--color-muted)] text-[11.5px] mt-0.5 leading-relaxed">
                  {tr("settings.telemetry.body1")}<strong>{tr("settings.telemetry.bodyStrong")}</strong>{tr("settings.telemetry.body2")}
                </span>
              </span>
            </SettingRow>
            <SettingRow item="rememberDrafts">
              <input
                type="checkbox" role="switch"
                checked={settings.rememberDrafts === true}
                onChange={(e) => saveNow({ ...settings, rememberDrafts: e.target.checked || undefined })}
                className="w-4 h-4 mt-0.5"
                data-testid="setting-rememberDrafts"
              />
              <span className="flex-1">
                <span className="font-medium">{tr("settingsItem.rememberDrafts")}</span>
                <span className="block text-[var(--color-muted)] text-[11.5px] mt-0.5 leading-relaxed">
                  {tr("settings.rememberDrafts.body")}
                </span>
              </span>
            </SettingRow>
            <SettingRow item="recordDoneWork">
              <input
                type="checkbox" role="switch"
                checked={settings.recordDoneWork === true}
                onChange={(e) => saveNow({ ...settings, recordDoneWork: e.target.checked })}
                className="w-4 h-4 mt-0.5"
                data-testid="setting-recordDoneWork"
              />
              <span className="flex-1">
                <span className="font-medium">{tr("settingsItem.recordDoneWork")}</span>
                <span className="block text-[var(--color-muted)] text-[11.5px] mt-0.5 leading-relaxed">
                  {tr("settings.recordDoneWork.body")}
                </span>
              </span>
            </SettingRow>
          </section>

          </div>
          <div id="settings-sec-system" data-settings-sec="system" hidden={activeSec !== "system"} className="settings-page">
          <div className="space-y-1 rounded-lg border border-[var(--color-border)] p-3 text-[13px]">
            <SettingRow item="resourceWarnings">
              <input type="checkbox" role="switch" data-testid="setting-resourceWarnings" aria-describedby="resource-warnings-info"
                checked={settings.resourceWarnings !== false} onChange={(e) => saveNow({...settings,resourceWarnings:e.target.checked})} />
              {tr("settingsItem.resourceWarnings")}
            </SettingRow>
            <p id="resource-warnings-info" className="text-xs text-[var(--color-muted)]">{tr("resources.localOnly")}</p>
          </div>
          <Diagnostics version={UNICREW_VERSION} />
          <BackgroundSettings key={JSON.stringify([activity?.id, activity?.workspace])} settings={settings} view={activity} save={onSave} />
          <SystemGuardsSection key={guardVersion} onChanged={() => setGuardVersion((v) => v + 1)} />
          <details className="rounded-xl border border-[var(--color-border)] p-4 text-[13px]">
            <summary data-testid="setting-restoreDefaults" className="cursor-pointer font-semibold"><SettingTile item="restoreDefaults" />{tr("settingsItem.restoreDefaults")}</summary>
            <p className="my-2 text-[12px] text-[var(--color-muted)]">{tr("settings.resetHint")}</p>
            {SETTINGS_SECTIONS.map((sec) => {
              const items = resets.filter((d) => d.section === sec.id);
              if (!items.length) return null;
              return <div key={sec.id} className="mb-3 border-t pt-2">
                <div className="flex justify-between font-semibold">{tr(sec.labelKey)}
                  <button type="button" className="text-[var(--color-accent)]" onClick={() => resetSelected(items)}>{tr("settings.resetGroup")}</button>
                </div>
                {items.map((d) => <div key={d.id} className="flex justify-between py-1">
                  {tr(d.labelKey)}
                  <button type="button" onClick={() => resetSelected([d])} className="underline">{tr("appearance.reset")}</button>
                </div>)}
              </div>;
            })}
            {resets.length ? <button type="button" className="rounded-md border px-3 py-1.5" onClick={() => resetSelected(resets)}>{tr("settings.resetAll")}</button> : tr("settings.noReset")}
          </details>
          </div>
          <div id="settings-sec-experiments" data-settings-sec="experiments" hidden={activeSec !== "experiments"} className="settings-page">
          <section className="space-y-2 rounded-xl border border-[var(--color-border)] p-4 text-[13px]">
            <button type="button" className="set-link"
              onClick={() => jumpTo("worktrees", "fastWorktreeCheckout")}><SettingTile item="fastWorktreeCheckout" />{tr("settingsItem.fastWorktreeCheckout")}</button>
            <button type="button" className="set-link"
              onClick={() => jumpTo("routines", "workflows")}><SettingTile item="workflows" />{tr("settingsItem.workflows")}</button>
            <button type="button" className="set-link"
              onClick={() => jumpTo("preview", "androidPreview")}><SettingTile item="androidPreview" />{tr("settingsItem.androidPreview")}</button>
            <SettingRow item="reviewGuide">
              <input type="checkbox" role="switch" data-testid="setting-reviewGuide" aria-describedby="reviewGuide-help"
                checked={settings.reviewGuide === true}
                onChange={(event) => saveNow({ ...settings, reviewGuide: event.target.checked || undefined })} />
              {tr("settingsItem.reviewGuide")}
            </SettingRow>
            <p id="reviewGuide-help">{tr("settingsHint.reviewGuide")}</p>
          </section>
          </div>
          <div id="settings-sec-about" data-settings-sec="about" hidden={activeSec !== "about"} className="settings-page">
          <UnicrewSelfUpdateSection currentVersion={UNICREW_VERSION} update={appUpdate} />
          <CliCommandSection />

          <SettingGroup item="customScreen" heading={<h4 className="font-semibold text-[var(--color-text)] mb-1">
              {tr("settings.about.heading")}
            </h4>} className="border-t border-[var(--color-border)] pt-4 text-[12px] text-[var(--color-muted)] leading-relaxed">
            <p className="leading-relaxed mb-2">
              {tr("settings.about.body1Pre")}<strong>{tr("settings.about.body1Strong")}</strong>{tr("settings.about.body1Post")}
            </p>

            <div className="font-semibold text-[var(--color-text)] mb-1 mt-4">
              {tr("settings.about.legalHeading")}
            </div>
            <p className="leading-relaxed text-[11px]">
              {tr("settings.about.legalBody1Pre")}<strong>Anthropic, PBC</strong>{tr("settings.about.legalBody1Mid")}<strong>OpenAI, Inc.</strong>{tr("settings.about.legalBody1Post")}
            </p>
            <ul className="list-disc pl-4 space-y-0.5 mt-1 text-[11px]">
              <li>{tr("settings.about.trademark1")}</li>
              <li>{tr("settings.about.trademark2")}</li>
              <li>{tr("settings.about.trademark3")}</li>
            </ul>

            <div className="font-semibold text-[var(--color-text)] mb-1 mt-4">
              {tr("settings.about.ossHeading")}
            </div>
            <ul className="list-none space-y-0.5 text-[11px]">
              <li>
                <strong>agent-client-protocol (Apache-2.0)</strong>{tr("settings.about.ossBody1")}<span className="font-mono">THIRD_PARTY_LICENSES/agent-client-protocol/NOTICE.md</span>{tr("settings.about.ossBody2")}
              </li>
              <li>
                <details>
                  <summary className="cursor-pointer font-semibold"><SettingTile item={{icon:"Info"}} />T3 Code (MIT) · Copyright (c) 2026 T3 Tools Inc.</summary>
                  <pre className="mt-2 select-text whitespace-pre-wrap font-sans leading-relaxed">{process.env.NEXT_PUBLIC_T3_LICENSE}</pre>
                </details>
              </li>
              <li><DocumentLicenses /></li>
            </ul>
          </SettingGroup>
          <CustomScreenSettings />
          </div>
          <div id="settings-sec-archive" data-settings-sec="archive" hidden={activeSec !== "archive"} className="settings-page">
          <section className="border border-[var(--color-border)] rounded-xl p-4 space-y-2">
            <p id="archive-help" className="text-[12px] text-[var(--color-muted)] leading-relaxed">{tr("settingsHint.archive")}</p>
            {handled !== null && <p id="archive-count" className="text-[12px]">{handled ? tr("settingsHint.archiveCount", { n: handled }) : tr("settingsHint.archiveNone")}</p>}
            {onOpenArchive && (
              <button type="button" data-testid="setting-archiveOpen" aria-describedby={handled === null ? "archive-help" : "archive-help archive-count"}
                disabled={handled === 0} onClick={() => void leave(onOpenArchive)}
                className="px-3 py-1.5 text-[12.5px] rounded-md border border-[var(--color-border)] hover:bg-[var(--color-surface)] disabled:opacity-50"><SettingTile item="archiveOpen" />
                {tr("settingsItem.archiveOpen")}
              </button>
            )}
          </section>
          </div>
        </div>

        <div className="settings-foot flex shrink-0 items-center justify-end gap-2 px-5 py-3 border-t border-[var(--color-border)] bg-[var(--color-surface)]">
          {footerFailed && (
            <p role="alert" className="mr-auto border-l-2 border-red-500 pl-2 text-[12px] font-medium text-[var(--color-text)]">
              {tr("settings.saveFailed")}
            </p>
          )}
          {!footerFailed && <><CircleCheck size={16} aria-hidden/><span className="mr-auto">{tr("settings.footer.autoSaved")}</span></>}
          <button
            onClick={() => void close()}
            className="px-4 py-2 text-sm rounded-md bg-[var(--color-text)] text-[var(--color-surface)] hover:underline transition"
          >
            {tr("settings.footer.close")}
          </button>
        </div>
        </div>
        </div>
      </div>
    </div>
  );
}

/**
 * カテゴリ単位の accordion ラッパー。
 * プロバイダ拡張時に SettingsModal がフラットにスクロール地獄化することを防ぐ。
 *
 * 設計指針（AGENTS.md「UI 複雑化を避ける5原則」原則1+3）:
 * - 視覚要素は4色のみ（カテゴリ色）
 * - 通常はすべて閉じておき、検索結果や導入案内で選んだ場所を開く
 * - バッジで「N/M 接続」を常時表示
 */
function CategoryAccordion({
  category,
  connectedCount,
  totalCount,
  forceOpenSignal,
  children,
}: {
  category: ProviderCategory;
  connectedCount: number;
  totalCount: number;
  /**
   * 外部から「開いてほしい」シグナル（変化検出用キー）。
   * undefined → 何もしない。値が変わったタイミングで open=true を強制。
   */
  forceOpenSignal?: number;
  children: React.ReactNode;
}) {
  const { t: tr, locale } = useTranslation();
  const maker = category === "claude_family" ? "claude" : category === "openai_family" ? "codex" : "gemini";
  const allConnected = totalCount > 0 && connectedCount === totalCount;
  const partial = connectedCount > 0 && connectedCount < totalCount;
  const empty = totalCount === 0;

  // 更新で本人が開いた欄を閉じない。開き直すたびに初期状態へ戻す。
  const group = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (forceOpenSignal !== undefined && group.current) group.current.open = true;
  }, [forceOpenSignal]);

  return (
    <details ref={group} data-ai-group={category}>
      <summary>
        {category === "open_local" ? <SettingTile item={{icon:"Server"}} /> :
          <OfficialMark provider={maker} size={22} slot={34} fallback={<AgentMark provider={maker} />} />}
        <span className="font-semibold text-[13px] text-[var(--color-text)]">
          {categoryLabel(category, locale)}
        </span>
        <span
          className={clsx(
            "ml-auto text-[11px] px-2 py-0.5 rounded-full font-medium",
            empty
              ? "bg-[var(--color-surface)] text-[var(--color-secondary-text)]"
              : allConnected
                ? "bg-emerald-100 text-emerald-900"
                : partial
                  ? "bg-amber-100 text-amber-900"
                  : "bg-[var(--color-surface)] text-[var(--color-secondary-text)]",
          )}
        >
          {empty
            ? tr("settings.categoryEmpty")
            : allConnected
              ? tr("settings.categoryAllConnected")
              : tr("settings.categoryPartial", { connected: connectedCount, total: totalCount })}
        </span>
      </summary>
      <div className="space-y-2 text-[13px]">
        <p className="text-[10.5px] text-[var(--color-muted)] mb-1 italic leading-relaxed">
          {categoryDescription(category, locale)}
        </p>
        {children}
      </div>
    </details>
  );
}

function StatusRow({
  label,
  ok,
  detail,
}: {
  label: React.ReactNode;
  ok: boolean;
  detail: string;
}) {
  return (
    <div className="flex items-center justify-between text-[12.5px]">
      <div className="flex items-center gap-2">
        {ok ? (
          <CheckCircle2 size={14} className="text-emerald-500" />
        ) : (
          <AlertCircle size={14} className="text-amber-500" />
        )}
        <span>{label}</span>
      </div>
      <span className="text-[var(--color-muted)] font-mono text-[11.5px] truncate max-w-[60%]">
        {detail}
      </span>
    </div>
  );
}

/**
 * CLI が古い時に出す警告バナー。ワンクリックで `npm install -g <pkg>@latest` を実行する。
 */
function CliUpdateBanner({
  info,
  busy,
  line,
  onUpdate,
}: {
  info: { name: string; package: string; current: string | null; latest: string | null };
  busy: boolean;
  line: string;
  onUpdate: () => void;
}) {
  const { t: tr } = useTranslation();
  return (
    <div className="border border-amber-300 bg-amber-50 rounded-md px-3 py-2 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12px] text-amber-800">
          <AlertCircle size={13} />
          <span className="font-medium">{tr("settings.cliUpdate.title", { name: info.name })}</span>
          <span className="font-mono text-[11px] text-amber-700">
            {info.current ?? "—"} → {info.latest ?? "—"}
          </span>
        </div>
        <button
          type="button"
          onClick={onUpdate}
          disabled={busy}
          className="shrink-0 flex items-center gap-1 px-2.5 py-1 text-[11px] rounded-md bg-amber-600 text-white font-medium hover:opacity-90 disabled:opacity-50"
        >
          {busy ? (
            <>
              <Loader2 size={11} className="animate-spin" />
              {tr("settings.cliUpdate.updating")}
            </>
          ) : (
            <>
              <Download size={11} />
              {tr("settings.cliUpdate.updateNow")}
            </>
          )}
        </button>
      </div>
      {busy && line && (
        <div className="text-[10.5px] text-amber-700 font-mono truncate">
          {line}
        </div>
      )}
    </div>
  );
}

/**
 * 「あなた」プロフィール編集セクション。
 *
 * - 表示名 / アバター画像 / 1文字（絵文字 or 漢字）/ 背景色 を編集できる
 * - アバター画像があれば 1文字 / 背景色は無視される（CharacterAvatar と同じ優先度）
 * - onChange はフィールド更新ごとに親へ patch を投げ、settings に即マージ保存される
 */
const USER_ACCENT_PRESETS = [
  "#111827", // 黒（既定）
  "#1e40af", // 紺
  "#0f766e", // ティール
  "#16a34a", // 緑
  "#ca8a04", // 黄
  "#ea580c", // 橙
  "#db2777", // ピンク
  "#7c3aed", // 紫
];

function UserProfileSection({
  displayName,
  avatarPath,
  emoji,
  accentColor,
  onChange,
}: {
  displayName: string;
  avatarPath: string | null;
  emoji: string;
  accentColor: string;
  onChange: (patch: Partial<AppSettings>) => void;
}) {
  const { t: tr } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [dragHot, setDragHot] = useState(false);
  const handlePickAvatar = async () => {
    setBusy(true);
    try {
      const saved = await pickAndSaveAvatar();
      if (saved) {
        if (avatarPath) {
          await deleteAvatar(avatarPath).catch(() => {});
        }
        onChange({ userAvatarPath: saved });
      }
    } finally {
      setBusy(false);
    }
  };
  const handleClearAvatar = async () => {
    if (avatarPath) {
      await deleteAvatar(avatarPath).catch(() => {});
    }
    onChange({ userAvatarPath: null });
  };
  const handleDropFile = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      // png/jpg/webp/gif/svg 以外は弾く（Rust 側でも弾くが UI 側のフィードバックを早く返す）
      alert(tr("settings.profile.imageInvalid"));
      return;
    }
    setBusy(true);
    try {
      const saved = await saveAvatarFromFile(file);
      if (saved) {
        if (avatarPath) {
          await deleteAvatar(avatarPath).catch(() => {});
        }
        onChange({ userAvatarPath: saved });
      }
    } catch (e) {
      alert(
        tr("settings.profile.imageSaveFailed") +
          (e instanceof Error ? e.message : String(e)),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingGroup item="userName" heading={<h4 className="font-semibold text-[13px]">{tr("settings.profile.heading")}</h4>} className="border border-[var(--color-border)] rounded-xl p-4 space-y-3">
      <p className="text-[11.5px] text-[var(--color-muted)] leading-relaxed">
        {tr("settings.profile.intro")}
      </p>
      <div className="flex items-center gap-4">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!dragHot) setDragHot(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragHot(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragHot(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void handleDropFile(file);
          }}
          className={`relative rounded-full transition ${
            dragHot
              ? "ring-2 ring-[var(--color-accent)] ring-offset-2"
              : ""
          }`}
          title={tr("settings.profile.dragHint")}
        >
          <UserAvatar
            avatarPath={avatarPath}
            emoji={emoji}
            accentColor={accentColor}
            fallbackText={displayName.trim().charAt(0) || tr("settings.userNameInitial")}
            size={64}
          />
          {dragHot && (
            <div className="absolute inset-0 rounded-full bg-[var(--color-accent)]/20 flex items-center justify-center text-[10px] text-[var(--color-accent)] font-semibold pointer-events-none">
              {tr("settings.dropLabel")}
            </div>
          )}
        </div>
        <div className="flex-1 min-w-0 space-y-2">
          <label className="set-field"><SettingTile item="userName"/>
            <span className="block text-[11px] text-[var(--color-muted)] mb-0.5">
              {tr("settings.profile.displayName")}
              <span className="block text-xs font-normal text-[var(--color-muted)]">{tr("settings.profile.nameUse")}</span>
            </span>
            <input
              type="text"
              data-testid="setting-userName" value={displayName}
              onChange={(e) => onChange({ userDisplayName: e.target.value })}
              placeholder={tr("settings.profile.namePlaceholder")}
              className="w-full border border-[var(--color-border)] rounded-md px-2 py-1 text-[13px] bg-[var(--color-surface)] outline-none focus:border-[var(--color-accent)]"
            />
          </label>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              data-testid="setting-userAvatar" onClick={handlePickAvatar}
              disabled={busy}
              className="px-2.5 py-1 text-[11.5px] rounded-md border border-[var(--color-border)] hover:bg-[var(--color-surface)] disabled:opacity-50"
            ><SettingTile item="userAvatar" />
              {tr("settings.profile.pickImage")}
            </button>
            {avatarPath && (
              <button
                type="button"
                onClick={handleClearAvatar}
                className="px-2.5 py-1 text-[11.5px] rounded-md border border-[var(--color-border)] hover:bg-red-50 text-red-600"
              >
                {tr("settings.profile.clearImage")}
              </button>
            )}
            <span className="text-[10.5px] text-[var(--color-muted)]">
              {tr("settings.profile.dropHint")}
            </span>
          </div>
        </div>
      </div>
      {!avatarPath && (
        <div className="set-profile-fields">
          <label className="set-field"><SettingTile item="userEmoji"/>
            <span className="block text-[11px] text-[var(--color-muted)] mb-0.5">
              {tr("settings.profile.glyphLabel")}
            </span>
            <input
              type="text"
              data-testid="setting-userEmoji" value={emoji}
              onChange={(e) =>
                onChange({ userEmoji: e.target.value.slice(0, 4) })
              }
              maxLength={4}
              placeholder={tr("settings.profile.glyphPlaceholder")}
              className="w-full border border-[var(--color-border)] rounded-md px-2 py-1 text-[13px] bg-[var(--color-surface)] outline-none focus:border-[var(--color-accent)] text-center"
            />
          </label>
          <div data-testid="setting-userAccent" tabIndex={-1}><SettingTile item="userAccent" />
            <span className="block text-[11px] text-[var(--color-muted)] mb-0.5">
              {tr("settings.profile.bgColor")}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {USER_ACCENT_PRESETS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => onChange({ userAccentColor: c })}
                  className={`w-6 h-6 rounded-full border-2 transition ${
                    accentColor === c
                      ? "border-[var(--color-text)]"
                      : "border-white hover:scale-110"
                  }`}
                  style={{ background: c }}
                  aria-label={tr("settings.profile.bgColorLabel", { color: c })}
                  title={c}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </SettingGroup>
  );
}

/**
 * UNICREW 本体の自動アップデート UI。
 *
 * 流れ:
 *   1) 「最新版を確認」押下 → GitHub Releases の latest.json を fetch（plugin-updater が裏でやる）
 *   2) 新版があれば情報＋「ダウンロードして適用」ボタン
 *   3) 押下 → .exe/.msi をダウンロード → 署名検証 → 既存版置換 → 自動再起動
 *
 * 署名鍵：リポジトリ外の鍵保管フォルダで管理（Ed25519 / minisign 互換）。
 * 公開鍵は tauri.conf.json の plugins.updater.pubkey に直書きされており、
 * バイナリにビルドインされる。鍵が一致しないアップデートは弾かれる。
 */
/** 端末で使う `unicrew` コマンドを入れる・外す（追補635）。押したときだけ PATH を変える。 */
function CliCommandSection() {
  const { t: tr } = useTranslation();
  const [status, setStatus] = useState<CliStatus | null>(null);
  const [unread, setUnread] = useState(false);
  const [used, setUsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const first = useRef<HTMLButtonElement>(null);
  const second = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  // 読み込みの結果は、最後に頼んだものだけ使う（遅れて届いた古い状態で、押した結果を戻さない）。
  const latest = useRef(0);
  const mounted = useRef(true);
  const working = useRef(false);
  const again = useRef(false);
  const show = useCallback((s: CliStatus) => {
    refocus.current = !!second.current && document.activeElement === second.current;
    setStatus(s);
  }, []);
  // 2つ目の「外す」は片付くと消える。そこにキーボードの位置があったら、残るボタンへ移す。
  useEffect(() => {
    if (refocus.current && !second.current) first.current?.focus();
    refocus.current = false;
  }, [status]);
  const load = useCallback(() => {
    // 入れる・外すの途中に届いた知らせは、終わってから読み直す。
    if (working.current) { again.current = true; return; }
    const n = ++latest.current;
    cliStatus().then((s) => { if (mounted.current && n === latest.current) show(s); })
      .catch(() => { if (mounted.current && n === latest.current) setUnread(true); });
  }, [show]);
  useEffect(() => {
    mounted.current = true;
    let alive = true;
    let stop: (() => void) | null = null;
    // すぐに1回読んで出し、知らせの受け口ができたらもう一度読む（その間に写し直しが終わっても取りこぼさない）。
    load();
    void listenCliStatus(load).catch(() => () => {}).then((off) => {
      if (!alive) { off(); return; }
      stop = off;
      load();
    });
    return () => { alive = false; mounted.current = false; stop?.(); };
  }, [load]);
  const change = async (on: boolean) => {
    if (working.current) return;
    working.current = true;
    const n = ++latest.current;
    setUsed(true);
    setBusy(true);
    setError("");
    try {
      const next = await setCliCommand(on);
      if (mounted.current && n === latest.current) show(next);
    } catch (e) {
      const code = String(e).split(":")[0].trim();
      const known = ["foreign", "semicolon", "read", "partial"].includes(code) ? code : "other";
      if (mounted.current) setError(tr("cliCommand.failed." + known, { path: status?.launcher ?? "" }));
      again.current = true;
    } finally {
      // 終わるとボタンが逆の操作に変わる。続けて押した分で戻してしまわないよう、少しの間は受けない。
      await new Promise((done) => setTimeout(done, 500));
      working.current = false;
      if (mounted.current) setBusy(false);
      if (again.current) { again.current = false; load(); }
    }
  };
  // 途中で止まって残った物があるときは「外す」で片付ける。
  const removable = status ? status.installed || status.leftover : false;
  // 写しはあるのに PATH に無いとき（ほかのソフトが PATH を書き換えたなど）は、入れ直すのも片付けるのも選べる。
  const copyOnly = !!status && !removable && !!status.target;
  // Enter を押したままにすると押した扱いが続くので、最初の1回だけ受ける（「入れる」と「外す」が交互に動かないように）。
  const once = (e: React.KeyboardEvent) => { if (e.key === "Enter" && e.repeat) e.preventDefault(); };
  return (
    <SettingGroup item="cliCommand" heading={<h4 data-testid="setting-cliCommand" tabIndex={-1} className="font-semibold text-[13px]">{tr("settingsItem.cliCommand")}</h4>} className="border border-[var(--color-border)] rounded-xl p-4 space-y-2 text-[12.5px]">
      <p id="cliCommand-help" className="text-[var(--color-muted)]">{tr("cliCommand.help")}</p>
      {/* 状態と注意（別の unicrew が先に動くなど）は、読み上げでもまとめて届くよう1つの入れ物に入れる。
          設定を開いただけのときは知らせない（見ていない欄の「入っていません」だけが読まれるため）。 */}
      <div role="status" aria-live={used ? "polite" : "off"} aria-atomic="true" className="space-y-2">
        {!status ? <p>{tr(unread ? "cliCommand.unread" : "cliCommand.checking")}</p> : !status.supported ? <p>{tr("cliCommand.unsupported")}</p> : <>
        <p data-cli-state={status.installed ? "on" : status.leftover ? "partial" : copyOnly ? "copy" : "off"}>{tr(status.installed ? "cliCommand.installed" : status.leftover ? "cliCommand.leftover" : copyOnly ? "cliCommand.copyOnly" : "cliCommand.notInstalled")}</p>
        {status.installed && status.shadowedBy && <p>{tr("cliCommand.shadowed", { path: status.shadowedBy })}</p>}
        {status.installed && status.stale && <p className="[overflow-wrap:anywhere]">{tr(status.targetFound ? "cliCommand.stale" : "cliCommand.moved", { path: status.target })}</p>}
        </>}
      </div>
      {status?.supported && <>
        {status.installed && <p className="text-[var(--color-muted)] [overflow-wrap:anywhere]">{tr("cliCommand.where", { path: status.launcher })}</p>}
        {/* 押した後もキーボードの位置を失わないよう、disabled ではなく aria-disabled にする（二重押しは change が止める）。 */}
        <button ref={first} type="button" aria-describedby="cliCommand-help" aria-disabled={busy} onKeyDown={once}
          className="rounded-lg border border-[var(--color-border)] px-3 py-1 font-semibold aria-disabled:opacity-50"
          onClick={() => void change(!removable)}>
          {tr(removable ? "cliCommand.remove" : "cliCommand.install")}
        </button>
        {copyOnly && <button ref={second} type="button" aria-describedby="cliCommand-help" aria-disabled={busy} onKeyDown={once}
          className="ml-2 rounded-lg border border-[var(--color-border)] px-3 py-1 font-semibold aria-disabled:opacity-50"
          onClick={() => void change(false)}>
          {tr("cliCommand.remove")}
        </button>}
      </>}
      {error && <p role="alert">{error}</p>}
    </SettingGroup>
  );
}

function UnicrewSelfUpdateSection({
  currentVersion, update,
}: {
  currentVersion: string;
  update: UnicrewUpdate;
}) {
  const { t: tr } = useTranslation();
  const { info, checking, installing, onCheck, onInstall, errorMsg, progress, checkFailed } = update;
  // 表示用の実バージョン（tauri.conf.json の version）。ハードコードでなく実値を出す。
  const [realVersion, setRealVersion] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const { getVersion } = await import("@tauri-apps/api/app");
        const v = await getVersion();
        if (alive) setRealVersion(v);
      } catch {
        /* 非 Tauri 等は currentVersion prop へフォールバック */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  return (
    <SettingGroup item="selfUpdate" heading={<h4 data-testid="setting-selfUpdate" tabIndex={-1} className="font-semibold text-[13px] flex items-center gap-1.5">
        {tr("settings.selfUpdate.heading")}
        <span className="text-[10.5px] font-mono text-[var(--color-secondary-text)]">
          v{realVersion ?? currentVersion}
        </span>
        <BetaBadge />
      </h4>} className="border border-[var(--color-border)] rounded-xl p-4 space-y-3">
      <p className="text-[11.5px] text-[var(--color-secondary-text)] leading-relaxed">
        {tr("settings.selfUpdate.intro")}
      </p>
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={onCheck}
          disabled={checking || installing}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] rounded-md border border-[var(--color-border)] hover:bg-[var(--color-surface)] disabled:opacity-50"
        >
          {checking ? (
            <>
              <Loader2 size={11} className="animate-spin" />
              {tr("settings.selfUpdate.checking")}
            </>
          ) : (
            tr("settings.selfUpdate.checkLatest")
          )}
        </button>
        {info?.available && (
          <button
            type="button"
            onClick={onInstall}
            disabled={installing || checking}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] rounded-md bg-[var(--color-text)] text-[var(--color-surface)] font-semibold hover:underline disabled:opacity-50"
          >
            {installing ? (
              <>
                <Loader2 size={11} className="animate-spin" />
                {tr("settings.selfUpdate.installing")}
              </>
            ) : (
              <>{tr("settings.selfUpdate.installCta", { version: info.version })}</>
            )}
          </button>
        )}
      </div>
      {info?.available && info.body && (
        <details className="text-[11.5px] text-[var(--color-secondary-text)] leading-relaxed">
          <summary className="cursor-pointer text-[var(--color-text)] font-medium"><SettingTile item="selfUpdate" />
            {tr("settings.selfUpdate.showChangelog", { version: info.version })}
          </summary>
          <pre className="mt-1 whitespace-pre-wrap text-[11px] bg-[var(--color-surface)] rounded-md p-2 max-h-64 overflow-auto">
            {info.body}
          </pre>
        </details>
      )}
      {checkFailed && <p role="alert" className="text-xs border-l-2 border-red-500 pl-2 font-medium text-[var(--color-text)]">{checkFailed}</p>}
      {progress && (
        <div className="text-[11.5px] text-[var(--color-secondary-text)] font-mono">
          {progress}
        </div>
      )}
      {errorMsg && (
        <div className="text-[11.5px] border-l-2 border-red-500 pl-2 font-medium text-[var(--color-text)] leading-relaxed">
          {tr("settings.selfUpdate.error")}<span role="alert">{errorMsg}</span>
        </div>
      )}
    </SettingGroup>
  );
}

/**
 * 18 動作と保存：AI の作業中はスリープさせない／落ちたあとに作業中だった画面を開き直す（2026-12-13 段1）。
 * どちらも既定オン。押した瞬間に保存する（保存のボタンは要らない）。
 */
function SystemGuardsSection({ onChanged }: { onChanged: () => void }) {
  const { t: tr } = useTranslation();
  const [awake, setAwake] = useState(true);
  const [resume, setResume] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setAwake(readOnByDefault(KEEP_AWAKE_KEY));
    setResume(readOnByDefault(CRASH_RESUME_KEY));
  }, []);
  const toggle = (key: string, on: boolean, set: (v: boolean) => void) => {
    if (writeOnOff(key, on)) {
      set(on);
      setFailed(false);
      onChanged();
    } else {
      setFailed(true);
    }
  };
  return (
    <section className="space-y-3 p-3">
      <SettingRow item="keepAwake">
        <input type="checkbox" role="switch" className="mt-0.5" data-testid="setting-keepAwake" checked={awake} onChange={(e) => toggle(KEEP_AWAKE_KEY, e.target.checked, setAwake)} />
        <span>
          <span className="font-semibold">{tr("settingsItem.keepAwake")}</span>
          <span className="block text-[11.5px] text-[var(--color-muted)] leading-relaxed">{tr("settings.keepAwakeHint")}</span>
        </span>
      </SettingRow>
      <SettingRow item="crashResume">
        <input type="checkbox" role="switch" className="mt-0.5" data-testid="setting-crashResume" checked={resume} onChange={(e) => toggle(CRASH_RESUME_KEY, e.target.checked, setResume)} />
        <span>
          <span className="font-semibold">{tr("settingsItem.crashResume")}</span>
          <span className="block text-[11.5px] text-[var(--color-muted)] leading-relaxed">{tr("settings.crashResumeHint")}</span>
        </span>
      </SettingRow>
      {failed && <p role="alert" className="text-[11.5px] text-red-600">{tr("settings.saveFailed")}</p>}
    </section>
  );
}
