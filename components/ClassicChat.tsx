"use client";

import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { nanoid } from "nanoid";
import { CircleStop, Columns2, FolderOpen, ListChecks, MessageSquare, Plus, Search as SearchIcon, Sparkles, User, Workflow } from "lucide-react";
import { ActivityVisibilityContext } from "@/components/ActivityContext";
import { AppMenuBar, type MenuDef } from "@/components/AppMenuBar";
import { BeginnerMode } from "@/components/BeginnerMode";
import { CharacterEditModal } from "@/components/CharacterEditModal";
import { CharacterPickerModal } from "@/components/CharacterPickerModal";
import { ChatPane } from "@/components/ChatPane";
import { ClassicSidebar } from "@/components/ClassicSidebar";
import { type ConferencePreset, presetName } from "@/components/ConferencePresets";
import { ConversationSearchModal } from "@/components/ConversationSearchModal";
import { FeedbackCard } from "@/components/FeedbackCard";
import { PaneResizer } from "@/components/PaneResizer";
import { PermissionPromptModal } from "@/components/PermissionPromptModal";
import { RestoreCheckpointModal } from "@/components/RestoreCheckpointModal";
import { RightPane } from "@/components/RightPane";
import type { MainView } from "@/components/Sidebar";
import { TaskQueuePanel } from "@/components/TaskQueuePanel";
import { WelcomeLanding } from "@/components/WelcomeLanding";
import { reportWorkDone } from "@/lib/attention";
import {
  AUDIT_LAYER_LABELS,
  auditRequestLine,
  auditorSystemPrompt,
  buildAuditBrief,
  buildForwardPrompt,
  implementerOf,
  isAuditSid,
  isAuditSlotId,
  nextAuditLayer,
  parseAuditCommand,
  pickAuditor,
  type AuditCommand,
  type AuditLayer,
} from "@/lib/audit";
import { changeTargets, snapshotCwds, withTurnBase } from "@/lib/changes";
import {
  cloneFromTemplate,
  getAllCharacters,
  getCharacter,
  loadUserCharacters,
  saveUserCharacters,
  TEMPLATE_CHARACTERS,
} from "@/lib/characters";
import { excerpt, hasCheckpoint, restoreTargets, turnNumberOf, withCheckpoint, type RestoreTarget } from "@/lib/checkpoint";
import {
  buildConferencePromptNway,
  buildConversationHistoryContext,
  buildModeratorMinutesPrompt,
  buildModeratorPrompt,
  buildPeekOtherPanesContext,
} from "@/lib/classic-prompts";
import { onSignOut } from "@/lib/sign-out";
import { createClassicSessions, SessionStopped } from "@/lib/classic-sessions";
import type { Command } from "@/lib/commands";
import { countUserMessages, markFeedbackShown, shouldShowFeedback } from "@/lib/feedback";
import { useTranslation } from "@/lib/i18n";
import { useOfficeT } from "@/lib/office/i18n";
import { markText } from "@/lib/agent-marks";
import {
  addParticipant,
  effectiveParticipants,
  findSlot,
  isParallel as isThreadParallel,
  makeSlotSid,
  parseSlotSid,
  removeParticipant,
  updateParticipant,
} from "@/lib/participants";
import { buildEffectiveSystemPrompt } from "@/lib/personalities";
import { openPreviewSession } from "@/lib/preview-window";
import { anyProviderSetUp } from "@/lib/provider-probe";
import { agentFailure } from "@/lib/office/agent-failure";
import { RULES_IN_MESSAGE } from "@/lib/office/runner";
import { shouldRecoverStuckResume } from "@/lib/resume-watchdog";
import type { SearchHit } from "@/lib/search";
import { createSideThread, isSideThread, parseSideCommand, prependConclusions, sideConclusion, withPendingConclusion } from "@/lib/side";
import { shouldIsolate, withSlotWorktree } from "@/lib/slot-worktree";
import { appendMessage, createThread, loadLastWorkspace } from "@/lib/storage";
import {
  acpCliStatus,
  antigravityStatus,
  agentPermissionResponse,
  agentSend,
  agentStart,
  agentStop,
  checkpointCreate,
  checkpointRestore,
  claudeStatus,
  codexStatus,
  defaultWorkspacePath,
  forceAgentStop,
  getApiKey,
  graphifyUpdate,
  inlineableImages,
  isTauri,
  listenAgentEvents,
  readTextFile,
  workspaceChanges,
  workspacePatch,
  worktreePrepare,
  type AgentEvent,
} from "@/lib/tauri";
import {
  cloneFromTemplateTeam,
  exportTeamToJson,
  importTeamFromJson,
  loadUserTeams,
  newTeamId,
  saveUserTeams,
  teamToParticipants,
  TEMPLATE_TEAMS,
} from "@/lib/teams";
import { showToast } from "@/lib/toast";
import { collectArtifacts, pickPrimary } from "@/lib/turn-artifacts";
import {
  cliModelFor,
  PERMISSION_MODE_ORDER,
  PROVIDER_LABELS,
  toCliPermissionMode,
  type AppSettings,
  type AuditMeta,
  type Block,
  type Character,
  type Message,
  type MessageAttachment,
  type ModelId,
  type ParticipantSlot,
  type PendingPermission,
  type Provider,
  type TextBlock,
  type Thread,
  type ToolUseBlock,
} from "@/lib/types";

interface PendingSend {
  text: string;
  attachments?: MessageAttachment[];
  /**
   * 積んだ時点でのサイドの結論（2026-09-04 監査）。
   * 空配列なら「この送信に結論は付けない」。後から戻ってきた結論を古い指示に混ぜないため、
   * 真偽値ではなく**そのときの中身**を控える（キューに2件以上あると真偽値では足りなかった）。
   */
  sideConclusions?: string[];
}

interface ActiveDraft {
  threadId: string;
  /** どのスロットか。同じproviderが複数並ぶN-wayケースに対応するため必須。 */
  slotId: string;
  provider: Provider;
  /** moderator 役の場合 true。判定結果は通常列でなくラウンド下部に表示される。 */
  isModerator: boolean;
  /** 相互監査（v0.4.0）: 監査役の draft。確定時に Message.audit に写す。 */
  audit?: AuditMeta;
  blocks: Block[];
  toolMap: Map<string, number>;
  startedAt: number;
  /** 最初のテキストブロックが到着した時刻。null なら未到達（ツール実行中の場合あり） */
  firstTextAt: number | null;
  /**
   * 直近の Tauri agent:event 到着時刻。inactivity watchdog 用。
   * OpenCode / Goose 等 ACP プロバイダで agent 側が StopReason を返さず
   * 「応答中…」スピナーが永久に止まらないバグへの保険として、
   * lastEventAt から一定時間 (INACTIVITY_STUCK_MS) 経過したら finalize を促すバナーを出す。
   */
  lastEventAt: number;
  /**
   * この送信のあと、CLI から最初に何かが届いた時刻。null なら、まだ 1 行も届いていない。
   * 「再開で黙り込んだ」かどうかの判定材料（lib/resume-watchdog.ts）。本文やツール実行が
   * 出る前でも、`ready` / `cli_session_id`（= CLI の system 行）が届けば埋まる。
   */
  firstEventAt: number | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

const FRESH_DRAFT = (
  threadId: string,
  slot: ParticipantSlot,
): ActiveDraft => ({
  threadId,
  slotId: slot.id,
  provider: slot.provider,
  isModerator: slot.role === "moderator",
  blocks: [],
  toolMap: new Map(),
  startedAt: Date.now(),
  firstTextAt: null,
  lastEventAt: Date.now(),
  firstEventAt: null,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
});

/**
 * 相互監査（v0.4.0）: 監査役の一時スロット。参加者（thread.participants）には入れない
 * （入れると並列モードに化け、送信・議論・表示の全部が巻き込まれる）。sid → slot。
 */
const AUDIT_SLOTS = new Map<string, ParticipantSlot>();
// 🚨 2026-09-04 監査（横断の回・D×D）: 層は「最後の監査**結果**」から決めていたので、
//    1本目の結果が返る前に2本目を始めると両方とも同じ層で走った（輪番のつもりで重複監査）。
//    起動した時点で層を予約しておく。
const AUDIT_LAYER_RESERVED = new Map<string, AuditLayer>();

/** sid から thread と slot を引く（旧2way構造の "claude"/"codex" も同じ ID で引ける）。 */
function lookupSlot(
  sid: string,
  threadById: Map<string, Thread>,
): { thread: Thread | null; slot: ParticipantSlot | null } {
  const { threadId, slotId } = parseSlotSid(sid);
  const thread = threadById.get(threadId) ?? null;
  if (!thread) return { thread: null, slot: null };
  const slot = findSlot(thread, slotId) ?? (isAuditSlotId(slotId) ? AUDIT_SLOTS.get(sid) ?? null : null);
  return { thread, slot };
}

type InlineImage = { path: string; mime: string | null };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 前のチャットが意味を知っている出来事。知らない種類では、返事の下書きも作らない。 */
const KNOWN_EVENTS = new Set(["ready", "cli_session_id", "assistant_text", "tool_use", "tool_result", "permission_request", "result", "usage_delta", "notice", "error"]);
/** 下書きが無いときに、新しい返事の始まりとみなしてよい出来事 */
const OPENING_EVENTS = new Set(["assistant_text", "tool_use", "error"]);
const FILE_EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const MAX_SPLIT_PANES = 5;

/** 会議のラウンドの初め：まだ誰も話していない */
function noResponses(slots: ParticipantSlot[]): Record<string, string | null> {
  return Object.fromEntries(slots.map((s) => [s.id, null]));
}

/** 親から頼む操作。nonce が変わるたびに1回だけ行う。 */
export type ClassicRequest = { nonce: number } & (
  | { kind: "open"; threadId: string }
  /** 「無料で試す」の準備が済んだ：OpenCode の会話を始める */
  | { kind: "free" }
);

export type ReleaseConversation = (id: string, how?: { force?: boolean; signal?: AbortSignal }) => Promise<() => void>;

interface Props {
  /** 前のチャットを表示している。隠れている間も、返事の受け取りは続ける */
  active: boolean;
  /** ほかの画面（設定など）が重なっている */
  blocked: boolean;
  threads: Thread[];
  setThreads: Dispatch<SetStateAction<Thread[]>>;
  settings: AppSettings;
  /** 変えた項目だけを渡す */
  onSettings: (patch: Pick<AppSettings, "beginnerMode" | "showActivity">) => void;
  appVersion: string;
  request: ClassicRequest | null;
  onShow: () => void;
  onOpenSettings: (view?: "setup" | "local") => void;
  onStartFreeMode: () => void;
  onDelete: (id: string) => void;
  /** フォルダを選び、信頼の確認まで済ませる。選ばなければ null */
  pickFolder: (defaultPath: string | null) => Promise<string | null>;
  /** 利用者が会話やフォルダを選んだときだけ呼ぶ（起動や返事の受け取りでは呼ばない） */
  onRememberWorkspace: (path: string) => void;
  onActiveWorkspace: (path: string | null) => void;
  onOverlay: (open: boolean) => void;
  characterRevision: number;
  menus: MenuDef[];
  menuSlot: HTMLElement | null;
  commands: RefObject<(() => Command[]) | null>;
  /**
   * 会話を消す前に、その会話の AI・順番待ち・許可の頼みを止める。戻り値は、止めた後で消せなかったときに呼ぶ。
   * 止まるのを待つ間に取りやめるときは signal を中断する（終わりを待たずに元へ戻る）。
   */
  release: RefObject<ReleaseConversation | null>;
  navigation: {
    mainView: MainView;
    runnerUnseen: number;
    explorerOpen: boolean;
    collapsed: boolean;
    onOpenOffice: () => void;
    onOpenTerminal: () => void;
    onOpenRunner: () => void;
    onOpenAddons: () => void;
    onToggleExplorer: () => void;
    onExpand: () => void;
  };
}

/**
 * 「前のチャット」（v0.9.3 までのチャット）。会話・並列ペイン・会議・監査・脇の相談・巻き戻しを持つ。
 *
 * 会話の一覧と保存は親（lib/use-classic-threads.ts）が持ち、ここでは変えるだけ。
 * 親はこの部品を一度開いたら取り外さない。隠れている間も、返事と許可の頼みを受け取り続ける。
 */
export function ClassicChat({
  active, blocked, threads, setThreads, settings, onSettings, appVersion, request, onShow, onOpenSettings, onStartFreeMode, onDelete,
  pickFolder, onRememberWorkspace, onActiveWorkspace, onOverlay, characterRevision, menus, menuSlot, commands, release, navigation,
}: Props) {
  // `t: Thread` という引数が多いため、翻訳関数は別名 `tr` で受ける。
  const { t: tr, locale } = useTranslation();
  // 停止の確認の文は「チャット」の画面と同じ物を使う
  const { t: trOffice } = useOfficeT();
  const [activeId, setActiveId] = useState<string | null>(null);
  /** 並列ペインに表示するスレッド ID（空なら単一ペイン・最大 5＝主ペインと合わせて 6）。 */
  const [splitIds, setSplitIds] = useState<string[]>([]);
  /** 右の欄（キャラ・モデル・参加者・記憶）の操作をどのペインに適用するか。null なら主ペイン。 */
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null);
  /** 「他ペインの会話も参照する」が ON のスレッド ID。送信ごとに最新の会話を差し込む。 */
  const [peekPaneIds, setPeekPaneIds] = useState<Set<string>>(new Set());
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSplitMode, setPickerSplitMode] = useState(false);
  const [pickerConferenceMode, setPickerConferenceMode] = useState(false);
  const [splitWidthPct, setSplitWidthPct] = useState<number>(50);
  const [taskQueueOpen, setTaskQueueOpen] = useState(false);
  const [graphifyStatus, setGraphifyStatus] = useState<{ state: "updating" | "done" | "error"; message?: string } | null>(null);
  const [editingCharacter, setEditingCharacter] = useState<Character | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [ownRevision, setOwnRevision] = useState(0);
  // 承認要求は「待ち行列」で持つ。1つだけだと、同時に許可を求められたとき後のものが上書きし、
  // 先に聞いてきた AI が返事をもらえないまま固まる。
  const [permissionQueue, setPermissionQueue] = useState<PendingPermission[]>([]);
  const pendingPermission = permissionQueue[0] ?? null;
  /** sid → 書きかけの返事。ここにある番号が「応答中」。 */
  const [drafts, setDrafts] = useState<Record<string, ActiveDraft>>({});
  const draftsRef = useRef<Record<string, ActiveDraft>>({});
  // 応答中に送られたメッセージ。会話ごとに溜め、空いたら先頭から送る。
  const enqueuedSendsRef = useRef<Record<string, PendingSend[]>>({});
  const [enqueuedCounts, setEnqueuedCounts] = useState<Record<string, number>>({});
  /** 利用者が止めた会話。送信待ちは、続けるか消すかを選ぶまで流さない */
  const heldQueuesRef = useRef(new Set<string>());
  const [queueTick, setQueueTick] = useState(0);
  /** AI ごとの作業場所を分けられなかった会話（知らせは1回だけ） */
  const isolationWarnedRef = useRef<Set<string>>(new Set());
  const [restorePrompt, setRestorePrompt] = useState<{ threadId: string; turn: number; excerpt: string; targets: RestoreTarget[] } | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  /** 会話の中の検索／検索結果からの移動。主ペインの ChatPane が nonce で拾う */
  const [findRequest, setFindRequest] = useState<{ nonce: number; query?: string; messageId?: string } | null>(null);
  /** 終了を確かめられていない AI */
  const [unstopped, setUnstopped] = useState<string[]>([]);
  const [forceAsk, setForceAsk] = useState(false);
  const forceOpen = forceAsk && unstopped.length > 0;
  const paneAreaRef = useRef<HTMLDivElement>(null);
  const regionRef = useRef<HTMLElement>(null);
  const threadsRef = useRef<Thread[]>([]);
  threadsRef.current = threads;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  /** 削除のために止めている会話 → その削除の印。取りやめた後に始めた別の削除と取り違えない */
  const deletingThreadIdsRef = useRef(new Map<string, object>());
  /** 止めるたびに増える。途中で変わったら、会議の続きや送信の残りを進めない */
  const epochsRef = useRef(new Map<string, number>());
  const epochOf = (threadId: string) => epochsRef.current.get(threadId) ?? 0;
  /** 利用者が止めたときだけ増える。設定の変更で止めたときと見分ける */
  const userStopsRef = useRef(new Map<string, number>());
  const userStopsOf = (threadId: string) => userStopsRef.current.get(threadId) ?? 0;
  /** 発言を足してから AI へ渡すまで（復元点を作る・AI の起動を待つ）の会話。次の送信は順番待ちにする */
  const preparingRef = useRef(new Set<string>());
  /** 黙り込んだ AI に送り直すための、最後に送った内容 */
  const lastSentRef = useRef(new Map<string, { prompt: string; images: InlineImage[] }>());
  /** 起動では指示（人格・覚えてほしいこと・直近の会話）を受け取らない AI に、最初の発言と一緒に渡す分 */
  const rulesOwedRef = useRef(new Map<string, string>());
  const [sessions] = useState(() => createClassicSessions(agentStop, forceAgentStop, setUnstopped));
  /** 会議の進み具合（threadId → 各参加者の最新の応答。null はまだ）。 */
  const conferenceRef = useRef<Map<string, { round: number; responses: Record<string, string | null> }>>(new Map());
  /** 順番に話す会議で、1人ぶんの返事の終わりを待つ。返事の本文で解決する。 */
  const slotCompletionResolversRef = useRef<Map<string, (text: string) => void>>(new Map());
  const awaitSlotCompletion = (sid: string) =>
    new Promise<string>((resolve) => { slotCompletionResolversRef.current.set(sid, resolve); });
  // 同じフォルダのナレッジ更新を重ねない。終わりが届かなくても、知らせは必ず消す。
  const graphifyInFlightRef = useRef<Set<string>>(new Set());
  const graphifySafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeThread = threads.find((t) => t.id === activeId) ?? null;
  const focusedThread = (focusedThreadId ? threads.find((t) => t.id === focusedThreadId) : null) ?? activeThread;

  const updateThread = (id: string, mut: (t: Thread) => Thread) => {
    const apply = (list: Thread[]) => list.map((t) => (t.id === id ? mut(t) : t));
    // 描画を待たずに読む所（AI の起動の直前など）にも、すぐ新しい値を見せる
    threadsRef.current = apply(threadsRef.current);
    setThreads(apply);
  };
  /**
   * いまの設定（許可のモード・作業フォルダ・担当など）を重ねた会話。
   * やり取りと CLI の続きの番号は送り始めた時のまま使う（いま送る発言を「過去の会話」として二重に渡さない）。
   */
  const withLatestSettings = (base: Thread): Thread => {
    const found = threadsRef.current.find((t) => t.id === base.id);
    return found
      ? { ...found, messages: base.messages, claudeSessionId: base.claudeSessionId, codexSessionId: base.codexSessionId }
      : base;
  };

  // ref を正本にして、画面の更新を待たずに次の出来事を重ねる（続けて届いた本文を落とさない）。
  const writeDrafts = (next: Record<string, ActiveDraft>) => {
    draftsRef.current = next;
    setDrafts(next);
  };
  const updateDraft = (sid: string, mut: (d: ActiveDraft) => ActiveDraft) => {
    const existing = draftsRef.current[sid];
    if (existing) writeDrafts({ ...draftsRef.current, [sid]: mut(existing) });
  };
  const clearDraft = (sid: string) => {
    const next = { ...draftsRef.current };
    delete next[sid];
    writeDrafts(next);
    slotCompletionResolversRef.current.delete(sid);
  };
  const streamingIn = (thread: Thread | null | undefined): boolean =>
    !!thread && (preparingRef.current.has(thread.id) || Object.keys(drafts).some((sid) => parseSlotSid(sid).threadId === thread.id));
  /** 会話の参加者が応答中か（監査役だけが読んでいる間は、送信を待たせない）。 */
  const isThreadBusy = (thread: Thread): boolean => preparingRef.current.has(thread.id) ||
    Object.keys(draftsRef.current).some((sid) => !isAuditSid(sid) && parseSlotSid(sid).threadId === thread.id);

  /** 1つの AI を止める。次の起動は sessions が終わりを待つ。答えられなくなった許可の頼みも外す。 */
  const closeSession = (sid: string, force = false) => {
    setPermissionQueue((queue) => queue.some((item) => item.sessionId === sid) ? queue.filter((item) => item.sessionId !== sid) : queue);
    const done = force ? sessions.force(sid) : sessions.stop(sid);
    done.catch((error) => console.warn("AI の終了を確認できませんでした", error));
    return done;
  };
  const sidsOf = (threadId: string) => [...new Set([...sessions.open(), ...Object.keys(draftsRef.current)])]
    .filter((sid) => parseSlotSid(sid).threadId === threadId);
  /**
   * 会話の AI を全部止める（監査役も）。画面はすぐ止まった表示にし、終わりは戻り値で待てる。
   * user＝利用者が止めた：送信待ちも止めて、続けるか消すかを選んでもらう。
   * settings＝設定の変更：まだ渡していない指示と送信待ちは、新しい設定で続ける。
   */
  const abortThread = (threadId: string, why: "user" | "settings", force = false): Promise<void>[] => {
    epochsRef.current.set(threadId, epochOf(threadId) + 1);
    if (why === "user") {
      userStopsRef.current.set(threadId, userStopsOf(threadId) + 1);
      if (enqueuedSendsRef.current[threadId]?.length) heldQueuesRef.current.add(threadId);
    }
    const done = sidsOf(threadId).map((sid) => {
      // まだ誰にも渡していなければ、返事は始まっていない。空の返事を残さない
      if (preparingRef.current.has(threadId) && !isAuditSid(sid)) clearDraft(sid);
      else finalizeDraft(sid, { stopped: true });
      return closeSession(sid, force);
    });
    conferenceRef.current.delete(threadId);
    return done;
  };
  /** 動いている会話を全部止める。次の指示を待っているだけの AI は残す。 */
  const abortAll = () => {
    for (const id of new Set([...preparingRef.current, ...Object.keys(draftsRef.current).map((sid) => parseSlotSid(sid).threadId)])) abortThread(id, "user");
  };
  /**
   * 設定を変えた後に止める。次の送信から新しい設定で起動し直す。
   * 🚨 必ず設定を保存してから呼ぶ。止めた時点で送信待ちが流れ出すので、逆の順だと前の設定のまま動く。
   *    終わりは待たない（次の起動が待ち、止まっていなければもう一度止めてから始める）。
   */
  const restartSessions = (threadId: string) => { abortThread(threadId, "settings"); };
  /** 1人だけ止める。sid は変える前の会話から求める（参加者の数で番号の付け方が変わる）。 */
  const restartSlot = (sid: string) => {
    const { threadId } = parseSlotSid(sid);
    // まだ誰にも渡していないときは、全員分を新しい設定で送り直す
    if (preparingRef.current.has(threadId)) return restartSessions(threadId);
    finalizeDraft(sid, { stopped: true });
    closeSession(sid);
  };
  /** 止まらない AI を、知らせの帯からもう一度止める。待っていた送信もやめる（止めた後に動き出さない・「応答中」を残さない）。 */
  const stopAgain = (force: boolean) => {
    for (const sid of unstopped) {
      const { threadId } = parseSlotSid(sid);
      if (draftsRef.current[sid] && enqueuedSendsRef.current[threadId]?.length) heldQueuesRef.current.add(threadId);
      finalizeDraft(sid, { stopped: true });
      closeSession(sid, force);
    }
  };
  const clearQueue = (threadId: string) => {
    delete enqueuedSendsRef.current[threadId];
    heldQueuesRef.current.delete(threadId);
    setEnqueuedCounts((prev) => prev[threadId] ? { ...prev, [threadId]: 0 } : prev);
  };
  const resumeQueue = (threadId: string) => {
    heldQueuesRef.current.delete(threadId);
    setQueueTick((n) => n + 1);
  };

  release.current = async (id, { force = false, signal } = {}) => {
    const token = {};
    deletingThreadIdsRef.current.set(id, token);
    const undo = () => { if (deletingThreadIdsRef.current.get(id) === token) deletingThreadIdsRef.current.delete(id); };
    // 取りやめたら、停止の終わりを待たずに会話を使えるようにする
    signal?.addEventListener("abort", undo, { once: true });
    setPermissionQueue((current) => current.filter((item) => parseSlotSid(item.sessionId).threadId !== id));
    // 送信待ちは消さずに置いておく（取りやめたときに戻せる）。会話が消えたら一緒に片付ける
    try { await Promise.all(abortThread(id, "user", force)); }
    catch (error) { undo(); throw error; }
    return undo;
  };

  // ----- 開いている会話 -----

  useEffect(() => {
    if (activeId && threads.some((t) => t.id === activeId)) return;
    setActiveId((threads.find((t) => !t.archived) ?? threads[0])?.id ?? null);
  }, [threads, activeId]);

  // 消した会話を指している ID を片付ける
  useEffect(() => {
    const alive = new Set(threads.map((t) => t.id));
    setSplitIds((prev) => prev.every((id) => alive.has(id)) ? prev : prev.filter((id) => alive.has(id)));
    setPeekPaneIds((prev) => [...prev].every((id) => alive.has(id)) ? prev : new Set([...prev].filter((id) => alive.has(id))));
    setFocusedThreadId((prev) => prev && !alive.has(prev) ? null : prev);
    for (const id of Object.keys(enqueuedSendsRef.current)) if (!alive.has(id)) clearQueue(id);
  }, [threads]);

  const activeWorkspace = activeThread?.workspace ?? null;
  useEffect(() => { onActiveWorkspace(activeWorkspace); }, [activeWorkspace, onActiveWorkspace]);

  const togglePeekForThread = (threadId: string) => {
    setPeekPaneIds((prev) => {
      const next = new Set(prev);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  };

  const selectThread = (id: string, mods?: { intoSplit?: boolean }) => {
    const target = threadsRef.current.find((t) => t.id === id);
    if (!target) return;
    if (mods?.intoSplit) {
      // 主ペインと同じ会話・すでに開いている会話は足さない
      if (id !== activeId) setSplitIds((prev) => prev.includes(id) || prev.length >= MAX_SPLIT_PANES ? prev : [...prev, id]);
      return;
    }
    // 利用者が選んだ会話のフォルダを、次に開くターミナルや新しい会話にも使う
    if (target.workspace) onRememberWorkspace(target.workspace);
    if (id === activeId) return;
    // すでに並列ペインにある会話を主ペインへ出すときは、いまの主ペインと入れ替える（ペインの数を減らさない）
    if (splitIds.includes(id) && activeId) setSplitIds((prev) => prev.map((x) => (x === id ? activeId : x)));
    setActiveId(id);
    setFocusedThreadId(null);
  };

  // 使った量が一定を超えたら、たまに感想を聞く。出している間は判定し直さない（急に消さない）。
  const userMsgCount = useMemo(() => countUserMessages(threads), [threads]);
  useEffect(() => {
    if (!active || feedbackVisible || !shouldShowFeedback(userMsgCount)) return;
    setFeedbackVisible(true);
    markFeedbackShown();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userMsgCount, active]);

  // ----- AI から届く出来事 -----

  function handleAgentEvent(event: AgentEvent) {
    const sid = "session_id" in event ? event.session_id : undefined;
    // `office.` で始まる番号は「チャット」の画面のもの。ここで起動した AI 以外と、止めた後に遅れて届いたものは扱わない。
    if (!sid || sid.startsWith("office.") || !sessions.accepts(sid)) return;
    if (!KNOWN_EVENTS.has(event.kind)) return;
    if (deletingThreadIdsRef.current.has(parseSlotSid(sid).threadId)) return;
    // 生きている合図。ここで記録しないと、考え中や起動待ちの健康な AI を自動回復が止めてしまう。
    const at = Date.now();
    updateDraft(sid, (d) => ({ ...d, lastEventAt: at, firstEventAt: d.firstEventAt ?? at }));
    if (event.kind === "ready") return;

    const { thread, slot } = lookupSlot(sid, new Map(threadsRef.current.map((t) => [t.id, t])));

    // CLI のセッション ID を会話に保存する（次の起動で続きから始めるため）。
    if (event.kind === "cli_session_id") {
      // 監査役の一時セッションは混ぜない（実装した AI の続きが監査役に化ける）
      if (isAuditSid(sid) || !thread || !slot) return;
      // 番号の置き場は Codex と Claude の分だけ。ほかの AI の番号を入れると、Claude を別の会話の番号で起動してしまう。
      if (slot.provider !== "codex" && slot.provider !== "claude") return;
      const key = slot.provider === "codex" ? "codexSessionId" : "claudeSessionId";
      const id = event.cli_session_id;
      if (thread[key] !== id) updateThread(thread.id, (t) => ({ ...t, [key]: id }));
      return;
    }

    if (event.kind === "permission_request") {
      const item = { sessionId: sid, requestId: event.request_id, toolName: event.tool_name, input: event.input };
      // 同じ頼みが二度届いても二重に積まない。番号は AI ごとに付くので、別の会話の頼みと重なることがある
      setPermissionQueue((queue) => queue.some((q) => q.sessionId === sid && q.requestId === item.requestId) ? queue : [...queue, item]);
      return;
    }

    if (!thread || !slot) return;
    if (event.kind === "notice") {
      // 仕事は続いている。書きかけの返事には混ぜず、別の1行で残す
      const content = markText(event.code, locale);
      if (content) updateThread(thread.id, (t) => appendMessage(t, {
        id: nanoid(8), role: "assistant", content, createdAt: at, provider: slot.provider, participantSlotId: slot.id,
      }));
      return;
    }
    if (!draftsRef.current[sid]) {
      // 返事が終わった後の使用量や完了の知らせで、空の「応答中」を作り直さない
      if (!OPENING_EVENTS.has(event.kind)) return;
      writeDrafts({ ...draftsRef.current, [sid]: { ...FRESH_DRAFT(thread.id, slot), firstEventAt: at } });
    }

    /** 失敗の理由を返事の終わりに書いて終える */
    const fail = (message: string) => {
      const lower = message.toLowerCase();
      const isUsageLimit = !message.startsWith("claude_error:") && ["usage limit", "you've hit your usage", "rate limit", "quota exceeded", "pi_limit_failed"].some((word) => lower.includes(word));
      // 言葉にできた失敗は、次にすることまで書いてある。関係のない案内を足さない
      const known = agentFailure(message, locale);
      const text = tr(isUsageLimit ? "page.error.usageLimit" : known ? "page.error.known" : "page.error.generic", { message: known ?? message });
      updateDraft(sid, (d) => ({ ...d, blocks: [...d.blocks, { kind: "text", text }] }));
      finalizeDraft(sid, { failed: true });
    };

    /** 累積の値が届くので、大きいほうを採る（途中で戻さない・途中の集計と終わりの集計を二重に足さない） */
    const countUsage = (input: number, output: number, read: number, write: number) => updateDraft(sid, (d) => ({
      ...d,
      inputTokens: Math.max(d.inputTokens, input),
      outputTokens: Math.max(d.outputTokens, output),
      cacheReadTokens: Math.max(d.cacheReadTokens, read),
      cacheCreationTokens: Math.max(d.cacheCreationTokens, write),
    }));

    switch (event.kind) {
      case "assistant_text":
        updateDraft(sid, (d) => {
          const last = d.blocks[d.blocks.length - 1];
          const blocks: Block[] = last?.kind === "text"
            ? [...d.blocks.slice(0, -1), { kind: "text", text: last.text + event.text }]
            : [...d.blocks, { kind: "text", text: event.text }];
          return { ...d, firstTextAt: d.firstTextAt ?? at, blocks };
        });
        return;
      case "usage_delta":
        countUsage(event.input_tokens ?? 0, event.output_tokens ?? 0, event.cache_read_tokens ?? 0, event.cache_creation_tokens ?? 0);
        return;
      case "tool_use":
        updateDraft(sid, (d) => {
          const block: ToolUseBlock = {
            kind: "tool_use", toolUseId: event.tool_use_id, toolName: event.tool_name, input: event.tool_input, status: "approved",
          };
          // 入力を後から届ける AI は、同じ番号をもう一度送ってくる。行を増やさず、名前と入力だけ差し替える
          const index = d.toolMap.get(event.tool_use_id);
          if (index !== undefined) return { ...d, blocks: d.blocks.map((b, i) => i === index ? { ...b, toolName: block.toolName, input: block.input } : b) };
          return { ...d, blocks: [...d.blocks, block], toolMap: new Map(d.toolMap).set(event.tool_use_id, d.blocks.length) };
        });
        return;
      case "tool_result":
        updateDraft(sid, (d) => {
          const index = d.toolMap.get(event.tool_use_id);
          const target = index === undefined ? undefined : d.blocks[index];
          if (index === undefined || target?.kind !== "tool_use") return d;
          const blocks = [...d.blocks];
          blocks[index] = {
            ...target,
            status: event.is_error ? "errored" : "completed",
            isError: event.is_error,
            result: typeof event.content === "string" ? event.content : JSON.stringify(event.content),
          };
          return { ...d, blocks };
        });
        return;
      case "result": {
        // 使用量を終わりにだけ届ける AI がある。再利用分の名前は AI によって違う
        const usage = (event.usage ?? {}) as Record<string, unknown>;
        const count = (...names: string[]) => Math.max(0, ...names.map((name) => Number(usage[name]) || 0));
        countUsage(count("input_tokens"), count("output_tokens"),
          count("cache_read_input_tokens", "cached_input_tokens"), count("cache_creation_input_tokens", "cache_write_tokens"));
        // 理由の印が付いた失敗だけを書く。印の無い失敗は、理由を error で別に届ける AI があり、書くと二重になる
        const stopped = agentFailure(event.subtype, locale);
        const done = draftsRef.current[sid];
        if (stopped) {
          fail(event.subtype);
          if (done) onTurnDone(done, stopped);
          return;
        }
        finalizeDraft(sid);
        if (done) onTurnDone(done);
        return;
      }
      case "error":
        fail(event.message);
    }
  }

  /** ログアウトした AI の、返事の途中ではない接続を止める。会話は残り、次の送信で起動し直す（続きの番号が無い AI には直近のやり取りだけを渡す）。 */
  const closeSignedOut = async (providers: readonly string[]) => {
    const byId = new Map(threadsRef.current.map((t) => [t.id, t]));
    const done = await Promise.all(sessions.open().map((sid) => {
      if (!providers.includes(lookupSlot(sid, byId).slot?.provider ?? "")) return true;
      if (draftsRef.current[sid] || preparingRef.current.has(parseSlotSid(sid).threadId)) return false;
      return closeSession(sid).then(() => true, () => false);
    }));
    return done.every(Boolean);
  };
  const closeSignedOutRef = useRef(closeSignedOut);
  closeSignedOutRef.current = closeSignedOut;
  useEffect(() => onSignOut((providers) => closeSignedOutRef.current(providers)), []);

  // 購読は1回だけ。中身はいつも最新の設定と言語で動かす。
  const handlerRef = useRef(handleAgentEvent);
  handlerRef.current = handleAgentEvent;
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    listenAgentEvents((event) => { if (alive) handlerRef.current(event); }).then((stop) => {
      if (alive) unlisten = stop;
      else stop();
    }).catch((error) => {
      console.error("AI の返事を受け取れません", error);
      showToast(messageOf(error), "error");
    });
    return () => { alive = false; unlisten?.(); };
  }, []);

  /**
   * AI の作業が1つ終わったとき（result が届いたとき）。
   * ①作った Web ページ・文章・画像をプレビュー窓に出す ②OS の通知とタスクバーの印。
   * 監査役・議論の審判は対象外（利用者の作業ではない）。中身ゼロの応答も知らせない。
   * stopped＝失敗で止まったときの理由。終わったとは言わず、理由を出す。
   */
  const onTurnDone = (d: ActiveDraft, stopped?: string) => {
    if (d.audit || d.isModerator || (d.blocks.length === 0 && !stopped)) return;
    const s = settingsRef.current;
    const thread = threadsRef.current.find((t) => t.id === d.threadId);
    const title = thread?.title ?? "UNICREW";
    const arts = collectArtifacts(d.blocks, thread?.workspace ?? null);
    const primary = pickPrimary(arts);
    if ((s.autoPreview ?? true) && primary) {
      void openPreviewSession(
        {
          title,
          workspace: thread?.workspace ?? null,
          items: arts,
          selected: primary.target,
          at: Date.now(),
        },
        { focus: false },
      ).catch(() => {});
    }
    const lastText = [...d.blocks]
      .reverse()
      .find((b): b is TextBlock => b.kind === "text" && b.text.trim() !== "");
    const body = stopped ? stopped.replace(/\s+/g, " ").slice(0, 80) :
      arts.length > 0
        ? tr("attention.chatDoneBodyFiles", {
            n: arts.length,
            names: arts
              .slice(-3)
              .map((a) => a.name)
              .join("、"),
          })
        : (lastText?.text.trim().replace(/\s+/g, " ").slice(0, 80) ??
          tr("attention.chatDoneBodyPlain"));
    void reportWorkDone({
      title: tr(stopped ? "attention.chatStoppedTitle" : "attention.chatDoneTitle", { title }),
      body,
      notify: s.notifyOnDone ?? true,
    });
  };

  /**
   * 書きかけの返事を会話に残して終える。
   * stopped＝利用者が止めた（会議の次の発言へ進まない）。failed＝失敗として残す（画面の言語に頼らない印）。
   */
  function finalizeDraft(sid: string, how: { stopped?: boolean; failed?: boolean } = {}) {
    const d = draftsRef.current[sid];
    if (!d) return;
    if (d.audit) {
      // 監査役は使い切り。止めるときは、止める側が終わりを待つ
      AUDIT_SLOTS.delete(sid);
      if (!how.stopped) closeSession(sid);
    }
    // 結果が届かない道具（Web 検索など）を「実行中」のまま残さない
    const blocks = d.blocks.map((b) => b.kind === "tool_use" && (b.status === "pending" || b.status === "approved")
      ? { ...b, status: "completed" as const } : b);
    const finalText = blocks.filter((b): b is TextBlock => b.kind === "text").map((b) => b.text).join("\n").trim();
    const thread = threadsRef.current.find((t) => t.id === d.threadId);
    const finishedAt = Date.now();
    const answer: Message = {
      id: nanoid(8),
      role: "assistant",
      content: finalText,
      blocks,
      createdAt: finishedAt,
      provider: d.provider,
      participantSlotId: d.slotId,
      participantRole: d.isModerator ? "moderator" : "participant",
      conferenceRound: thread?.conferenceMode ? conferenceRef.current.get(d.threadId)?.round ?? 0 : undefined,
      audit: d.audit,
      ...(how.failed ? { failed: true as const } : {}),
      stats: {
        inputTokens: d.inputTokens,
        outputTokens: d.outputTokens,
        cacheReadTokens: d.cacheReadTokens,
        cacheCreationTokens: d.cacheCreationTokens,
        durationMs: Math.max(0, finishedAt - d.startedAt),
        thinkingMs: d.firstTextAt !== null ? Math.max(0, d.firstTextAt - d.startedAt) : null,
      },
    };
    // 中身の無い返事は単独の会話では残さない（Codex は1回の送信に完了を何度か返す）。
    // 並列・会議・監査では、誰の返事が無かったか分かるように印を残す。
    if (finalText !== "" || blocks.length > 0) updateThread(d.threadId, (t) => appendMessage(t, answer));
    else if (d.audit || (thread && isThreadParallel(thread))) {
      updateThread(d.threadId, (t) => appendMessage(t, { ...answer, content: tr("chat.emptyResponsePlaceholder") }));
    }
    const resolver = slotCompletionResolversRef.current.get(sid);
    clearDraft(sid);
    resolver?.(finalText);

    if (thread?.workspace && blocks.some((b) => b.kind === "tool_use" && FILE_EDIT_TOOLS.has(b.toolName))) refreshGraph(thread.workspace);
    if (!how.stopped && !d.isModerator && !d.audit && thread?.conferenceMode && isThreadParallel(thread)) {
      advanceConference(thread, d.slotId, finalText);
    }
  }

  /** ファイルを編集した後のナレッジの更新。同じフォルダでは重ねない。 */
  function refreshGraph(workspace: string) {
    if (graphifyInFlightRef.current.has(workspace)) return;
    graphifyInFlightRef.current.add(workspace);
    setGraphifyStatus({ state: "updating" });
    const clearSafety = () => {
      if (graphifySafetyTimerRef.current) clearTimeout(graphifySafetyTimerRef.current);
      graphifySafetyTimerRef.current = null;
    };
    clearSafety();
    // Rust 側の時間切れ（120秒）に余裕を足し、終わりが届かなくても知らせを消す
    graphifySafetyTimerRef.current = setTimeout(() => {
      graphifyInFlightRef.current.delete(workspace);
      setGraphifyStatus((current) => (current?.state === "updating" ? null : current));
      graphifySafetyTimerRef.current = null;
    }, 180_000);
    const finish = (state: "done" | "error", hideAfter: number, message?: string) => {
      graphifyInFlightRef.current.delete(workspace);
      clearSafety();
      setGraphifyStatus({ state, message });
      setTimeout(() => setGraphifyStatus((current) => (current?.state === state ? null : current)), hideAfter);
    };
    graphifyUpdate(workspace).then(() => finish("done", 3000), (error) => finish("error", 6000, messageOf(error)));
  }

  // ----- 会議 -----

  /** 1人の発言が済んだ。全員そろったら審判に総括を頼み、合意か上限でなければ次のラウンドへ進む。 */
  function advanceConference(thread: Thread, slotId: string, text: string) {
    const slots = effectiveParticipants(thread);
    const speakers = slots.filter((s) => s.role !== "moderator");
    const moderator = slots.find((s) => s.role === "moderator");
    const state = conferenceRef.current.get(thread.id) ?? { round: 0, responses: noResponses(speakers) };
    state.responses[slotId] = text;
    conferenceRef.current.set(thread.id, state);
    if (!speakers.every((s) => typeof state.responses[s.id] === "string")) return;

    const agreed = speakers.every((s) => (state.responses[s.id] ?? "").trim().startsWith("[合意]"));
    const isFinal = agreed || state.round + 1 >= thread.conferenceMaxRounds;
    if (moderator) {
      const texts = speakers.map((s) => ({ name: getCharacter(s.characterId)?.name ?? s.id, text: state.responses[s.id] ?? "" }));
      void runModeratorTurn(thread, moderator, isFinal ? buildModeratorMinutesPrompt(texts) : buildModeratorPrompt(state.round, texts));
    }
    if (isFinal) {
      conferenceRef.current.delete(thread.id);
      return;
    }
    conferenceRef.current.set(thread.id, { round: state.round + 1, responses: noResponses(speakers) });
    void runConferenceRoundNway(thread, state.responses);
  }

  /**
   * 会議モードで [合意] に至らずラウンド上限まで行ってしまった時に、
   * もう1ラウンドだけ議論を延長する。N-way対応：参加者全員に他のN-1人の発言を渡す。
   */
  const handleContinueConference = async (thread: Thread) => {
    if (!thread.conferenceMode || !isThreadParallel(thread)) return;
    const participantSlots = effectiveParticipants(thread).filter(
      (s) => s.role !== "moderator",
    );
    // 各 slot の最後の発言を集める
    const lastBySlot: Record<string, string> = {};
    for (const slot of participantSlots) {
      const last = [...thread.messages]
        .reverse()
        .find(
          (m) =>
            m.role === "assistant" &&
            (m.participantSlotId === slot.id ||
              (!m.participantSlotId && m.provider === slot.provider)),
        );
      if (!last) return;
      lastBySlot[slot.id] = last.content;
    }

    // 既存ラウンド+1 を内部 state に登録
    const prevRound =
      Math.max(
        ...participantSlots.map((s) => {
          const last = [...thread.messages]
            .reverse()
            .find(
              (m) =>
                m.role === "assistant" && m.participantSlotId === s.id,
            );
          return last?.conferenceRound ?? 0;
        }),
      ) + 1;
    conferenceRef.current.set(thread.id, {
      round: prevRound,
      responses: Object.fromEntries(
        participantSlots.map((s) => [s.id, null as string | null]),
      ),
    });
    if (prevRound + 1 > thread.conferenceMaxRounds) {
      updateThread(thread.id, (t) => ({
        ...t,
        conferenceMaxRounds: prevRound + 1,
        updatedAt: Date.now(),
      }));
    }
    await runConferenceRoundNway(thread, lastBySlot);
  };

  /**
   * 議論の1ラウンド。A→B→C の順に起動し、後の人には直前までに更新された発言を渡す。
   * `responses` は前のラウンドの発言。最初の人はこれを読んで見直す。
   */
  const runConferenceRoundNway = async (thread: Thread, responses: Record<string, string | null>) => {
    const epoch = epochOf(thread.id);
    const slots = effectiveParticipants(thread).filter((s) => s.role !== "moderator");
    const latest: Record<string, string | null> = { ...responses };
    for (const slot of slots) {
      if (epochOf(thread.id) !== epoch) return;
      const others = slots.filter((s) => s.id !== slot.id)
        .map((s) => ({ name: getCharacter(s.characterId)?.name ?? s.id, text: latest[s.id] ?? "" }));
      const text = await speak(thread, slot, buildConferencePromptNway(others), [], epoch);
      if (text !== null) latest[slot.id] = text;
    }
  };

  /** 中立審判に総括・議事録を頼む。参加者のラウンドとは別に進む。 */
  const runModeratorTurn = async (thread: Thread, moderator: ParticipantSlot, prompt: string) => {
    const sid = makeSlotSid(thread.id, moderator.id, isThreadParallel(thread));
    writeDrafts({ ...draftsRef.current, [sid]: FRESH_DRAFT(thread.id, moderator) });
    await sendToSlot(thread, moderator, sid, prompt, [], epochOf(thread.id));
  };

  /** 1人に話してもらい、返事の本文を待つ。送れなかった・止められたら null。 */
  const speak = async (thread: Thread, slot: ParticipantSlot, prompt: string, images: InlineImage[], epoch: number) => {
    const sid = makeSlotSid(thread.id, slot.id, isThreadParallel(thread));
    writeDrafts({ ...draftsRef.current, [sid]: FRESH_DRAFT(thread.id, slot) });
    // 送信より先に待ち始める（速い返事の終わりを取りこぼさない）
    const completion = awaitSlotCompletion(sid);
    if (!(await sendToSlot(thread, slot, sid, prompt, images, epoch))) return null;
    const text = await completion;
    return epochOf(thread.id) === epoch ? text : null;
  };

  // ----- AI の起動と送信 -----

  /** 1人ぶんの AI を起動する（動いていれば何もしない）。番号に slot を混ぜるので、同じ AI が複数いても衝突しない。 */
  const ensureSlotSession = (given: Thread, givenSlot: ParticipantSlot) => {
    const sid = makeSlotSid(given.id, givenSlot.id, isThreadParallel(given));
    return sessions.start(sid, async () => {
      // 前の停止の終わりを待つ間に設定が変わることがある。起動の直前の会話と担当を使う。
      const thread = withLatestSettings(given);
      const slot = findSlot(thread, givenSlot.id) ?? givenSlot;
      const current = settingsRef.current;
      const moderator = slot.role === "moderator";
      const character = getCharacter(slot.characterId);
      const base = moderator
        ? `あなたは AI 議論の中立審判です。
- どの参加者の肩も持たず、第三者として論理性・実現可能性・コストの3軸で評価する
- 返答は常に指示されたJSONフォーマット **のみ** で返す（前置き・コードフェンス・説明文は禁止）
- 数字（合意度0-100）は厳密に判定し、安易に高得点を出さない`
        : character?.systemPrompt ?? "";
      const effectivePrompt = buildEffectiveSystemPrompt(
        base,
        moderator ? null : character?.personalityId ?? null,
        moderator ? false : current.beginnerMode ?? true,
        moderator ? undefined : thread.permissionMode,
      );
      const parts: string[] = [];
      // 「覚えてほしいこと」は先頭に置く。中立の審判には渡さない。
      const memo = moderator ? "" : (thread.persistentMemory ?? "").trim();
      if (memo) parts.push(`## ユーザーが覚えてほしいこと\n\n${memo}`);
      parts.push(effectivePrompt);
      // 続きから始められる CLI のセッション。審判は毎回新しく始める。
      const resumeCliSessionId = moderator ? null
        : slot.provider === "codex" ? thread.codexSessionId ?? null
        : slot.provider === "claude" ? thread.claudeSessionId ?? null : null;
      // この AI では初めてで、すでに会話があるなら、直近のやり取りを引き継ぐ（AI を切り替えた後の続きのため）。
      if (resumeCliSessionId === null && !moderator && thread.messages.length > 0) {
        parts.push(buildConversationHistoryContext(thread.messages, 5));
      }
      // 脇の相談には、元の会話の直近のやり取りを渡す。
      const parent = thread.parentId ? threadsRef.current.find((t) => t.id === thread.parentId) : undefined;
      const side = parent ? buildConversationHistoryContext(parent.messages, 10)
        .replace("## このスレッドの直近の会話", "## 本線（親スレッド）の直近の会話") : "";
      if (side) parts.push(side);

      // 並列・議論では AI ごとに作業場所（git worktree）を分ける。
      let cwd = thread.workspace;
      if (thread.workspace && shouldIsolate(thread, slot)) {
        try {
          const info = await worktreePrepare(thread.workspace, thread.id, slot.id);
          cwd = info.path;
          if (slot.worktreePath !== info.path || slot.worktreeBranch !== info.branch) {
            updateThread(thread.id, (t) => withSlotWorktree(t, slot.id, info));
          }
        } catch (error) {
          // 前に分けた場所で書きかけの変更があるかもしれない。黙って元のフォルダで続けず、失敗として見せる。
          if (slot.worktreePath) throw error;
          // git の管理外・コミットなしなど、最初から分けられないときは同じフォルダで動かし、1回だけ知らせる。
          if (!isolationWarnedRef.current.has(thread.id)) {
            isolationWarnedRef.current.add(thread.id);
            showToast(tr("classic.sameFolder", { message: messageOf(error) }), "error");
          }
        }
      }
      const systemPrompt = parts.join("\n\n---\n\n");
      if (RULES_IN_MESSAGE.has(slot.provider)) rulesOwedRef.current.set(sid, systemPrompt);
      else rulesOwedRef.current.delete(sid);
      await agentStart({
        sessionId: sid,
        workspace: cwd,
        systemPrompt,
        // 版数つきの古いモデル名で起動しない／他社 CLI に Claude の名前を渡さない（types.ts 参照）
        model: cliModelFor(slot.provider, thread.model),
        authMode: current.authMode,
        apiKey: current.authMode === "apikey" ? await getApiKey() : null,
        claudeConnection: slot.provider === "claude" ? current.claudeConnection : undefined,
        provider: slot.provider,
        resumeCliSessionId,
        permissionMode: toCliPermissionMode(thread.permissionMode),
      });
    });
  };

  /** 起動して送る。失敗は会話に残し、利用者が止めたときは何も残さない。 */
  const sendToSlot = async (
    thread: Thread, slot: ParticipantSlot, sid: string, prompt: string, images: InlineImage[], epoch: number,
  ): Promise<boolean> => {
    lastSentRef.current.set(sid, { prompt, images });
    const reused = sessions.accepts(sid);
    const preparing = preparingRef.current.has(thread.id);
    const send = async () => {
      await ensureSlotSession(thread, slot);
      if (epochOf(thread.id) !== epoch) return false;
      preparingRef.current.delete(thread.id);
      // 送れなかったときは起動し直すので、次の発言にもう一度付く
      const rules = rulesOwedRef.current.get(sid);
      rulesOwedRef.current.delete(sid);
      await agentSend(sid, rules ? `${rules}\n\n---\n\n[ユーザーからのメッセージ]\n${prompt}` : prompt, images);
      return true;
    };
    try {
      return await send().catch((error) => {
        // 前の返事の後に AI の処理が終わっていると、渡せずに断られる。起動し直して1回だけ送る
        if (!reused || epochOf(thread.id) !== epoch || !draftsRef.current[sid]) throw error;
        if (preparing) preparingRef.current.add(thread.id);
        closeSession(sid);
        return send();
      });
    } catch (error) {
      // 止めた側が下書きを片付けている
      if (error instanceof SessionStopped || epochOf(thread.id) !== epoch || !draftsRef.current[sid]) return false;
      console.error("AI へ送れませんでした", error);
      const message = messageOf(error);
      clearDraft(sid);
      updateThread(thread.id, (t) => appendMessage(t, {
        id: nanoid(8),
        role: "assistant",
        content: tr("page.assistant.startupError", { provider: PROVIDER_LABELS[slot.provider], message: agentFailure(message, locale) ?? message }),
        failed: true,
        createdAt: Date.now(),
        provider: slot.provider,
        participantSlotId: slot.id,
      }));
      // 動かなくなった AI を残さない。次の送信で起動し直す
      closeSession(sid);
      return false;
    }
  };

  /** エラーの文を AI に渡し、原因と直し方を出してもらう。 */
  const handleSosForError = (errorText: string, thread: Thread) => {
    submitOrQueue(tr("classic.sosPrompt", { error: errorText }), thread);
  };

  /** 返事の中のコマンドを、AI 自身に実行してもらう。 */
  const handleExecuteCommand = (command: string, lang: string, thread: Thread) => {
    submitOrQueue(tr("classic.runPrompt", { command, lang }), thread);
  };

  const handleSendForThread = async (
    text: string,
    given: Thread,
    attachments?: MessageAttachment[],
    /** 順番待ちから流すときだけ渡す：積んだ時点の結論（空配列なら付けない） */
    queuedSideConclusions?: string[],
  ) => {
    if (deletingThreadIdsRef.current.has(given.id)) return;
    const stops = userStopsOf(given.id);
    const thread = threadsRef.current.find((t) => t.id === given.id) ?? given;
    // 添付画像はパスの文字ではなく画像そのものを渡す（作業フォルダの外のパスは読み取りの許可で止まるため）。
    const images = inlineableImages(attachments);
    const peek = peekPaneIds.has(thread.id)
      ? buildPeekOtherPanesContext(thread.id, [...(activeId ? [activeId] : []), ...splitIds], threadsRef.current) : "";
    const withPeek = peek ? `${peek}\n\n---\n\n[ユーザーからのメッセージ]\n${text}` : text;
    // 「親に戻す」で受け取った結論があれば前に付ける。順番待ちの送信には、積んだ時点の結論だけを付ける。
    const prepared = prependConclusions(thread, withPeek, queuedSideConclusions);
    const userMsg: Message = { id: nanoid(8), role: "user", content: prepared.text, attachments, createdAt: Date.now() };
    updateThread(thread.id, (t) => appendMessage(prependConclusions(t, "", queuedSideConclusions).thread, userMsg));

    /** AI が動く前に作業ツリーの復元点を作り、この発言に持たせる（「ここに戻す」の鍵・「このターン」の差分の基準）。 */
    const snapshot = async (cwds: string[]) => {
      const pairs = await Promise.all(cwds.map(
        async (cwd) => [cwd, await checkpointCreate(cwd, thread.id).catch(messageOf)] as const,
      ));
      const trees: Record<string, string> = {};
      const points: Record<string, string> = {};
      const failures: string[] = [];
      for (const [cwd, point] of pairs) {
        // git の管理外（NOT_A_REPO）は復元点なしで進める。それ以外の失敗は知らせる（戻せると思わせない）。
        if (typeof point === "string") { if (point !== "NOT_A_REPO") failures.push(point); }
        else if (point) { trees[cwd] = point.tree; points[cwd] = point.oid; }
      }
      if (failures.length > 0) showToast(tr("restore.snapshotFailed", { message: failures[0] }), "error");
      updateThread(thread.id, (t) => withTurnBase(withCheckpoint(t, userMsg.id, points), trees));
    };

    preparingRef.current.add(thread.id);
    let taken = "";
    try {
      for (;;) {
        if (userStopsOf(thread.id) !== stops) {
          showToast(tr("classic.notSent", { title: thread.title }));
          return;
        }
        const latest = withLatestSettings(thread);
        const cwds = latest.workspace ? snapshotCwds(latest) : [];
        if (cwds.length > 0 && cwds.join("\n") !== taken) {
          taken = cwds.join("\n");
          await snapshot(cwds);
          continue;
        }
        const epoch = epochOf(thread.id);
        await deliver(latest, prepared.text, images, epoch);
        // まだ誰にも渡さないうちに設定が変わったときだけ、新しい設定で最初から送り直す
        if (!preparingRef.current.has(thread.id) || epochOf(thread.id) === epoch) return;
      }
    } finally {
      preparingRef.current.delete(thread.id);
      setQueueTick((n) => n + 1);
    }
  };

  /** 会話の全員に渡す。会議では1人ずつ、前の人の発言を読んでから話してもらう。 */
  const deliver = async (thread: Thread, text: string, images: InlineImage[], epoch: number) => {
    const slots = effectiveParticipants(thread).filter((s) => s.role !== "moderator");
    const parallel = isThreadParallel(thread);
    // 新しい発言が来たら、進行中の議論のラウンドを最初に戻す
    if (thread.conferenceMode) conferenceRef.current.set(thread.id, { round: 0, responses: noResponses(slots) });

    if (thread.conferenceMode && slots.length >= 2) {
      // 議論は A→B→C の順に話し、後の人は前の発言を読んでから話す。
      let previous: { name: string; text: string } | null = null;
      for (const slot of slots) {
        if (epochOf(thread.id) !== epoch) return;
        const prompt: string = previous
          ? `直前に【${previous.name}】が次のように発言しました:\n\n${previous.text}\n\n---\n\n上記をふまえ、自分の立場から応答してください。\n\n[ユーザーの最初の発言]\n${text}`
          : text;
        const answer: string | null = await speak(thread, slot, prompt, images, epoch);
        if (answer) {
          const label = PROVIDER_LABELS[slot.provider];
          const name = getCharacter(slot.characterId)?.name;
          previous = { name: name ? `${name}（${label}）` : label, text: answer };
        }
      }
      return;
    }

    writeDrafts({
      ...draftsRef.current,
      ...Object.fromEntries(slots.map((slot) => [makeSlotSid(thread.id, slot.id, parallel), FRESH_DRAFT(thread.id, slot)])),
    });
    for (const slot of slots) {
      if (epochOf(thread.id) !== epoch) return;
      const sid = makeSlotSid(thread.id, slot.id, parallel);
      // 順番を待っている間に、この人だけ止められていれば送らない
      if (draftsRef.current[sid]) await sendToSlot(thread, slot, sid, text, images, epoch);
    }
  };

  // ----- 会話を作る -----

  /** 使う AI の準備を確かめ、足りなければ理由を知らせて設定を開く。null は「どれか1つ使えればよい」。 */
  const ensureReady = async (providers: Provider[] | null, texts: { claude?: string; codex?: string } = {}): Promise<boolean> => {
    if (!isTauri()) {
      showToast(tr("page.alert.tauriRequired"), "error");
      return false;
    }
    const fail = (message: string, view: "setup" | "local") => {
      showToast(message, "error");
      onOpenSettings(view);
      return false;
    };
    const key = settings.authMode === "apikey" ? await getApiKey().catch(() => null) : null;
    if (!providers) return !!key || await anyProviderSetUp() || fail(tr("classic.needAi"), "setup");
    for (const provider of new Set(providers)) {
      if (provider === "claude" || provider === "codex" || provider === "gemini") {
        if (settings.authMode === "apikey") {
          if (!key) return fail(tr("page.alert.apiKeyMissing"), "setup");
        } else if (provider !== "gemini") {
          const status = await (provider === "claude" ? claudeStatus() : codexStatus()).catch(() => null);
          if (!status?.installed || !status.logged_in) {
            return fail(tr(texts[provider] ?? (provider === "claude" ? "page.alert.claudeSetupIncomplete" : "page.alert.splitNeedsCodex")), "setup");
          }
        }
      } else if (!(await (provider === "antigravity" ? antigravityStatus() : acpCliStatus(provider)).catch(() => null))?.installed) {
        return fail(tr("page.alert.presetAcpNotInstalled", { acp: PROVIDER_LABELS[provider] }), provider === "antigravity" ? "setup" : "local");
      }
    }
    return true;
  };
  const newWorkspace = async () => loadLastWorkspace() ?? await defaultWorkspacePath();
  const openNewThread = (thread: Thread, intoSplit = false) => {
    threadsRef.current = [thread, ...threadsRef.current];
    setThreads((prev) => [thread, ...prev]);
    if (intoSplit) setSplitIds((prev) => [...prev, thread.id].slice(0, MAX_SPLIT_PANES));
    else {
      setActiveId(thread.id);
      setFocusedThreadId(null);
    }
    onShow();
  };

  const handleCreate = async () => {
    onShow();
    if (!(await ensureReady(null))) return;
    setPickerSplitMode(false);
    setPickerConferenceMode(false);
    setPickerOpen(true);
  };

  /** いまの会話のキャラとフォルダを引き継いで、選ぶ画面なしで新しい会話を作る（並列ペイン・長くなった会話の続き）。 */
  const handleCreateInstant = async (intoSplit: boolean) => {
    if (!(await ensureReady(null))) return;
    openNewThread(createThread({
      characterId: activeThread?.characterId ?? TEMPLATE_CHARACTERS[0]?.id ?? "tmpl-claude-normal",
      workspace: activeThread?.workspace ?? await newWorkspace(),
      splitMode: false,
      conferenceMode: false,
    }), intoSplit && splitIds.length < MAX_SPLIT_PANES);
  };
  const handleOpenSplitPane = () => { if (splitIds.length < MAX_SPLIT_PANES) void handleCreateInstant(true); };
  const handleSoloPane = (id: string) => {
    setActiveId(id);
    setSplitIds([]);
    setFocusedThreadId(null);
  };
  const toggleSplit = () => { if (splitIds.length > 0) setSplitIds([]); else handleOpenSplitPane(); };

  const handleCreateFromTeam = async (teamId: string) => {
    const team = [...loadUserTeams(), ...TEMPLATE_TEAMS].find((item) => item.id === teamId);
    if (!team) return;
    onShow();
    const used = [...team.participants, ...(team.moderator ? [team.moderator] : [])].map((slot) => slot.provider);
    if (!(await ensureReady(used, { codex: "page.alert.teamNeedsCodex" }))) return;
    const participants = teamToParticipants(cloneFromTemplateTeam(team));
    const lead = participants.find((p) => p.role !== "moderator") ?? participants[0];
    openNewThread({
      ...createThread({
        characterId: lead?.characterId ?? "tmpl-claude-normal",
        workspace: await newWorkspace(),
        splitMode: true,
        conferenceMode: team.defaultConference,
      }),
      participants,
      conferenceMaxRounds: team.defaultMaxRounds,
      title: team.name,
    });
  };

  const handleApplyPreset = async (preset: ConferencePreset) => {
    const ready = await ensureReady(preset.participants.map((p) => p.provider), {
      claude: "page.alert.presetNeedsClaude", codex: "page.alert.presetNeedsCodex",
    });
    if (!ready) return;
    openNewThread({
      ...createThread({
        characterId: preset.participants[0]?.characterId ?? "tmpl-claude-normal",
        workspace: await newWorkspace(),
        splitMode: true,
        conferenceMode: true,
        conferenceMaxRounds: 3,
      }),
      participants: preset.participants,
      title: presetName(preset),
    });
  };

  /** 並列モードでは Claude 側を主のキャラにし、Codex 側のキャラを別に持つ。 */
  const startThreadWith = async (characterId: string, codexCharacterId: string | null) => {
    if (pickerSplitMode && !(await ensureReady(["codex"]))) return;
    openNewThread(createThread({
      characterId,
      splitCharacterIds: pickerSplitMode && codexCharacterId ? { claude: characterId, codex: codexCharacterId } : undefined,
      workspace: await newWorkspace(),
      splitMode: pickerSplitMode,
      conferenceMode: pickerSplitMode && pickerConferenceMode,
    }));
  };
  const editCharacter = (character: Character | null) => {
    setPickerOpen(false);
    setEditingCharacter(character);
    setEditorOpen(true);
  };
  const handleSaveCharacter = async (character: Character) => {
    const saved = loadUserCharacters();
    saveUserCharacters(saved.some((x) => x.id === character.id) ? saved.map((x) => (x.id === character.id ? character : x)) : [...saved, character]);
    setOwnRevision((n) => n + 1);
    setEditorOpen(false);
    await startThreadWith(character.id, null);
  };

  // 親からの依頼（過去の会話の続きを書く・無料の準備が済んだ）
  const requestDone = useRef<number | null>(null);
  useEffect(() => {
    if (!request || requestDone.current === request.nonce) return;
    requestDone.current = request.nonce;
    if (request.kind === "open") selectThread(request.threadId);
    else void newWorkspace().then((workspace) =>
      openNewThread(createThread({ characterId: "tmpl-opencode-normal", workspace, splitMode: false, conferenceMode: false })))
      .catch((error) => showToast(messageOf(error), "error"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  // ----- 右の欄の操作（適用先は focusedThread） -----

  const handleChangeCharacter = (characterId: string) => {
    const target = focusedThread;
    if (!target) return;
    const model = getCharacter(characterId)?.defaultModel;
    updateThread(target.id, (t) => ({ ...t, characterId, model: model ?? t.model, updatedAt: Date.now() }));
    restartSessions(target.id);
  };

  /** 自動編集→プラン→熟考→丁寧 の順に切り替える。次の送信から新しいモードで起動し直す。 */
  const togglePermissionMode = (target = focusedThread) => {
    if (!target) return;
    updateThread(target.id, (t) => ({
      ...t,
      permissionMode: PERMISSION_MODE_ORDER[(PERMISSION_MODE_ORDER.indexOf(t.permissionMode ?? "acceptEdits") + 1) % PERMISSION_MODE_ORDER.length],
      updatedAt: Date.now(),
    }));
    restartSessions(target.id);
  };

  /** 並列モードで1人だけキャラを替える。旧2way の会話では "claude"/"codex" が渡る。 */
  const handleChangeSplitCharacter = (slotIdOrProvider: string, characterId: string) => {
    const target = focusedThread;
    if (!target) return;
    const newChar = getCharacter(characterId);
    updateThread(target.id, (t) => {
      // participants がある場合はそちらを更新
      if (t.participants && t.participants.length > 0) {
        const updated = updateParticipant(t, slotIdOrProvider, { characterId });
        // Claude 側のキャラ変更時のみ thread.model 追従
        const targetSlot = t.participants.find(
          (p) => p.id === slotIdOrProvider,
        );
        if (targetSlot?.provider === "claude" && newChar?.defaultModel) {
          return { ...updated, model: newChar.defaultModel };
        }
        return updated;
      }
      // 旧2way構造：provider名がslotIdとして渡ってきている前提
      const provider = slotIdOrProvider as Provider;
      const prev = t.splitCharacterIds ?? {
        claude: t.characterId,
        codex: t.characterId,
      };
      return {
        ...t,
        splitCharacterIds: { ...prev, [provider]: characterId },
        ...(provider === "claude" && newChar?.defaultModel
          ? { model: newChar.defaultModel }
          : {}),
        updatedAt: Date.now(),
      };
    });
    restartSlot(makeSlotSid(target.id, slotIdOrProvider, isThreadParallel(target)));
  };

  /** 参加者を増やす。動いている AI はそのまま使う。 */
  const handleAddParticipant = (slot: Omit<ParticipantSlot, "id">) => {
    const target = focusedThread;
    if (!target) return;
    updateThread(target.id, (t) => addParticipant(t, slot));
    // 1人から2人になると番号の付け方が変わるので、いまの1人を動かしたまま残さない
    if (!isThreadParallel(target)) restartSessions(target.id);
  };

  const handleRemoveParticipant = (slotId: string) => {
    const target = focusedThread;
    if (!target) return;
    updateThread(target.id, (t) => removeParticipant(t, slotId));
    // 2人から1人に減ると番号の付け方が変わるので、残る人も止めて起動し直す
    if (effectiveParticipants(target).length <= 2) restartSessions(target.id);
    else restartSlot(makeSlotSid(target.id, slotId, true));
  };

  /**
   * 現在のスレッドの participants 構成を JSON でクリップボードにコピーする。
   * 共有された JSON は「ファイル」メニュー →「JSONからチームをインポート…」で取り込める。
   */
  const handleExportTeamJson = async () => {
    const target = focusedThread;
    if (!target) return;
    const slots = effectiveParticipants(target);
    const participantSlots = slots.filter((s) => s.role !== "moderator");
    const moderatorSlot = slots.find((s) => s.role === "moderator");
    const team = {
      id: "tmp",
      name: target.title || tr("page.team.untitled"),
      description: "",
      emoji: "",
      defaultConference: target.conferenceMode,
      defaultMaxRounds: target.conferenceMaxRounds,
      participants: participantSlots,
      moderator: moderatorSlot,
      defaultModel: target.model,
      isTemplate: false,
      createdAt: 0,
      updatedAt: 0,
    };
    const json = exportTeamToJson(team);
    try {
      await navigator.clipboard.writeText(json);
      showToast(tr("page.alert.teamJsonCopied"));
    } catch {
      // クリップボードが使えないときは、手で写せるように出す
      window.prompt(tr("page.alert.teamJsonCopyFailed"), json);
    }
  };

  /**
   * JSON 文字列からチームをインポートする。
   * 取り込み後はファイルメニューに即時反映。
   */
  const handleImportTeamJson = () => {
    const json = window.prompt(tr("page.alert.teamJsonImportPrompt"), "");
    if (!json) return;
    try {
      const team = importTeamFromJson(json);
      const existing = loadUserTeams();
      saveUserTeams([team, ...existing]);
      showToast(tr("page.alert.teamImported", { name: team.name }));
    } catch (e) {
      showToast(tr("page.alert.teamImportFailed", { message: messageOf(e) }), "error");
    }
  };

  /**
   * 現在のスレッドの participants 構成をユーザーチームとして保存する。
   * 「ファイル」メニューに即時反映される。
   */
  const handleSaveAsTeam = (meta: {
    name: string;
    description: string;
    emoji: string;
  }) => {
    const target = focusedThread;
    if (!target) return;
    const slots = effectiveParticipants(target);
    const participantSlots = slots.filter((s) => s.role !== "moderator");
    const moderatorSlot = slots.find((s) => s.role === "moderator");
    const now = Date.now();
    const newTeam = {
      id: newTeamId(),
      name: meta.name,
      description: meta.description,
      emoji: meta.emoji || "",
      defaultConference: target.conferenceMode,
      defaultMaxRounds: target.conferenceMaxRounds,
      participants: participantSlots,
      moderator: moderatorSlot,
      defaultModel: target.model,
      isTemplate: false,
      createdAt: now,
      updatedAt: now,
    };
    const existing = loadUserTeams();
    saveUserTeams([newTeam, ...existing]);
  };

  const handleChangeModel = (model: ModelId) => {
    if (focusedThread) updateThread(focusedThread.id, (t) => ({ ...t, model, updatedAt: Date.now() }));
  };

  /** 参加者を動かす AI だけを替える（キャラはそのまま）。 */
  const handleChangeSlotProvider = (slotId: string, provider: Provider) => {
    const target = focusedThread;
    const slot = target && effectiveParticipants(target).find((s) => s.id === slotId);
    if (!target || !slot || slot.provider === provider) return;
    updateThread(target.id, (t) => !t.participants ? t : {
      ...t,
      participants: t.participants.map((p) => (p.id === slotId ? { ...p, provider } : p)),
      updatedAt: Date.now(),
    });
    restartSlot(makeSlotSid(target.id, slotId, isThreadParallel(target)));
  };

  /** 「覚えてほしいこと」。起動時の指示に入れるので、次の送信で起動し直す。一覧の並び順は動かさない。 */
  const handleChangePersistentMemory = (memo: string) => {
    const target = focusedThread;
    if (!target) return;
    updateThread(target.id, (t) => ({ ...t, persistentMemory: memo }));
    restartSessions(target.id);
  };

  const handleChangeWorkspace = async () => {
    const target = activeThread;
    if (!target) return;
    const path = await pickFolder(target.workspace ?? loadLastWorkspace());
    if (!path) return;
    updateThread(target.id, (t) => ({ ...t, workspace: path, updatedAt: Date.now() }));
    restartSessions(target.id);
    onRememberWorkspace(path);
  };

  const toggleBeginner = () => {
    const next = !(settings.beginnerMode ?? true);
    onSettings({ beginnerMode: next, showActivity: !next });
  };

  // ----- 監査・脇の相談・検索 -----

  /**
   * 相互監査（v0.4.0・Cursor の Agent Review の輸入）。
   * 実装したプロバイダと別の会社のAIを読み取り専用（plan）の一時セッションで起動し、
   * 決まった型（対象／差分／仕様であって欠陥でないもの／観点1つ／出力形式）を渡す。
   * 同じ会話の自己点検は効かない。監査役は participants に入れない（AUDIT_SLOTS）。
   */
  const startAudit = async (
    thread: Thread,
    cmd: AuditCommand & { targetKey?: string },
  ) => {
    if (!thread.workspace) {
      showToast(tr("audit.noWorkspace"), "error");
      return;
    }
    const impl = implementerOf(thread);
    // 対象＝指定があればそれ、無ければ実装者のスロットの作業場（worktree 隔離中はその worktree）、無ければ作業フォルダ
    const targets = changeTargets(thread);
    const target =
      (cmd.targetKey ? targets.find((x) => x.key === cmd.targetKey) : undefined) ??
      (impl.slotId ? targets.find((x) => x.key === impl.slotId) : undefined) ??
      targets[0];
    if (!target) {
      showToast(tr("audit.noWorkspace"), "error");
      return;
    }
    const cwd = target.cwd;
    // 接続済みのプロバイダ（チーム開始時と同じ判定）
    const available: Provider[] = [];
    if (settings.authMode === "subscription") {
      const [cs, cx] = await Promise.all([
        claudeStatus().catch(() => null),
        codexStatus().catch(() => null),
      ]);
      if (cs?.installed && cs.logged_in) available.push("claude");
      if (cx?.installed && cx.logged_in) available.push("codex");
    } else if (await getApiKey()) {
      available.push("claude", "codex", "gemini");
    }
    const picked = pickAuditor(impl.provider, available);
    if (!picked) {
      showToast(tr("audit.noAuditor"), "error");
      return;
    }
    if (picked.sameCompany) {
      showToast(tr("audit.sameCompanyWarn", { provider: PROVIDER_LABELS[picked.auditor] }), "error");
    }
    const depth = cmd.depth ?? "quick";
    let changes;
    let patch;
    try {
      changes = await workspaceChanges(cwd);
      if (changes.files.length === 0) {
        showToast(tr("audit.noChanges"));
        return;
      }
      patch = await workspacePatch(cwd, undefined, depth === "deep" ? 160 * 1024 : 64 * 1024);
    } catch (e) {
      showToast(tr("audit.failed", { message: messageOf(e) }), "error");
      return;
    }
    // ワークスペース直下の AUDIT.md（この作業場の監査ルール）があれば注入
    const auditMd = await readTextFile(`${thread.workspace}/AUDIT.md`).catch(() => "");
    // 調べている間に会話を消されていたら始めない
    if (deletingThreadIdsRef.current.has(thread.id)) return;
    const reserved = AUDIT_LAYER_RESERVED.get(thread.id);
    const layer =
      cmd.layer ?? (reserved ? (((reserved % 3) + 1) as AuditLayer) : nextAuditLayer(thread));
    AUDIT_LAYER_RESERVED.set(thread.id, layer);
    const auditor = picked.auditor;
    const meta: AuditMeta = {
      auditor,
      characterId:
        auditor === "codex" ? "tmpl-codex-normal" : auditor === "claude" ? "tmpl-claude-normal" : thread.characterId,
      implementer: impl.provider,
      layer,
      depth,
      sameCompany: picked.sameCompany,
      targetCwd: cwd,
    };
    const slot: ParticipantSlot = { id: `audit-${nanoid(6)}`, provider: auditor, characterId: meta.characterId };
    const sid = `${thread.id}::${slot.id}`;
    // 依頼を会話に残す（チェックポイントは取らない＝「ここに戻す」は出ない）
    updateThread(thread.id, (t) =>
      appendMessage(t, {
        id: nanoid(8),
        role: "user",
        content: auditRequestLine(meta, changes.files.length),
        createdAt: Date.now(),
      }),
    );
    AUDIT_SLOTS.set(sid, slot);
    writeDrafts({ ...draftsRef.current, [sid]: { ...FRESH_DRAFT(thread.id, slot), audit: meta } });
    try {
      await sessions.start(sid, async () => agentStart({
        sessionId: sid,
        workspace: cwd,
        systemPrompt: buildEffectiveSystemPrompt(auditorSystemPrompt(), null, false, "plan"),
        model: cliModelFor(auditor, thread.model),
        authMode: settings.authMode,
        apiKey: settings.authMode === "apikey" ? await getApiKey() : null,
        claudeConnection: auditor === "claude" ? settings.claudeConnection : undefined,
        provider: auditor,
        resumeCliSessionId: null,
        permissionMode: "plan",
      }));
      const brief = buildAuditBrief({
        layer,
        depth,
        files: changes.files,
        patch: patch.patch,
        patchTruncated: patch.truncated,
        auditMd,
        note: cmd.note,
        implementer: impl.provider,
        baseKind: changes.base_kind,
      });
      await agentSend(sid, brief);
      showToast(
        tr("audit.started", {
          provider: PROVIDER_LABELS[auditor],
          layer: AUDIT_LAYER_LABELS[layer].split(" ")[0],
          depth: tr(depth === "deep" ? "audit.deep" : "audit.quick"),
        }),
      );
    } catch (e) {
      AUDIT_SLOTS.delete(sid);
      // 利用者が止めた・会話を消したときは、止める側が片付けている
      if (e instanceof SessionStopped || !draftsRef.current[sid]) return;
      // 起動した後の送信で失敗しても、読み取り専用の子プロセスを残さない
      clearDraft(sid);
      closeSession(sid);
      showToast(tr("audit.failed", { message: messageOf(e) }), "error");
    }
  };

  /** 元の会話の流れを持ったまま脇で相談する（読むだけ・入れ子なし・閉じる＝しまう）。 */
  const openSideChat = (parent: Thread, question: string) => {
    if (isSideThread(parent)) {
      showToast(tr("side.noNesting"), "error");
      return;
    }
    const side = createSideThread(parent, question);
    openNewThread(side);
    if (question) void handleSendForThread(question, side);
  };

  /** サイドの結論（最後のAI発言）を本線の次の送信に前置きし、サイドを閉じる。 */
  const handleReturnToParent = (side: Thread) => {
    const parent = side.parentId ? threadsRef.current.find((t) => t.id === side.parentId) : undefined;
    if (!parent) {
      showToast(tr("side.noParent"), "error");
      return;
    }
    const conclusion = sideConclusion(side);
    if (!conclusion) {
      showToast(tr("side.noConclusion"), "error");
      return;
    }
    updateThread(parent.id, (t) => withPendingConclusion(t, conclusion));
    updateThread(side.id, (t) => ({ ...t, archived: true }));
    setSplitIds((prev) => prev.filter((x) => x !== side.id));
    setActiveId(parent.id);
    setFocusedThreadId(null);
    showToast(tr("side.returned"));
  };

  /** 閉じる＝アーカイブ（削除しない）。開いていたら親（無ければ先頭）へ移る。 */
  const handleArchiveThread = (id: string) => {
    const target = threadsRef.current.find((x) => x.id === id);
    updateThread(id, (x) => ({ ...x, archived: true }));
    setSplitIds((prev) => prev.filter((x) => x !== id));
    if (activeId === id) {
      const fallback =
        target?.parentId ?? threadsRef.current.find((x) => x.id !== id && !x.archived)?.id ?? null;
      setActiveId(fallback);
      setFocusedThreadId(null);
    }
  };

  const handleSearchPick = (hit: SearchHit, query: string) => {
    setSearchOpen(false);
    onShow();
    selectThread(hit.threadId);
    setFindRequest((r) => ({ nonce: (r?.nonce ?? 0) + 1, query, messageId: hit.messageId ?? undefined }));
  };

  /** 送信の入口。応答中なら順番待ちに積み、空いていればすぐ送る。 */
  function submitOrQueue(text: string, thread: Thread, attachments?: MessageAttachment[]) {
    const value = text.trim();
    if (!value && (!attachments || attachments.length === 0)) return;
    // `/監査` `/audit` は CLI に送らず、別の AI を監査役として起動する
    const auditCmd = parseAuditCommand(value);
    if (auditCmd) {
      // 脇の相談は何も実装していないので、元の会話を対象にする
      const parent = isSideThread(thread) ? threadsRef.current.find((x) => x.id === thread.parentId) : undefined;
      void startAudit(parent ?? thread, auditCmd);
      return;
    }
    const sideCmd = parseSideCommand(value);
    if (sideCmd) {
      openSideChat(thread, sideCmd.question);
      return;
    }
    if (isThreadBusy(thread)) {
      const queue = enqueuedSendsRef.current[thread.id] ?? [];
      // 積んだ時点の結論を控える。後から戻ってきた結論を、関係のない古い指示に混ぜない。
      queue.push({ text: value, attachments, sideConclusions: [...(thread.pendingSideConclusions ?? [])] });
      enqueuedSendsRef.current[thread.id] = queue;
      setEnqueuedCounts((prev) => ({ ...prev, [thread.id]: queue.length }));
      return;
    }
    void handleSendForThread(value, thread, attachments);
  }

  const handleForwardAudit = (message: Message, thread: Thread) => {
    if (message.audit) submitOrQueue(buildForwardPrompt(message), thread);
  };

  const handleRenameThread = (id: string, title: string) => {
    const value = title.trim();
    if (value) updateThread(id, (t) => ({ ...t, title: value, titleEdited: true, updatedAt: Date.now() }));
  };

  // 空いた会話の順番待ちを、先頭から1件ずつ送る。
  useEffect(() => {
    for (const [id, queue] of Object.entries(enqueuedSendsRef.current)) {
      if (!queue?.length) continue;
      const thread = threadsRef.current.find((t) => t.id === id);
      if (!thread) {
        clearQueue(id);
        continue;
      }
      if (heldQueuesRef.current.has(id) || isThreadBusy(thread)) continue;
      const next = queue.shift();
      if (!next) continue;
      setEnqueuedCounts((prev) => ({ ...prev, [id]: queue.length }));
      void handleSendForThread(next.text, thread, next.attachments, next.sideConclusions);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts, queueTick]);

  // ----- 黙り込んだ AI の立て直し -----

  /**
   * 前の続き（resume）で起動した AI から、送信後しばらく1行も届かないときに、1度だけ新しいセッションで送り直す。
   * 判定の正本は lib/resume-watchdog.ts。生きている CLI はすぐに合図を返すので、ここには当たらない。
   */
  const resumeRecoveredRef = useRef<Set<string>>(new Set());
  const recoverStuck = () => {
    const now = Date.now();
    for (const [sid, d] of Object.entries(draftsRef.current)) {
      const thread = threadsRef.current.find((t) => t.id === d.threadId);
      const slot = thread && effectiveParticipants(thread).find((s) => s.id === d.slotId);
      const sent = lastSentRef.current.get(sid);
      if (!thread || !slot || !sent || (slot.provider !== "codex" && slot.provider !== "claude")) continue;
      const key = slot.provider === "codex" ? "codexSessionId" : "claudeSessionId";
      if (!shouldRecoverStuckResume({
        now,
        startedAt: d.startedAt,
        firstEventAt: d.firstEventAt,
        blockCount: d.blocks.length,
        hasCliSessionId: !!thread[key],
        alreadyRecovered: resumeRecoveredRef.current.has(sid),
      })) continue;
      resumeRecoveredRef.current.add(sid);
      const epoch = epochOf(thread.id);
      closeSession(sid);
      updateThread(thread.id, (t) => appendMessage({ ...t, [key]: undefined }, {
        id: nanoid(8),
        role: "assistant",
        content: tr("page.assistant.autoRecover"),
        createdAt: now,
        provider: slot.provider,
        participantSlotId: slot.id,
      }));
      // 待っている会議の順番を崩さないよう、下書きを残したまま同じ内容を送り直す。起動は前の停止の終わりを待つ。
      updateDraft(sid, (current) => ({ ...current, startedAt: now, lastEventAt: now }));
      void sendToSlot({ ...thread, [key]: undefined }, slot, sid, sent.prompt, sent.images, epoch);
    }
  };
  const recoverRef = useRef(recoverStuck);
  recoverRef.current = recoverStuck;
  useEffect(() => {
    const timer = setInterval(() => recoverRef.current(), 5_000);
    return () => clearInterval(timer);
  }, []);

  const handlePermissionDecision = async (decision: "allow" | "deny" | "allow_once") => {
    if (!pendingPermission) return;
    const answered = pendingPermission;
    try {
      await agentPermissionResponse(answered.sessionId, answered.requestId, decision);
    } catch (error) {
      // AI がもう終わっていても、次の頼みに進めるよう行列は必ず進める
      console.error("[unicrew] permission response failed", error);
    } finally {
      setPermissionQueue((queue) => queue.filter((q) => q !== answered));
    }
  };

  // チェックポイント（v0.4.0）: ユーザー発言を送る直前の状態にファイルだけ戻す（会話は消さない）。
  // 確認はアプリ内モーダル（ネイティブダイアログは他プロセスの入力で幽霊クリックが起きる）。
  const handleRestoreCheckpoint = (message: Message, thread: Thread) => {
    if (!hasCheckpoint(message)) return;
    if (streamingIn(thread)) {
      showToast(tr("restore.streaming"), "error");
      return;
    }
    const targets = restoreTargets(thread, message);
    if (targets.length === 0) return;
    setRestorePrompt({
      threadId: thread.id,
      turn: turnNumberOf(thread, message.id),
      excerpt: excerpt(message.content),
      targets,
    });
  };

  const confirmRestoreCheckpoint = async () => {
    if (!restorePrompt || restoreBusy) return;
    const { threadId, turn, targets } = restorePrompt;
    setRestoreBusy(true);
    try {
      let restored = 0;
      let deleted = 0;
      // 🚨 2026-09-04 監査: 対象が複数（並列モードの作業場ごと）のとき、途中で throw すると
      //    残りが実行されないまま try を抜け、直った分と直っていない分が混ざる（部分適用）。
      //    しかもモーダルが閉じないので、押し直すたびに同じ場所で落ち続ける。
      //    最後まで回して、成功と失敗の両方を報告する。
      const failures: string[] = [];
      for (const x of targets) {
        try {
          const r = await checkpointRestore(x.cwd, threadId, x.oid);
          restored += r.restored;
          deleted += r.deleted;
        } catch (e) {
          failures.push(messageOf(e));
        }
      }
      // 差分ビューに数え直させる
      updateThread(threadId, (t) => ({ ...t, updatedAt: Date.now() }));
      if (failures.length > 0) {
        showToast(
          tr("restore.partial", {
            ok: targets.length - failures.length,
            ng: failures.length,
            message: failures[0],
          }),
          "error",
        );
      } else {
        showToast(
          restored + deleted === 0
            ? tr("restore.nothing")
            : tr("restore.done", { turn, restored, deleted }),
        );
      }
      setRestorePrompt(null);
    } catch (e) {
      showToast(messageOf(e), "error");
    } finally {
      setRestoreBusy(false);
    }
  };

  // ----- キー操作（前のチャットを表示していて、何も重なっていないときだけ） -----

  const ownOverlay = pickerOpen || editorOpen || searchOpen || !!restorePrompt || forceOpen;
  // 許可の頼みは、ほかの画面を見ている間にも出る。後ろの入力欄へ文字を送らないよう、同じ扱いにする。
  const covering = ownOverlay || !!pendingPermission;
  useEffect(() => { onOverlay(covering); }, [covering, onOverlay]);
  const splitThreads = splitIds.map((id) => threads.find((t) => t.id === id)).filter((t): t is Thread => !!t);

  const onKey = (e: KeyboardEvent) => {
    if (!active || blocked || covering || e.defaultPrevented || e.isComposing || e.altKey) return;
    const target = e.target instanceof Element ? e.target : null;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const take = () => e.preventDefault();
    if (mod && key === "f") {
      take();
      if (e.shiftKey) setSearchOpen(true);
      else setFindRequest((r) => ({ nonce: (r?.nonce ?? 0) + 1 }));
      return;
    }
    if (mod && !e.shiftKey && key === "n") {
      take();
      if (!e.repeat) void handleCreate();
      return;
    }
    if (mod && e.shiftKey && key === "c") {
      take();
      abortAll();
      return;
    }
    // ここから下は会話の欄の中だけ。メニューや一覧の Esc・Shift+Tab を奪わない。
    if (target && target !== document.body && !regionRef.current?.contains(target)) return;
    if (e.key === "Tab" && e.shiftKey && !mod) {
      take();
      if (!e.repeat) void togglePermissionMode();
      return;
    }
    const inField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
    const copying = mod && !e.shiftKey && key === "c";
    if (e.key !== "Escape" && !copying) return;
    // 文字を選んでいる・入力中の Ctrl+C はコピーを優先する
    if (copying && (inField || !!window.getSelection()?.toString())) return;
    if (e.key === "Escape" && inField) (target as HTMLElement).blur();
    const running = [activeThread, ...splitThreads].find(streamingIn);
    if (running) {
      take();
      abortThread(running.id, "user");
    }
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keyRef.current(event);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);

  // ----- メニューとコマンドパレット -----

  const beginner = settings.beginnerMode ?? true;
  const splitLabel = splitIds.length > 0 ? tr("palette.split.closeAll", { count: splitIds.length }) : tr("palette.split.open");
  const queueLabel = tr(taskQueueOpen ? "palette.queue.hide" : "palette.queue.show");
  const actions: (Command & { stay?: boolean })[] = [
    { id: "thread.new", label: tr("palette.thread.new"), category: tr("palette.category.action"), description: tr("palette.thread.new.desc"),
      shortcut: "Ctrl+N", icon: Plus, keywords: ["new", "create", "thread", "あたらしい", "かいわ"], run: () => void handleCreate() },
    { id: "conversation.search", label: tr("palette.search.label"), category: tr("palette.category.action"), description: tr("palette.search.desc"),
      shortcut: "Ctrl+Shift+F", icon: SearchIcon, keywords: ["search", "find", "けんさく", "かいわ", "会話"], run: () => setSearchOpen(true) },
    { id: "workspace.change", label: tr("palette.workspace.change"), category: tr("palette.category.action"),
      description: activeThread?.workspace ?? tr("palette.workspace.unset"), icon: FolderOpen, keywords: ["folder", "ws", "workspace", "ふぉるだ"],
      run: () => void handleChangeWorkspace(), enabled: !!activeThread },
    { id: "split.toggle", label: splitLabel, category: tr("palette.category.view"), icon: Columns2, keywords: ["split", "pane", "へいれつ"], run: toggleSplit },
    { id: "queue.toggle", label: queueLabel, category: tr("palette.category.view"), icon: ListChecks, keywords: ["task", "queue", "tasks"],
      run: () => setTaskQueueOpen((v) => !v) },
    { id: "beginner.toggle", label: tr(beginner ? "palette.beginner.off" : "palette.beginner.on"), category: tr("palette.category.settings"),
      icon: Sparkles, keywords: ["beginner", "mode", "しょしんしゃ"], run: toggleBeginner, stay: true },
    { id: "abort.all", label: tr("palette.abort.all"), category: tr("palette.category.action"), icon: CircleStop, shortcut: "Ctrl+Shift+C",
      keywords: ["stop", "abort", "ていし"], run: abortAll, stay: true },
    ...[...loadUserTeams(), ...TEMPLATE_TEAMS].map((team) => ({
      id: `team.${team.id}`, label: tr("palette.team.prefix", { name: team.name }), category: tr("palette.category.team"), icon: Workflow,
      run: () => void handleCreateFromTeam(team.id),
    })),
    ...(activeThread ? getAllCharacters().map((ch) => ({
      id: `char.${ch.id}`, label: tr("palette.character.prefix", { name: ch.name }), category: tr("palette.category.character"), description: ch.roleTag,
      icon: User, run: () => handleChangeCharacter(ch.id),
    })) : []),
    ...threads.map((th) => ({
      id: `thread.go.${th.id}`, label: tr("palette.thread.prefix", { title: th.title }), category: tr("palette.category.thread"),
      description: getCharacter(th.characterId)?.name, icon: MessageSquare, run: () => selectThread(th.id), enabled: !active || th.id !== activeId,
    })),
  ];
  // ほかの画面のパレットにも出す。どの画面の操作か分かる名前を付け、そこでは効かないキーは出さない。
  // 画面が要る操作は前のチャットへ切り替えてから行い、stay の操作はいまの画面のまま効かせる。
  commands.current = () => actions.map(({ stay, ...item }): Command => active ? item : {
    ...item, category: tr("sidebar.chat"), shortcut: undefined, run: stay ? item.run : () => { onShow(); return item.run(); },
  });

  const menuBar = (): MenuDef[] => {
    const windowMenu: MenuDef = { id: "window", label: tr("menu.window"), items: [
      { label: splitLabel, onSelect: toggleSplit },
      { label: queueLabel, onSelect: () => setTaskQueueOpen((v) => !v) },
      { divider: true },
      { label: tr("palette.abort.all"), shortcut: "Ctrl+Shift+C", onSelect: abortAll },
    ] };
    return menus.flatMap((menu): MenuDef[] => {
      if (menu.id === "file") return [{ ...menu, items: [
        { label: tr("menu.file.new"), shortcut: "Ctrl+N", onSelect: () => void handleCreate() },
        { divider: true },
        // 保存したチームと、はじめから入っているチーム
        ...[...loadUserTeams(), ...TEMPLATE_TEAMS].map((team) => ({ label: team.name, onSelect: () => void handleCreateFromTeam(team.id) })),
        { divider: true },
        { label: tr("menu.file.importTeamJson"), onSelect: handleImportTeamJson },
        { divider: true },
        ...menu.items,
      ] }];
      if (menu.id === "view") return [{ ...menu, items: [
        ...menu.items,
        { divider: true },
        { label: tr(beginner ? "menu.view.beginnerOn" : "menu.view.beginnerOff"), onSelect: toggleBeginner },
      ] }];
      return menu.id === "help" ? [windowMenu, menu] : [menu];
    });
  };

  // ----- 表示 -----

  const draftsOf = (thread: Thread | null): Record<string, ActiveDraft | null> => {
    if (!thread) return {};
    const result: Record<string, ActiveDraft | null> = Object.fromEntries(effectiveParticipants(thread).map((slot) => [slot.id, null]));
    // 監査役の書きかけの返事も出す
    for (const [sid, d] of Object.entries(drafts)) if (parseSlotSid(sid).threadId === thread.id) result[d.slotId] = d;
    return result;
  };
  const userProfile = {
    displayName: settings.userDisplayName,
    avatarPath: settings.userAvatarPath ?? null,
    emoji: settings.userEmoji,
    accentColor: settings.userAccentColor,
  };
  const totalPanes = 1 + splitThreads.length;
  const showSplit = splitThreads.length > 0;
  const grid = totalPanes >= 3;

  const renderPane = (thread: Thread | null, primary: boolean, feedback?: ReactNode) => (
    <ChatPane
      thread={thread}
      paneRole={primary ? (showSplit ? "primary" : "single") : "split"}
      isStreaming={streamingIn(thread)}
      threadDrafts={draftsOf(thread)}
      userProfile={userProfile}
      onSend={(text, attachments) => { if (thread) submitOrQueue(text, thread, attachments); }}
      queuedCount={thread ? enqueuedCounts[thread.id] ?? 0 : 0}
      queueHeld={!!thread && heldQueuesRef.current.has(thread.id)}
      onResumeQueue={() => { if (thread) resumeQueue(thread.id); }}
      onClearQueue={() => { if (thread) clearQueue(thread.id); }}
      onAbort={() => { if (thread) abortThread(thread.id, "user"); }}
      onSplit={handleOpenSplitPane}
      onCloseSplit={!primary && thread ? () => setSplitIds((prev) => prev.filter((id) => id !== thread.id)) : undefined}
      onSolo={!primary && thread ? () => handleSoloPane(thread.id) : undefined}
      onContinueConference={thread ? () => void handleContinueConference(thread) : undefined}
      onExecuteCommand={thread ? (command, lang) => handleExecuteCommand(command, lang, thread) : undefined}
      onSosForError={thread ? (error) => handleSosForError(error, thread) : undefined}
      onRestoreCheckpoint={thread ? (message) => handleRestoreCheckpoint(message, thread) : undefined}
      onForwardAudit={thread ? (message) => handleForwardAudit(message, thread) : undefined}
      onReturnToParent={thread && isSideThread(thread) ? () => handleReturnToParent(thread) : undefined}
      findRequest={primary ? findRequest : undefined}
      peekActive={!!thread && showSplit && peekPaneIds.has(thread.id)}
      onTogglePeek={thread && showSplit ? () => togglePeekForThread(thread.id) : undefined}
      onTogglePermissionMode={thread ? () => void togglePermissionMode(thread) : undefined}
      onSuggestNewThread={thread ? () => void handleCreateInstant(!primary) : undefined}
      feedbackSlot={feedback}
    />
  );
  const paneClass = (thread: Thread | null) => `flex flex-col min-w-0 min-h-0 bg-white ring-inset transition ${
    showSplit ? "cursor-pointer" : ""} ${showSplit && thread && focusedThread?.id === thread.id ? "ring-2 ring-[var(--color-accent)]" : "ring-0"}`;
  const lastAnswer = activeThread ? [...activeThread.messages].reverse().find((m) => m.role === "assistant") : undefined;
  const permissionThread = pendingPermission && threads.find((t) => t.id === parseSlotSid(pendingPermission.sessionId).threadId);
  const unstoppedNames = [...new Set(unstopped.map((sid) => {
    const { thread, slot } = lookupSlot(sid, new Map(threads.map((t) => [t.id, t])));
    return [slot && PROVIDER_LABELS[slot.provider], thread?.title].filter(Boolean).join(" · ") || "AI";
  }))].join(", ");

  return (
    <ActivityVisibilityContext.Provider value={settings.showActivity}>
      <div data-classic-chat="" data-quit-draft={Object.values(enqueuedCounts).some((n) => n > 0) ? "" : undefined} className={active ? "contents" : "hidden"}>
        {/* エクスプローラーは親が置く。左の一覧だけ、その手前に出す。 */}
        <div className="order-first flex min-h-0 shrink-0">
          <ClassicSidebar
            threads={threads}
            activeThreadId={activeId}
            splitThreadIds={splitIds}
            streamingThreadIds={new Set(Object.keys(drafts).map((sid) => parseSlotSid(sid).threadId))}
            onSelect={selectThread}
            onCreate={() => void handleCreate()}
            onDelete={onDelete}
            onRename={handleRenameThread}
            onArchive={handleArchiveThread}
            onOpenSettings={() => onOpenSettings()}
            onOpenChat={onShow}
            {...navigation}
          />
        </div>
        <section ref={regionRef} data-key-region="classic" aria-label={tr("sidebar.chat")} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <BeginnerMode onReturnToChat={navigation.onOpenOffice} />
          {unstopped.length > 0 && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950">
            <span className="min-w-0 break-words">{trOffice("stop.unconfirmed", { agent: unstoppedNames })}</span>
            <button type="button" className="underline" onClick={() => stopAgain(false)}>{tr("classic.stopAgain")}</button>
            <button type="button" className="underline" onClick={() => setForceAsk(true)}>{trOffice("stop.force")}</button>
          </div>}
          <div className="flex min-h-0 min-w-0 flex-1">
            {threads.length === 0 ? (
              <WelcomeLanding
                onCreate={() => void handleCreate()}
                onOpenSettings={() => onOpenSettings("setup")}
                onStartFreeMode={onStartFreeMode}
                onApplyPreset={(preset) => void handleApplyPreset(preset)}
              />
            ) : (
              // 3ペイン以上は3列（5つ目からは2段目）に並べる。横一列だと細くて読めない。
              // 数が変わっても主ペインは同じ場所に置き、書きかけの文を残す。
              <div ref={paneAreaRef} className={grid ? "grid min-h-0 min-w-0 flex-1 gap-px bg-[var(--color-border)]" : "flex min-h-0 min-w-0 flex-1"}
                style={grid ? {
                  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                  gridTemplateRows: totalPanes > 3 ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)",
                } : undefined}>
                <div key="primary" className={paneClass(activeThread)} style={grid ? undefined : showSplit ? { flex: `0 0 calc(${splitWidthPct}% - 2px)` } : { flex: 1 }}
                  title={showSplit ? tr("page.pane.focusHint") : undefined}
                  onClick={() => { if (showSplit && activeThread) setFocusedThreadId(activeThread.id); }}>
                  {renderPane(activeThread, true, feedbackVisible
                    ? <FeedbackCard appVersion={appVersion} userMessageCount={userMsgCount} onClose={() => setFeedbackVisible(false)} /> : null)}
                  {taskQueueOpen && activeThread && <TaskQueuePanel
                    threadId={activeThread.id}
                    isStreaming={streamingIn(activeThread)}
                    onRunTask={(text) => handleSendForThread(text, activeThread)}
                    lastAssistantText={lastAnswer?.content ?? null}
                    lastAssistantFailed={lastAnswer?.failed === true}
                    userStops={userStopsOf(activeThread.id)}
                    onClose={() => setTaskQueueOpen(false)}
                  />}
                </div>
                {totalPanes === 2 && <PaneResizer key="resizer" widthPct={splitWidthPct} onChange={setSplitWidthPct} containerRef={paneAreaRef} />}
                {splitThreads.map((thread) => <div key={thread.id} className={`${paneClass(thread)} ${grid ? "" : "flex-1"}`}
                  title={tr("page.pane.focusHint")} onClick={() => setFocusedThreadId(thread.id)}>
                  {renderPane(thread, false)}
                </div>)}
              </div>
            )}
            {active && <RightPane
              thread={focusedThread}
              isFocusedFromSplit={!!focusedThread && focusedThread.id !== activeId && splitIds.includes(focusedThread.id)}
              onChangeCharacter={(id) => void handleChangeCharacter(id)}
              onChangeSplitCharacter={(slot, id) => void handleChangeSplitCharacter(slot, id)}
              onChangeSlotProvider={(slot, provider) => void handleChangeSlotProvider(slot, provider)}
              onAddParticipant={(slot) => void handleAddParticipant(slot)}
              onRemoveParticipant={(slot) => void handleRemoveParticipant(slot)}
              onSaveAsTeam={handleSaveAsTeam}
              onAudit={(key, depth) => { if (focusedThread) void startAudit(focusedThread, { note: "", depth, targetKey: key }); }}
              onExportTeamJson={() => void handleExportTeamJson()}
              onChangeModel={handleChangeModel}
              onChangePersistentMemory={(memo) => void handleChangePersistentMemory(memo)}
            />}
          </div>
        </section>
      </div>
      {active && menuSlot && createPortal(<AppMenuBar menus={menuBar()} />, menuSlot)}
      {/* 重ねる画面は body に置く。ほかの画面を見ていても許可の頼みに答えられ、親を操作不可にしている間も使える。 */}
      {createPortal(<>
        {graphifyStatus && <div role="status" className={`fixed bottom-4 right-4 z-50 rounded-lg border px-3 py-2 text-xs shadow-lg flex items-center gap-2 ${
          graphifyStatus.state === "updating" ? "bg-sky-50 border-sky-200 text-sky-800"
            : graphifyStatus.state === "done" ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-red-50 border-red-200 text-red-700"}`}>
          <span className="font-semibold">{tr(graphifyStatus.state === "updating" ? "page.graphify.updating"
            : graphifyStatus.state === "done" ? "page.graphify.done" : "page.graphify.failed")}</span>
          {graphifyStatus.message && <span className="max-w-[300px] truncate opacity-80">{graphifyStatus.message}</span>}
        </div>}
        <CharacterPickerModal
          key={`picker-${characterRevision}-${ownRevision}`}
          open={pickerOpen}
          splitMode={pickerSplitMode}
          onSplitModeChange={setPickerSplitMode}
          conferenceMode={pickerConferenceMode}
          onConferenceModeChange={setPickerConferenceMode}
          onClose={() => setPickerOpen(false)}
          onPick={(id) => { setPickerOpen(false); void startThreadWith(id, null); }}
          onPickPair={(claudeId, codexId) => { setPickerOpen(false); void startThreadWith(claudeId, codexId); }}
          onCreateNew={() => editCharacter(null)}
          onCloneTemplate={(template, overrides) => editCharacter(cloneFromTemplate(template, overrides))}
        />
        <CharacterEditModal open={editorOpen} initial={editingCharacter} onClose={() => setEditorOpen(false)} onSave={(c) => void handleSaveCharacter(c)} />
        <ConversationSearchModal open={searchOpen} threads={threads} onClose={() => setSearchOpen(false)} onPick={handleSearchPick} />
        <RestoreCheckpointModal
          open={!!restorePrompt}
          turn={restorePrompt?.turn ?? 0}
          excerpt={restorePrompt?.excerpt ?? ""}
          targets={restorePrompt?.targets ?? []}
          busy={restoreBusy}
          onConfirm={() => void confirmRestoreCheckpoint()}
          onCancel={() => { if (!restoreBusy) setRestorePrompt(null); }}
        />
        {forceOpen && <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="classic-force-title">
          <div className="max-w-md space-y-4 rounded-xl bg-white p-6">
            <h2 id="classic-force-title" className="break-words font-bold">{trOffice("stop.target", { agent: unstoppedNames })}</h2>
            <p className="break-words">{trOffice("stop.confirm", { agent: unstoppedNames })}</p>
            <div className="flex justify-end gap-3">
              <button type="button" onClick={() => setForceAsk(false)}>{tr("common.cancel")}</button>
              <button type="button" className="rounded bg-red-600 px-3 py-2 text-white" onClick={() => {
                setForceAsk(false);
                stopAgain(true);
              }}>{trOffice("stop.force")}</button>
            </div>
          </div>
        </div>}
        <PermissionPromptModal pending={pendingPermission} conversation={permissionThread?.title} onDecide={(decision) => void handlePermissionDecision(decision)} />
      </>, document.body)}
    </ActivityVisibilityContext.Provider>
  );
}
