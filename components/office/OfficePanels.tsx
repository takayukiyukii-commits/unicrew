"use client";

/**
 * AIオフィスの操作面（上の数字・仕事の進行帯・指示の欄・通知・納品・相談の受け箱）。
 * 文は lib/office/i18n.ts。色は部屋の雰囲気（theme.dark）に合わせる。
 */
import { useClock } from "@/components/TimeFormat";
import { MessageCopyButton } from "./MessageCopyButton";
import { ReadReplyButton } from "./ReadReplyButton";
import { ProjectActions } from "../ProjectActions";
import { askUser } from "@/lib/ask-user";
import { targetOf } from "@/lib/routine-target";
import { UserMessage } from "../UserAvatar";
import { ChatButton, ChatHint } from "./ChatHint";
import { folderLabel, HeaderItems } from "./ChatHeader";
import { AgentIcon } from "./AgentIcon";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Bell,
  GitBranch,
  GitCompare,
  ListFilter,
  MessagesSquare,
  PanelRightOpen,
  Network,
  Check,
  ClipboardCopy,
  Eye,
  FolderOpen,
  Inbox,
  PackageCheck,
  Send,
  Camera,
  ClipboardList,
  Undo2,
  Archive,
  X,
} from "lucide-react";
import { formatWorkTime, loadToolView, saveToolView, TOOL_VIEWS, type ToolView } from "@/lib/office/work-view";
import { commandInput } from "@/lib/office/composer-command";
import { mayContinue } from "@/lib/office/continue-after-close";
import { mayResumeRequest, requestTarget, type PausedRequest } from "@/lib/office/paused-requests";
import { firstSideTab, hiddenSideTabs, sideTabOrder, type SideTab } from "@/lib/office/side-tabs";
import { useComposerCommands } from "./useComposerCommands";
import { useQuoteSelection } from "./useQuoteSelection";
import { useComposerReferences } from "./useComposerReferences";
import { useComposerFocus } from "./useComposerFocus";
import { PromptSuggestion } from "./PromptSuggestion";
import { canSuggest } from "@/lib/office/prompt-suggestion";
import { usePromptHistory } from "./usePromptHistory";
import { RewindDialog } from "./RewindDialog";
import type { RewindActions } from "@/lib/office/rewind-actions";
import { rewindError } from "@/lib/office/rewind";
import { canCopyInstruction } from "@/lib/office/conversation-fork";
import { useShortHandoff } from "./useShortHandoff";
import { MAX_STASH, loadStash, looksLikeResend, stashChoice, pushStash, removeStash, saveStash, type StashItem } from "@/lib/office/stash";
import { ResultInChat } from "./ResultInChat";
import { Markdown } from "@/components/Markdown";
import { useReplyActions } from "./ReplyActions";
import { AndroidButton } from "@/components/AndroidPreview";
import { androidContext } from "@/lib/android-preview";
import { composerEnter, type SendSetting } from "@/lib/office/composer-enter";
import { ComposerWorkspace, type OpenWorkspace } from "./ComposerWorkspace";
import { ChatComposer } from "./ChatComposer";
import { OlderRowsButton, useOlderRows } from "./useOlderRows";
import { BOSS_PREFIX, canCompact, canPlan, leadFree, MAX_AUTO_LOG, waitingForBoss } from "@/lib/office/engine";
import { inquiryState, openInquiries } from "@/lib/office/inquiries";
import { questionChanged, shownQuestionId } from "@/lib/office/ask-ui";
import { SteadyButton } from "./Steady";
import { ProviderQuestionCard } from "./ProviderQuestionCard";
import { DeclineNote } from "./DeclineNote";
import { LocalGoalPanel, type GoalReview } from "./LocalGoal";
import { goalCommand, type GoalAction } from "@/lib/office/local-goal";
import { IdleCompact } from "./IdleCompact";
import { failedRequest } from "@/lib/office/failed-request";
import { useOfficeT } from "@/lib/office/i18n";
import { RightPaneDivider } from "@/components/RightPaneDivider";
import { agentName, stampedName, knownAgent } from "@/lib/office/agents";
import { staffDisplayName } from "@/lib/office/job-name";
import type { OfficeTheme } from "@/lib/office/themes";
import { ConversationCopy } from "../ConversationCopy";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { WorktreeModulesStatus } from "../WorktreeModules";
import { WorktreeForm } from "./WorktreeForm";
import { canSeparate, needsFileCheck } from "@/lib/office/projects";
import { BranchActions } from "./BranchActions";
import { RepositorySelection } from "@/components/ProjectRepositories";
import { GitSteps } from "./GitSteps";
import { useChangeStatus } from "./useChangeStatus";
import { changeRequests, type ChangeSequence } from "@/lib/office/change-review";
import { repositoryCaption, type RelatedRepository } from "@/lib/project-repositories";
import { CommitHistory } from "./CommitHistory";
import { CommitDraft } from "./CommitDraft";
import { GitHubPanel } from "./GitHubPanel";
import type { ApplyBranch } from "@/lib/office/branch";
import { WorktreeHandoff } from "./WorktreeHandoff";
import { handoffPair, type HandoffAction } from "@/lib/office/handoff";
import { projectRoot } from "@/lib/project-preferences";
import type { WorktreeOptions } from "@/lib/worktree";
import type { AppSettings, Provider } from "@/lib/types";
import { AssignmentsPanel } from "./AssignmentsPanel";
import { RelatedThreads, type ThreadNavigation } from "./RelatedThreads";
import { captureFeedback } from "@/lib/office/capture-feedback";
import { AttachmentButton } from "./AttachmentButton";
import type { Attachment } from "@/lib/office/attachments";
import type { TurnPick } from "@/lib/office/turn-model";
import { modelLabel, type ModelChoice } from "@/lib/office/model-options";
import { historyDraft, providerQuote } from "@/lib/office/provider-quote";
import type { ChangeProvider } from "./ComposerProvider";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { useTurnModel, type KeepModel } from "./ModelPicker";
import { LiveAnswer } from "./LiveAnswer";
import { ProviderWork, WorkStatus } from "./WorkStatus";
import { WorkNotes } from "./WorkDetails";
import { ChatTimeline, followLatest } from "./ChatTimeline";
import { messageFiles } from "@/lib/office/message-files";
import { ImportedHistory } from "./ImportedHistory";
import { continuesImport } from "@/lib/office/native-import";
import { IncomingQuestion, QuestionShare } from "./QuestionShare";
import { questionParts } from "@/lib/office/question";
import { showToast } from "@/lib/toast";
import { ReviewPane, type ReviewMemo } from "./ReviewPane";
import type { ReviewRequest } from "@/lib/office/line-review";
import { editKey, pendingEdits, subscribeEdits } from "@/lib/office/file-edits";
import { openDiffInEditorWindow } from "@/lib/editor-window";
import { htmlSample, isHtmlDocument } from "@/lib/office/html-sample";
import { pickEditorFile, readReview, writeClipboardText, isTauri, largeChange, workspaceStatus } from "@/lib/tauri";
import { usePttTarget } from "./usePttTarget";
import { AskRecords } from "./AskRecords";
import { JobList } from "./JobList";

const card = (dark: boolean) =>
  dark
    ? "border border-white/10 bg-slate-900/85 text-slate-100"
    : "border border-slate-200/80 bg-white/95 text-slate-900";
const sub = (dark: boolean) => (dark ? "text-slate-400" : "text-slate-500");

/* ───────── 確認カードの中の小さな見本 ───────── */

function ApprovalPreview({ file, workspace }: { file: string; workspace: string | null }) {
  const { t } = useOfficeT();
  const [html, setHtml] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setHtml(null);
    setText(null);
    if (!workspace || (!isHtmlDocument(file) && !/\.(md|markdown|txt|csv|json|ya?ml)$/i.test(file))) return;
    void readReview({ workspace, file: file.replace(/^\.[\\/]/, ""), label: file, comparison: "document" })
      .then(({ modified }) => {
        if (!alive) return;
        if (isHtmlDocument(file)) setHtml(htmlSample(modified));
        else setText(modified.slice(0, 600));
      })
      .catch((err) => {
        if (alive) console.warn("確認用の見本を読み込めませんでした", err);
      });
    return () => {
      alive = false;
    };
  }, [file, workspace]);
  if (html !== null) {
    // 見本は動かさない（スクリプトを止める）。押せないようにして、縮めて上の部分だけ見せる
    return (
      <div className="relative mt-2 h-[132px] overflow-hidden rounded-lg border border-slate-200 bg-white">
        <iframe title={t("approval.view")} tabIndex={-1} sandbox="" referrerPolicy="no-referrer" srcDoc={html} className="pointer-events-none absolute left-0 top-0 origin-top-left border-0" style={{ width: 1200, height: 520, transform: "scale(0.255)" }} />
      </div>
    );
  }
  if (text !== null) {
    return <pre className="mt-2 max-h-[110px] overflow-hidden whitespace-pre-wrap rounded-lg bg-[var(--crew-canvas)] p-2 text-[12px] leading-snug">{text}</pre>;
  }
  return null;
}

/* ───────── 左下：社長からの指示 ───────── */

type QueueEdit = { queue: string[]; index: number; value: string };

// 担当の会話へ一時的に移動しても、編集中の文を保つ。別の依頼に差し戻し理由を引き継がない。
export function useDeskEdits(officeId?: string, approval?: OfficeRun["approval"]) {
  // 確認番号のない旧記録は、この確認が画面にある間だけ同じ依頼として扱う。
  const approvalKey = approval?.id || approval;
  const [queue, setQueue] = useState<{ officeId: string; editing: QueueEdit } | null>(null);
  const [reason, setReason] = useState<{ officeId: string; approvalKey: string | NonNullable<OfficeRun["approval"]>; open: boolean; text: string } | null>(null);
  const editing = queue && queue.officeId === officeId ? queue.editing : null;
  const rejection = reason && reason.officeId === officeId && reason.approvalKey === approvalKey ? reason : null;
  useEffect(() => {
    setQueue((prev) => prev?.officeId === officeId ? prev : null);
    // ほかの会話を見て戻ったときのために、理由は残す。出すのは同じ会話の同じ確認だけ。
    setReason((prev) => prev && prev.officeId === officeId && prev.approvalKey !== approvalKey ? null : prev);
  }, [officeId, approvalKey]);
  return {
    editing,
    setEditing: (next: QueueEdit | null) => setQueue(officeId && next ? { officeId, editing: next } : null),
    rejecting: rejection?.open ?? false,
    rejectText: rejection?.text ?? "",
    setRejecting: (open: boolean) => {
      if (officeId && approvalKey) setReason({ officeId, approvalKey, open, text: rejection?.text ?? "" });
    },
    setRejectText: (text: string) => {
      if (officeId && approvalKey) setReason({ officeId, approvalKey, open: true, text });
    },
  };
}

/** 送る前の確認に「はい」と答えた内容。答えた時の会話と文にだけ効く。 */
type Agreed = { officeId: string; text: string; turn: string; again?: boolean; folder?: string | null };

/** 会話ごとの、入力欄の文を書き始めたときに表示していた質問（部品を作り直しても残す。アプリを閉じると消える） */
const draftQuestions = new Map<string, string | null>();
/** 書き始めが分からない残った文の印（どの質問とも一致しないので、質問を表示していれば1回止める） */
const RESTORED_DRAFT = "\u0000restored";
/** 入力欄の外（担当の画面の GitHub の操作など）から会話の下書きを替えた：書き始めの記録を外し、次に入力欄を出したとき書き始めが分からない文として照合する */
export function draftChangedOutside(officeId: string) {
  // 質問への答えとして書き始めていたら、書き始めが分からない印に替える（戻ったときに質問が替わっていても・消えていても1回止める）
  if (draftQuestions.get(officeId)) draftQuestions.set(officeId, RESTORED_DRAFT);
  else draftQuestions.delete(officeId);
}

export function BossDesk({
  projectReview,
  active = true,
  edits,
  picked,
  setPicked,
  settings,
  office,
  run,
  theme,
  onSend,
  onAttach,
  onKeepModel, onProvider,
  canSteer,
  onSteer,
  onRevise,
  onContinueAfterClose,
  onPaused,
  onCancelFiles,
  onFork,
  onReturnReply,
  onShorten,
  onSide,
  rewind,
  text,
  setText: putText,
  ctrlEnter,
  onApprove,
  onCancelJob,
  onResendAsk,
  onDismissAsk,
  onPermission,
  onAnswerProvider,
  sharingStatus,
  onCompact,
  onGoal,
  stopping,
  onStop,
  stopKey,
  onPrepareAi,
  onOpenFile,
  onPickWorkspace,
  onOpenWorkspace,
  fill = false,
}: {
  office: Office;
  run: OfficeRun;
  theme: OfficeTheme;
  /** チャットの真ん中に広げて出す（2026-12-13 段3。false＝前の浮いた小窓） */
  fill?: boolean;
  active?: boolean;
  projectReview?: React.ReactNode;
  sharingStatus?: React.ReactNode;
  onCompact?: (expires?: number) => boolean;
  onGoal?: (change:GoalAction) => boolean;
  edits: ReturnType<typeof useDeskEdits>;
  /** 自動で進める度合いの切り替え */
  ctrlEnter?: SendSetting;
  text: string;
  setText: (value: string) => void;
  picked: ModelChoice | null;
  setPicked: (model: ModelChoice | null) => void;
  settings: AppSettings;
  onKeepModel?: KeepModel;
  onProvider?: ChangeProvider;
  onAttach?: (text: string, files: readonly Attachment[], pick?: TurnPick) => boolean;
  /** answerNotTaken＝表示していた質問への答えを受け付けなかった（理由は会話の記録に出ている。入力欄の文は残す） */
  /** questionMoved＝送る直前に、画面に出る前の質問に替わっていた（送らない） */
  onSend: (text: string, pick?: TurnPick, planning?: boolean) => boolean | "stale" | "modelChanged" | "authChanged" | "answerNotTaken" | "questionMoved";
  canSteer: boolean;
  onSteer: (text: string) => boolean;
  rewind?: RewindActions;
  onFork?: (messageId: string) => void;
  onReturnReply?: (messageId: string) => void;
  onShorten?: (replyId: string) => void;
  onSide?: (original: string, draft: string) => void;
  onRevise: (input: Extract<import("@/lib/office/types").OfficeInput, { t: "revise_queue" }>) => void;
  onContinueAfterClose?: () => boolean;
  onPaused?: (item: PausedRequest, send: boolean) => boolean;
  onCancelFiles?: (item: import("@/lib/office/waiting-files").WaitingFiles) => boolean;
  /** 表示している確認（approvalId）への OK・差し戻し */
  onApprove: (ok: boolean, comment: string, approvalId: string) => void;
  /** 仕事の一覧から、その仕事だけを取り消す（無ければ一覧を出さない） */
  onCancelJob?: (jobId: string) => void;
  /** 届いたか分からない答えを送り直す・渡していない記録を消す（無ければ記録の一覧を出さない） */
  onResendAsk?: (askId: string) => boolean;
  onDismissAsk?: (askId: string) => boolean;
  onPermission: (askId: string, allow: boolean, note?: string) => void;
  onAnswerProvider?: (askId: string, picks: import("@/lib/office/provider-question").ProviderPick[] | null) => void;
  stopping?: boolean;
  /** 止める。確かめるのは受け取る側。 */
  onStop: () => void;
  /** いま Esc でも止められるか */
  stopKey?: boolean;
  /** 設定の AI の欄を開く。 */
  onPrepareAi?: (provider?: Provider) => void;
  onOpenFile: (file: string, from?: "chat" | "review") => void;
  onPickWorkspace: () => void;
  onOpenWorkspace?: OpenWorkspace;
}) {
  // 入力欄の文を、この部品の操作（打つ・選んで入れる・声）で変えたか。画面の外から入った文（開き直して戻した下書きなど）と分ける
  const typed = useRef(false);
  const setText = (value: string) => {
    if (value !== text) typed.current = true;
    putText(value);
  };
  const { t, locale } = useOfficeT();
  const clock = useClock();
  /** 取りまとめ役の作業の見せ方（すべて／失敗だけ／出さない） */
  const [toolView, setToolView] = useState<ToolView>("errors");
  useEffect(() => setToolView(loadToolView()), []);
  const { editing, setEditing, rejecting, setRejecting, rejectText, setRejectText } = edits;
  const rejectButton = useRef<HTMLButtonElement>(null);
  const cancelReturn = useRef<OfficeRun["approval"]>(null);
  useEffect(() => {
    if (!rejecting && cancelReturn.current && run.approval === cancelReturn.current && active) {
      rejectButton.current?.focus({ preventScroll: true });
    }
    cancelReturn.current = null;
  }, [rejecting, run.approval, active]);
  /** 脇に置いた下書き（会社ごと） */
  const [stash, setStash] = useState<StashItem[]>([]);
  useEffect(() => setStash(loadStash(office.id)), [office.id]);
  const keepStash = (next: StashItem[]) => {
    if (!saveStash(office.id, next, undefined, stash)) {
      showToast(t("boss.stashSaveFailed"), "error");
      return false;
    }
    setStash(next);
    return true;
  };
  const logRef = useRef<HTMLDivElement | null>(null);
  // 別の保存へ移した古い行。さかのぼったときだけ、本体の行の前に足す。
  const older = useOlderRows(office.id, run.log, logRef);
  const shown = useMemo(() => older.rows.length ? [...older.rows, ...run.log] : run.log, [older.rows, run.log]);
  const filesByMessage = useMemo(() => messageFiles(shown, run.deliveries), [shown, run.deliveries]);
  const putAside = (current:StashItem[]) => {
    const next=pushStash(current,text,Date.now(),picked);
    if(text.trim()&&next===current) {
      showToast(t(current.length>=MAX_STASH?"boss.stashFull":"boss.stashPrivate"),"error");
      return false;
    }
    return keepStash(next);
  };
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const draftNow = useRef(text);
  draftNow.current = text;
  // 道具の画面からの文は、書きかけが無いときだけ入れる。送るのは本人。
  const insertFromScreen = (value: string) => {
    if (draftNow.current.trim()) return false;
    setText(value);
    return true;
  };
  const quote = useQuoteSelection(logRef);
  const lead = office.staff.find((s) => s.lead) ?? office.staff[0];
  const assigned = knownAgent(lead?.provider);
  useComposerFocus(boxRef, office.id);
  const history = usePromptHistory({ box: boxRef, run, value: text, setValue: setText });
  const references = useComposerReferences({ box: boxRef, office, staff: lead, value: text, setValue: setText });
  const compact = useShortHandoff(office, run, locale, active && !!onShorten, settings.handoffHint);
  const willQueue = !!lead && !leadFree(run, lead.id);
  const [, refreshChoice] = useState(0);
  const modelControl = useTurnModel(office, run, settings, lead, picked);
  const { choice, pick } = modelControl;
  const replyLinks = useReplyActions({ office, id: lead?.id, provider: lead?.provider,
    here: !modelControl.place.name, box: boxRef, set: setText, max: 16_000 });
  const modelRef = useRef<HTMLButtonElement>(null);
  const [goalEdit,setGoalEdit]=useState<GoalReview|null>(null);
  const review=goalEdit?.officeId===office.id?goalEdit:null;
  const commands = useComposerCommands({
    text, box: boxRef,
    skills: { workspace: office.workspace, provider: lead?.provider, enabled: settings.showSkillsInSlashMenu !== false && !modelControl.place.name,
      disabled: references.disabled, key: JSON.stringify([office.id, office.folderVisit, lead?.id]), select: setText },
    model: choice ? (body) => {
      setText(body);
      modelRef.current?.click();
    } : undefined,
    side: onSide ? (body) => {
      if (body && !canCopyInstruction(body)) return showToast(t("fork.long"), "error");
      onSide(text, body);
    } : undefined,
    goal:(body)=>{
      const cmd=goalCommand(body);
      if (cmd==="pause" && run.localGoal?.status==="active" && run.busy) {
        onStop();
        return;
      }
      if (!run.localGoal && cmd!=="set" && cmd!=="show") return showToast(t("goal.hold"),"error");
      if (run.localGoal && cmd==="set") return showToast(t("goal.keep"),"error");
      setGoalEdit({officeId:office.id,draft:text,body,target:requestTarget(office)});
    },
    compact: onCompact && canCompact(run,office) && settings.authMode==="subscription" ? (body) => {
      void askUser(t("compact.confirm")).then(yes=>{
        if (!yes || live.current.officeId!==office.id || live.current.text!==text) return;
        if (onCompact()) setText(body);
        else showToast(t("compact.notReady"),"error");
      }).catch(error=>{
        console.warn("会話の短縮を開始できませんでした",error);
        showToast(t("compact.notReady"),"error");
      });
    } : undefined,
    clear: rewind?.ready ? (body) => {
      void askUser(t("command.confirm")).then(async (yes) => {
        const now = live.current;
        if (!yes || now.officeId !== office.id || now.text !== text || !now.rewind) return;
        await now.rewind.fresh(text);
        setText(body);
        showToast(t("command.started"));
      }).catch((error) => showToast(t(rewindError(error)), "error"));
    } : undefined,
  });
  const until = choice?.until;
  useEffect(() => {
    if (!until) return;
    const timer = setTimeout(() => refreshChoice((n) => n + 1), Math.max(1, until - Date.now() + 5));
    return () => clearTimeout(timer);
  }, [until]);
  const openQuestion = run.log.some((m) => m.kind === "question" && !m.answered);
  const waiting = waitingForBoss(run);
  /** 失敗の行のボタンは、その後に新しいやり取りが無い間だけ出す。 */
  const lastTurn = run.log.findLastIndex((m) => m.kind !== "system");

  const restoreText = (value: string) => {
    if (text.length) return showToast(t("fork.keep"), "error");
    if (!canCopyInstruction(value)) return showToast(t("fork.long"), "error");
    setText(value);
    boxRef.current?.focus();
  };

  const [rewinding, setRewinding] = useState<{ base: OfficeRun; id: string | null } | null>(null);
  const openRewind = (id: string | null) => {
    if (id !== null && text.length) return showToast(t("fork.keep"), "error");
    setRewinding({ base: run, id });
  };
  /** 送る前の確かめ（手で送るときと、押して話すで共通）。"again" は、続けて同じ依頼を送ろうとしている */
  // 入力欄の文を書き始めたときに表示していた質問（null＝質問を表示していなかった。undefined＝入力欄が空）。
  // 送る・添付して送るときに、表示している質問が替わっていたら（自動の答えで次の質問に進んだ・質問が現れた・消えた）、
  // 1回だけ送らずに、いまの質問を名前で知らせる。前の質問への答えのつもりの文を、黙って別の質問の答え・新しい指示にしない
  // 書き始めの記録は会話ごとに覚えておく（別の会話へ移って戻ったとき＝部品を作り直したときも、前の記録で照合する）。
  // 記録の無い残った文（アプリを開き直して戻した下書きなど）は、質問を表示していれば書き始めが分からないものとして1回止める
  const shownQ = shownQuestionId(run);
  const wroteFor = useRef<string | null | undefined>(undefined);
  const mounted = useRef(false);
  const lastText = useRef(text);
  useEffect(() => {
    const remember = (value: string | null | undefined) => {
      wroteFor.current = value;
      if (value === undefined) draftQuestions.delete(office.id);
      else draftQuestions.set(office.id, value);
    };
    if (!mounted.current) {
      mounted.current = true;
      if (text.trim()) return remember(draftQuestions.has(office.id) ? draftQuestions.get(office.id) : shownQ ? RESTORED_DRAFT : null);
    }
    const byDesk = typed.current;
    typed.current = false;
    const outside = !byDesk && text !== lastText.current;
    lastText.current = text;
    if (!text.trim()) remember(undefined);
    // 画面の外から入った文は、書き始めが分からないものとして扱う（質問を表示していれば1回止める）。
    // 書きかけの文に外から足したとき（GitHub の画面から指示を足したなど）も同じ
    else if (wroteFor.current === undefined) remember(byDesk ? shownQ ?? null : shownQ ? RESTORED_DRAFT : null);
    else if (outside && shownQ) remember(RESTORED_DRAFT);
  }, [text, shownQ, office.id]);
  /** 替わっていたら、知らせる文を返す（次に押したときは、いま表示している質問として送る） */
  const questionMoved = (): string | null => {
    if (!questionChanged(wroteFor.current, shownQ)) return null;
    wroteFor.current = shownQ ?? null;
    draftQuestions.set(office.id, wroteFor.current);
    const asked = shownQ ? run.asks?.find((a) => a.id === shownQ)?.text ?? "" : "";
    const question = asked.length > 60 ? asked.slice(0, 60) + "…" : asked;
    return shownQ ? t("boss.questionChangedTo", { question }) : t("boss.questionGone");
  };
  const checkSend = (v: string): boolean | "again" => {
    const refuse = (message: string) => { showToast(message, "error"); return false; };
    if (needsFileCheck(run)) return refuse(t("rewind.uncertain"));
    if (modelControl.place.block) return refuse(t(`codexPlace.blocked.${modelControl.place.block}`));
    if (modelControl.blocked) return refuse(t(picked && !choice ? "limit.modelChanged"
      : modelControl.place.name && modelControl.catalog.loading ? "model.loadingWsl" : "model.unavailable"));
    // 取りまとめ役が動いている間に、直前と同じ依頼をもう一度送ろうとしたら確かめる（二重に頼まない）
    const lastBoss = [...run.log].reverse().find((m) => m.kind === "boss") ?? null;
    return looksLikeResend(v, lastBoss, run.busy, Date.now()) ? "again" : true;
  };
  /** 指示を渡す。受け取られたときだけ true（受け取られなければ理由を出す） */
  const give = (v: string, planning = false) => {
    // 計画として送るときも同じく照合する（前の質問への答えのつもりの文を、計画の指示として送らない）
    const moved = questionMoved();
    if (moved) {
      showToast(moved, "error");
      return false;
    }
    const result = onSend(v, pick, planning);
    if (result !== true) {
      showToast(t(result === "authChanged" ? "limit.authChanged" : result === "modelChanged" ? "limit.modelChanged" : result === "stale" ? "limit.stale"
        : result === "answerNotTaken" ? "boss.answerNotTaken" : result === "questionMoved" ? "boss.questionShifted" : "boss.queueFull"), "error");
      return false;
    }
    setPicked(null);
    followLatest(logRef.current);
    return true;
  };
  const canAdd = willQueue && canSteer && !commands.active && !picked && !stopping;
  // 「いま追加」を連打しても、送信中だけ「返信後」にすり替えない。
  const adding = willQueue && !canSteer && settings.followUpBehavior === "steer" && !commands.active && !picked
    && run.log.some(m => m.steering === "sending" && !m.staffId);
  const addFirst = canAdd && settings.followUpBehavior === "steer";
  const leadRun = lead && run.staff[lead.id];
  const turn = JSON.stringify([office.workspace,office.folderVisit,lead?.id,lead?.provider,leadRun?.turnAt,leadRun?.steerTurn]);
  const send = (now = addFirst, record = false, agreed?: Agreed) => {
    // 確認の答えを待つ間に会話や文が変わっていたら、前の答えでは送らない。
    if (agreed && (agreed.officeId !== office.id || agreed.text !== text)) return;
    if (adding && !record) return;
    if (now && (!canAdd || (agreed && agreed.turn !== turn))) return showToast(t("steer.changed"), "error");
    const ask = (body: string, yes: Partial<Agreed>) => void askUser(body).then((ok) => {
      if (ok) live.current.send(now, record, { officeId: office.id, text, turn, ...agreed, ...yes });
    });
    if (stopping) return;
    if (commands.intercept()) return;
    if (!assigned) return showToast(t("staff.choose"), "error");
    const v = text.trim();
    if (!v || !office.workspace) return;
    if (record && !canCopyInstruction(v)) return showToast(t("fork.long"), "error");
    // 追送・ファイルの状態を記録して送るときも、書き始めの質問と照合する（通常の送信は give でも照合する）
    const moved = questionMoved();
    if (moved) return showToast(moved, "error");
    const check = checkSend(v);
    if (!check) return;
    if (check === "again" && !agreed?.again) return ask(t("boss.resendConfirm"), { again: true });
    if (now) {
      if (!onSteer(v)) return showToast(t("steer.changed"), "error");
    } else {
      if (record) {
        if (!rewind?.ready) return;
        if (agreed?.folder !== office.workspace) return ask(t("rewind.confirm", { folder: office.workspace }), { folder: office.workspace });
        void rewind.record(v, pick).then(() => {
          followLatest(logRef.current);
          setPicked(null);
          setText("");
        }, (error) => showToast(t(rewindError(error)), "error"));
        return;
      }
      if (!give(v)) return;
    }
    followLatest(logRef.current);
    setText("");
  };
  const live = useRef<{ officeId: string; workspace: string | null; text: string; rewind: typeof rewind; send: (now: boolean, record: boolean, agreed: Agreed) => void }>({ officeId: office.id, workspace: office.workspace, text, rewind, send });
  useEffect(() => { live.current = { officeId: office.id, workspace: office.workspace, text, rewind, send }; });
  const pttFrame = usePttTarget({
    // 表示している質問も含める：話している間に質問が替わったら、替わる前のつもりの言葉を新しい質問へ送らない（送らずにクリップボードへ残す）
    mark: JSON.stringify([office.id, office.workspace, office.folderVisit, lead?.id, lead?.provider, shownQ ?? null]),
    name: agentName(office, lead),
    ready: !!office.workspace,
    insertOnly: !!stopping || !assigned || modelControl.blocked || needsFileCheck(run),
    text, setText,
    // 続けて同じ依頼になるときは送らず、入力欄に入れる。送信を押せば確かめる。
    send: (words) => !stopping && assigned && checkSend(words) === true && give(words),
  });
  const placeholder = !lead
    ? ""
    : run.approval
      ? t("boss.placeholder.approval")
      : openQuestion
        ? t("boss.placeholder.question")
        : willQueue
          ? t("boss.placeholder.busy", { lead: agentName(office, lead) })
          : run.log.length > 0
            ? t("boss.placeholder.next")
            : t("boss.placeholder.idle");

  return (
    <section
      className={fill
        ? "flex h-full w-full min-w-0 flex-col overflow-x-hidden overflow-y-auto bg-white text-slate-900"
        : `pointer-events-auto flex max-h-full w-[380px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl ${card(theme.dark)} ${waiting > 0 ? "ring-2 ring-amber-400" : ""}`}
      aria-label={t("boss.title")}
      ref={pttFrame}
      data-ptt-id="office"
    >
      <HeaderItems>
        <ChatHint text={t("work.viewLabel") + " · " + t(`work.view.${toolView}`)}>
        <label className="crew-icon-button crew-select">
          <ListFilter size={16} aria-hidden />
          <select
            value={toolView}
            onChange={(e) => {
              const v = e.target.value as ToolView;
              setToolView(v);
              saveToolView(v);
            }}
            aria-label={t("work.viewLabel")}
          >
            {TOOL_VIEWS.map((v) => <option key={v} value={v}>{t(`work.view.${v}`)}</option>)}
          </select>
        </label>
        </ChatHint>
        {waiting > 0 ? <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-amber-100 px-1.5 text-[12px] font-bold text-amber-900">{waiting}</span> : null}
      </HeaderItems>
      <ChatTimeline log={logRef} threadKey={JSON.stringify(["chat", office.id, office.workspace])}
        pending={!!run.approval || !!run.permissions.length} className="min-h-14"
        mine={run.log.findLast((m) => m.kind === "boss")?.id} last={run.log.findLast((m) => !m.workOnly)?.id}>
        {run.importedChat && <ImportedHistory chat={run.importedChat} connected={!!lead && continuesImport(office, run, lead)} />}
        {!office.workspace ? (
          <div className="rounded-xl bg-amber-50 p-3 text-[13px] text-amber-900">
            <p>{t("boss.noWorkspace")}</p>
            <button type="button" onClick={onPickWorkspace} className="mt-2 rounded-lg bg-indigo-500 px-3 py-1.5 text-[13px] font-bold text-white">
              {t("boss.pickWorkspace")}
            </button>
          </div>
        ) : !run.importedChat && run.log.length === 0 && lead && assigned ? (
          <div className={`text-[13px] leading-relaxed ${sub(theme.dark)}`}>
            <p><AgentIcon provider={lead.provider} />{t("boss.empty", { lead: agentName(office, lead) })}</p>
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-semibold">{t("boss.examples")}</summary>
            <div className="mt-1.5 flex flex-col gap-1.5">
              {(["boss.example1", "boss.example2", "boss.example3"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setText(t(k));
                    boxRef.current?.focus();
                  }}
                  className={`rounded-lg px-3 py-1.5 text-left text-[12.5px] ${theme.dark ? "bg-white/5 text-slate-200 hover:bg-white/10" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
                >
                  {t(k)}
                </button>
              ))}
            </div>
            </details>
          </div>
        ) : null}

        <OlderRowsButton older={older} view={logRef} />
        {shown.map((m, index) => {
          // 古い行は負の番号。やり直し・返事の受け渡しは、本体に残っている行だけで行う（移し終えた older.moved 行からは、やり直せない）。
          const at = index - older.rows.length;
          const question = m.kind === "question" ? questionParts(m.text) : null;
          const failed = m.work?.tools.filter((x) => x.error).length ?? 0;
          if (m.workOnly && m.work && toolView === "none" && !failed) return null;
          const omitted = m.work ? (m.work.total ?? m.work.tools.length) - m.work.tools.length : 0;
          const who = m.staffId ? office.staff.find((s) => s.id === m.staffId) : null;
          if (m.kind === "boss") {
            return (
              <div key={m.id} data-timeline-row={m.id} className="flex flex-col items-end">
                {m.steering && who && <span className="text-xs">{t("perm.alternativeTo", { name: agentName(office, who) })}</span>}
                <UserMessage>{m.text}</UserMessage>
                {m.steering && <div role="status" className={m.steering === "unknown" ? "text-xs text-red-600" : "text-xs"}>
                  {t(m.steering === "sending" ? "steer.sending" : m.steering === "unknown" ? "steer.unknown"
                    : m.steerTiming === "now" ? "steer.sentNow" : m.steerTiming === "next" ? "steer.sentNext" : "steer.sent")}
                  {m.steering === "unknown" && (!m.staffId || who?.lead) && !text && <button type="button" className="ml-2 underline" onClick={() => setText(m.text)}>{t("steer.restore")}</button>}
                </div>}
                <div className="unicrew-message-tools flex flex-wrap items-center justify-end gap-2 text-xs">
                  {m.instruction === true && <button type="button" className="underline" onClick={() => restoreText(m.text)}>
                    {t("fork.edit")}
                  </button>}
                  {at >= older.moved && m.instruction === true && rewind && !m.steering && <>
                    <button type="button" className="underline disabled:opacity-50"
                      disabled={!rewind.ready || !canCopyInstruction(m.text)}
                      title={!canCopyInstruction(m.text) ? t("fork.long") : rewind.ready ? undefined : t("rewind.busy")}
                      onClick={() => openRewind(m.id)}>{t("rewind.open")}</button>
                    {m.filePoint && <span>{t("rewind.recorded")}</span>}
                  </>}
                  <MessageCopyButton text={m.text} />
                  <time>{clock.message(m.at)}</time>
                </div>
              </div>
            );
          }
          if (m.kind === "system") {
            const failure = at > lastTurn ? m.failure : undefined;
            const prepare = failure === "login" || failure === "missing";
            const otherModel = !prepare && failure !== "network" && modelControl.enabled && choice;
            const again = failure && !prepare ? failedRequest(run, at) : null;
            return (
              <div key={m.id} data-timeline-row={m.id} data-chat-searchable="" className={`whitespace-pre-wrap rounded-lg px-3 py-2 text-[12px] ${theme.dark ? "bg-white/5 text-slate-300" : "bg-slate-100 text-slate-600"}`}>
                {m.text}
                {typeof m.rewindDraft === "string" && <button type="button" className="mt-1 block underline"
                  onClick={() => restoreText(m.rewindDraft ?? "")}>{t("rewind.draft")}</button>}
                {m.mergedReply && m.handoffDraft && <blockquote className="mt-2 max-h-36 overflow-y-auto break-words border-l-2 pl-2" data-returned-reply="">{m.handoffDraft}</blockquote>}
                {typeof m.handoffDraft === "string" && <button type="button" className="mt-1 block underline"
                  onClick={() => restoreText(m.handoffDraft ?? "")}>{t("fork.draft")}</button>}
                {at >= 0 && m.forkHistory && lead && <button type="button" data-fork-history="" className="mt-1 block underline"
                  onClick={() => {
                    if (draftNow.current && draftNow.current !== m.handoffDraft) return showToast(t("fork.keep"), "error");
                    const position = run.log.indexOf(m);
                    const batch = position > 0 && historyDraft(office,run,lead,null,locale,position);
                    if (!batch) return showToast(t("model.historyNone"), "error");
                    setText(batch + "\n\n");
                    boxRef.current?.focus();
                  }}>{t("fork.moreHistory")}</button>}
                {failure && (prepare || otherModel || again) && <div data-failure={failure} className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  {prepare ? <>
                    {onPrepareAi && <button type="button" className="font-semibold underline" onClick={() => onPrepareAi(lead?.provider)}>{t("failure.settings")}</button>}
                    <span>{t("failure.prepare")}</span>
                  </> : <>
                    {otherModel && <button type="button" className="font-semibold underline"
                      onClick={() => modelRef.current?.click()}>{t("failure.model")}</button>}
                    {again && <button type="button" className="font-semibold underline" onClick={() => restoreText(again)}>{t("failure.resend")}</button>}
                  </>}
                </div>}
              </div>
            );
          }
          return (
            <div key={m.id} data-timeline-row={m.id} className="flex gap-2">
              <div className="min-w-0 flex-1">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium">
                  <span className={sub(theme.dark)}><AgentIcon provider={m.agent?.provider ?? who?.provider} />{m.agent ? stampedName(m.agent) : agentName(office, who)}</span>
                  {m.kind === "question" ? <span className="rounded-full bg-amber-400 px-2 py-px text-[12px] text-amber-950">{t("boss.question")}</span> : null}
                  {m.stopped && <span data-stopped="" className={`font-normal ${sub(theme.dark)}`}>{t("work.stopped")}</span>}
                </div>
                {m.work && toolView !== "none" ? (
                  <details open={toolView === "all"} className={`mb-1 text-[12px] ${sub(theme.dark)}`}>
                    <summary className="cursor-pointer select-none">{t("work.summary", { time: formatWorkTime(m.work.ms, locale), n: m.work.total ?? m.work.tools.length })}</summary>
                    <ul className="mt-1 space-y-0.5 pl-3">
                      {m.work.tools.map((x, i) => (
                        <li key={i} className={`break-words ${x.error ? "text-red-700" : ""}`}>{x.error ? `${t("work.failedMark")} ` : "・"}{x.text}</li>
                      ))}
                    </ul>
                  </details>
                ) : null}
                {m.work && toolView !== "all" && m.work.tools.some((x) => x.error) ? (
                  <div className="mb-1 break-words rounded-md bg-red-50 px-2 py-1 text-[12px] text-red-800">
                    {t("work.failed", { list: m.work.tools.filter((x) => x.error).map((x) => x.text).join(" / ") })}
                  </div>
                ) : null}
                <WorkNotes details={m.work?.details} notes={toolView !== "none"} />
                {m.work && omitted > 0 && (toolView !== "none" || (m.work.failures ?? failed) > failed) ? (
                  <p className="text-xs">{t("work.omitted", { n: omitted, errors: (m.work.failures ?? failed) - failed })}</p>
                ) : null}
                {m.workOnly && m.work ? null : <div
                  data-quote-text=""
                  data-agent-body=""
                  className="office-md"
                >
                  {m.publication ? <ResultInChat publication={m.publication} text={m.text} format={settings}
                      place={lead && { staffId: lead.id, insert: insertFromScreen }} />
                    : <Markdown openFiles actions={!question} format={settings} components={replyLinks}>{question?.body ?? m.text}</Markdown>}
                  {filesByMessage.has(m.id) && <div className="mt-2 flex flex-wrap gap-1.5">
                    {filesByMessage.get(m.id)?.map(({ artifact }) => (
                      <button type="button" key={artifact.target} title={artifact.target}
                        onClick={() => onOpenFile(artifact.target)}
                        className="inline-flex max-w-full items-center gap-1 rounded-full border border-indigo-300 bg-white px-3 py-1 text-xs text-indigo-800 hover:bg-indigo-50">
                        <Eye aria-hidden="true" size={14} className="shrink-0" />
                        <span className="truncate">{artifact.name}</span>
                      </button>
                    ))}
                  </div>}
                  {question?.reason ? <p className="mt-2 text-[12px]"><strong>{t("boss.why")}</strong> {question.reason}</p> : null}
                  {question && !m.answered && settings.questionTools === true && settings.conversationTools === true &&
                    !run.approval && !run.permissions.length && <QuestionShare office={office} question={m}
                      disabled={!!text.trim()} insert={(answer) => { setText(answer); boxRef.current?.focus(); }} />}
                  {question && !m.answered && question.choices.length > 0 ? (
                    <details open className="mt-2">
                      <summary className="cursor-pointer font-medium">{t("boss.pick")}</summary>
                      {question.choices.map((choice) => (
                        <button key={choice} type="button" disabled={!!text.trim() || choice.length > 4000}
                          onClick={() => { setText(choice); boxRef.current?.focus(); }}
                          className="mt-1 block w-full rounded-lg border border-amber-400/60 px-2 py-1 text-left disabled:opacity-50">
                          {choice}
                        </button>
                      ))}
                      <button type="button" className="mt-1 underline" onClick={() => boxRef.current?.focus()}>{t("boss.other")}</button>
                    </details>
                  ) : null}
                </div>}
                <div className={`${m.kind === "lead" ? "unicrew-message-tools" : ""} mt-0.5 text-xs ${sub(theme.dark)}`}>
                  {m.kind === "question" && m.answered ? `${t("boss.answered")}・` : ""}
                  <time>{clock.message(m.at)}</time>
                  {m.kind === "lead" && !m.workOnly && <MessageCopyButton text={m.text} />}
                  {settings.readAloud === true && m.kind === "lead" && !m.workOnly && m.text.trim() && <ReadReplyButton id={m.id} />}
                  {m.kind === "lead" && !m.workOnly && !m.stopped && m.text.trim() && <button type="button"
                    className="ml-2 underline disabled:no-underline disabled:opacity-60"
                    disabled={!onFork} title={onFork ? undefined : t("fork.unavailable")}
                    onClick={() => onFork?.(m.id)}>{t("fork.action")}</button>}
                  {at >= 0 && onReturnReply && m.kind === "lead" && m.staffId === lead?.id && !m.publication && !m.manualAttachment &&
                    !m.stopped && !m.workOnly && m.text.trim() && !run.log.slice(at + 1).some(row => row.id === office.id + ".origin") &&
                    <button type="button" className="ml-2 underline" data-return-reply="" onClick={() => onReturnReply(m.id)}>
                      {t("pair.returnReply")}
                    </button>}
                </div>
              </div>
            </div>
          );
        })}

        {sharingStatus}
        {run.permissions.map((p) => {
          const who = office.staff.find((s) => s.id === p.staffId);
          if (p.questions) return <ProviderQuestionCard key={p.id} name={staffDisplayName(office, run, who, locale)} questions={p.questions}
            onAnswer={picks=>onAnswerProvider?.(p.id,picks)} stopping={stopping||!onAnswerProvider} onStop={onStop} />;
          return (
            <div key={p.id} className="crew-decision" data-decision="permission" role="group" aria-label={t("perm.title", { name: staffDisplayName(office, run, who, locale) })}>
              <div className="text-[12.5px] font-bold"><AgentIcon provider={who?.provider} />{t("perm.title", { name: staffDisplayName(office, run, who, locale) })}</div>
              <p className="unipilot-scroll mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[12.5px]">{p.text}</p>
              <DeclineNote disabled={!!stopping} name={staffDisplayName(office, run, who, locale)} onStop={onStop}
                available={!!who && !!run.staff[who.id]?.started && !run.staff[who.id]?.planning &&
                  !run.staff[who.id]?.compaction && (who.provider === "claude" ||
                    (who.provider === "codex" && !!run.staff[who.id]?.steerTurn && p.requestId.startsWith("codex.")))}
                onDecision={(allow, note) => onPermission(p.id, allow, note)} />
            </div>
          );
        })}

        {run.approval
          ? (() => {
              const ap = run.approval;
              const who = office.staff.find((s) => s.id === ap.staffId);
              return (
                <div className="crew-decision" data-decision="approval" role="group" aria-label={t("approval.from", { name: staffDisplayName(office, run, who, locale) })}>
                  <div className="flex items-center gap-2 text-[12px] text-[var(--crew-muted)]">
                    <span className="flex-1"><AgentIcon provider={who?.provider} />{t("approval.from", { name: staffDisplayName(office, run, who, locale) })}</span>
                    <span>{clock.message(ap.at)}</span>
                  </div>
                  <div className="mt-1.5 text-[15px] font-extrabold">{ap.title}</div>
                  {ap.body ? <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px]">{ap.body}</p> : null}
                  {ap.file ? <ApprovalPreview file={ap.file} workspace={office.workspace} /> : null}
                  {rejecting ? (
                    <div className="mt-2">
                      <textarea
                        value={rejectText}
                        onChange={(e) => setRejectText(e.target.value)}
                        aria-label={t("approval.rejectPlaceholder")}
                        placeholder={t("approval.rejectPlaceholder")}
                        rows={3}
                        autoFocus
                        className="w-full resize-none rounded-lg border border-[var(--crew-muted)] bg-[var(--crew-canvas)] p-2 text-[13px] placeholder:text-[var(--crew-muted)]"
                      />
                      <div className="mt-1.5 flex flex-wrap gap-2">
                        <SteadyButton disabled={!rejectText.trim()} onPress={() => onApprove(false, rejectText, ap.id)} className="crew-decision-primary">
                          {t("approval.rejectSend")}
                        </SteadyButton>
                        <button type="button" onClick={() => {
                          cancelReturn.current = ap;
                          setRejecting(false);
                        }} className="crew-decision-secondary">
                          {t("approval.cancel")}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {ap.file ? (
                        <button type="button" onClick={() => onOpenFile(ap.file!, "review")} className="crew-decision-preview">
                          <Eye size={14} aria-hidden="true" />
                          {t("approval.view")}
                        </button>
                      ) : null}
                      <SteadyButton onPress={() => onApprove(true, "", ap.id)} className="crew-decision-primary">
                        <Check size={14} aria-hidden="true" />
                        {t("approval.ok")}
                      </SteadyButton>
                      <button type="button" ref={rejectButton} onClick={() => setRejecting(true)} className="crew-decision-secondary">
                        <Undo2 size={14} aria-hidden="true" />
                        {t("approval.reject")}
                      </button>
                    </div>
                  )}
                </div>
              );
            })()
          : null}

        {onResendAsk && onDismissAsk ? <AskRecords office={office} run={run} onResend={onResendAsk} onDismiss={onDismissAsk} /> : null}
        {onCancelJob ? <JobList office={office} run={run} onCancel={onCancelJob} /> : null}
        <ProviderWork run={run} stop={onStop} />
        {run.busy && lead ? (
          <div className="min-w-0">
            <div className={`flex items-center gap-2 text-[12px] ${sub(theme.dark)}`}>
              <span className="office-dots office-dots--muted" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <WorkStatus office={office} run={run} lead={lead} />
            </div>
            <LiveAnswer conversation={office.id} member={lead.id} state={run.staff[lead.id]} settings={settings} />
          </div>
        ) : null}
      </ChatTimeline>

      <footer className="unicrew-chat-footer relative flex min-h-0 flex-col">
        {/* 背が低いときは退避や作業場所の欄だけをスクロールさせ、入力と送信を残す。 */}
        {!assigned && <p role="alert" className="text-xs text-amber-800">{t("staff.choose")}</p>}
        <div data-composer-extras className="min-h-10 overflow-y-auto empty:min-h-0">
        {stash.length > 0 ? (
          <div className="mb-2" aria-label={t("boss.stashTitle")}>
            <div className={`mb-1 text-[11.5px] font-bold ${sub(theme.dark)}`}>{t("boss.stashTitle")}</div>
            <ul className="flex flex-wrap gap-1.5">
              {stash.map((s) => (
                <li key={s.id} className={`flex max-w-full items-center rounded-full border text-[12px] ${theme.dark ? "border-white/15 bg-white/5" : "border-slate-200 bg-slate-50"}`}>
                  <button
                    type="button"
                    title={s.model ? modelLabel(stashChoice(s)!) + " · " + s.text : s.text}
                    onClick={() => {
                      // 戻す：いま書いている文があれば、入れ替えに脇へ置く
                      if (!putAside(removeStash(stash, s.id))) return;
                      setPicked(stashChoice(s));
                      setText(s.text);
                      boxRef.current?.focus();
                    }}
                    className="min-w-0 truncate py-0.5 pl-2.5 pr-1 text-left"
                  >
                    {s.model && <span className="mr-1">{modelLabel(stashChoice(s)!)}</span>}
                    {t("boss.stashRestore", { text: s.text.replace(/\s+/g, " ").slice(0, 24) })}
                  </button>
                  <button type="button" onClick={() => keepStash(removeStash(stash, s.id))} aria-label={t("boss.stashDelete")} title={t("boss.stashDelete")} className="rounded-full p-1 opacity-60 hover:opacity-100">
                    <X size={12} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {quote.value && <button type="button" className="mb-1 text-xs font-bold text-indigo-600"
          onMouseDown={(e) => e.preventDefault()} onClick={() => {
          if (!quote.current()) return;
          if (!canCopyInstruction(quote.value) || commandInput(text)) return showToast(t("pair.noQuote"), "error");
          const next = [text, quote.value.split("\n").map((s) => "> " + s).join("\n")].filter(Boolean).join("\n") + "\n";
          if (next.length > 4000) return showToast(t("boss.draftFull"), "error");
          setText(next);
          logRef.current?.ownerDocument.getSelection()?.removeAllRanges();
          boxRef.current?.focus();
        }}>{t("boss.quote")}</button>}
        {editing && <div className="mb-2 space-y-1 text-xs">
          <textarea aria-label={t("queue.edit")} className="w-full rounded-lg border p-2 text-slate-900" rows={3}
            maxLength={4000} value={editing.value} onChange={(e) => setEditing({ ...editing, value: e.target.value })} />
          {editing.queue !== run.pending ? <p role="alert">{t("queue.changed")}</p> :
            commandInput(editing.value) ? <p role="alert">{t("command.queue")}</p> :
            <button type="button" className="mr-3 underline" disabled={!editing.value.trim()} onClick={() => {
              onRevise({ t: "revise_queue", change: "edit", queue: editing.queue, index: editing.index, text: editing.value, at: Date.now() });
              setEditing(null);
            }}>{t("queue.apply")}</button>}
          <button type="button" className="underline" onClick={() => setEditing(null)}>{t("setup.cancel")}</button>
        </div>}
        {run.waitingFiles && onCancelFiles && <div data-file-wait={run.waitingFiles.state}
          className="mb-2 grid gap-1 rounded-lg border border-[var(--crew-line)] p-2 text-xs">
          <p role="status">{t(run.waitingFiles.state === "queued" ? "attach.inQueue" : "attach.reselect",
            {n:run.waitingFiles.count, ahead:run.waitingFiles.before})}</p>
          <bdi className="max-h-16 overflow-auto whitespace-pre-wrap break-words">{run.waitingFiles.text}</bdi>
          <div className="flex flex-wrap gap-3 underline">
            {run.waitingFiles.state === "reselect" && <button type="button" data-file-restore="" disabled={!!text}
              className="disabled:opacity-50" onClick={() => {
                const item=run.waitingFiles;
                if (text || !item || !onCancelFiles(item)) return showToast(t("queue.changed"),"error");
                setText(item.text);
                boxRef.current?.focus();
              }}>{t("attach.restoreText")}</button>}
            <button type="button" data-file-cancel="" onClick={() => {
              const item=run.waitingFiles;
              if (!item || !onCancelFiles(item)) return showToast(t("queue.changed"),"error");
            }}>{t("attach.cancelWait")}</button>
          </div>
        </div>}
        {onContinueAfterClose && run.continuation && run.interruption && !stopping && assigned && !picked &&
          !modelControl.blocked && !modelControl.place.block && settings.authMode === "subscription" && mayContinue(office, run) &&
          <div data-resume-interrupted="" className="mb-2 rounded-lg border border-[var(--crew-line)] px-3 py-2 text-xs">
            <p>{t("restart.explain")}</p>
            <button type="button" className="mt-1 py-1 font-semibold underline" onClick={() => {
              if (checkSend(t("restart.request")) !== true) return;
              if (!onContinueAfterClose()) return showToast(t("restart.changed"), "error");
              followLatest(logRef.current);
            }}>{t("restart.continue")}</button>
          </div>}
        {!!run.pausedRequests?.length && onPaused && <details data-paused-requests="" className="mb-2 max-h-44 overflow-auto rounded-lg border border-[var(--crew-line)] px-2 py-1 text-xs">
          <summary className="cursor-pointer">{t("queue.paused", {n:run.pausedRequests.length})}</summary>
          <ol className="divide-y divide-[var(--crew-line)]">
            {run.pausedRequests.map((item,index) => {
              const allowed = !stopping && assigned && !picked && !modelControl.blocked && !modelControl.place.block &&
                settings.authMode === "subscription" && mayResumeRequest(office,run,item);
              const resume = async () => {
                if (!allowed || checkSend(item.text) !== true) return;
                if (run.usage.budgetStopped && !await askUser(t("queue.budgetConfirm", {text:item.text}))) return;
                if (!onPaused(item,true)) return showToast(t("queue.notSent"), "error");
                followLatest(logRef.current);
              };
              return <li key={index} className="grid gap-1 py-2">
                <bdi className="whitespace-pre-wrap break-words text-[13px]">{item.text}</bdi>
                <p className="text-[var(--crew-muted)]">{t(allowed ? "queue.continueWhat" : "queue.resumeUnavailable")}</p>
                <div className="flex flex-wrap gap-3 underline">
                  <button type="button" data-resume-request="" disabled={!allowed} className="disabled:opacity-50"
                    onClick={() => void resume()}>{t("queue.continue")}</button>
                  <button type="button" disabled={!!text} className="disabled:opacity-50" onClick={() => {
                    if (text) return;
                    setText(item.text);
                    boxRef.current?.focus();
                  }}>{t("queue.keepText")}</button>
                  <button type="button" data-remove-request="" onClick={async () => {
                    if (await askUser(t("queue.removeHeld", {text:item.text})) && !onPaused(item,false)) showToast(t("queue.changed"),"error");
                  }}>{t("queue.remove")}</button>
                </div>
              </li>;
            })}
          </ol>
        </details>}
        {!!run.pending?.length && <details className="mb-2 max-h-28 overflow-auto text-[12px]">
          <summary className="cursor-pointer">{t("boss.queue", { n: run.pending.length })}</summary>
          <ol className="list-decimal space-y-1 pl-5">{run.pending.map((line, index, queue) => {
            if (!line.startsWith(BOSS_PREFIX)) return <li key={index}>{line}</li>;
            const body = line.slice(BOSS_PREFIX.length);
            const revise = (change: "up" | "down" | "edit" | "remove", value?: string) =>
              onRevise({ t: "revise_queue", queue, index, change, text: value, at: Date.now() });
            return <li key={index} className="whitespace-pre-wrap break-words">
              {body}
              <div className="flex gap-3 text-xs underline">
                {queue[index - 1]?.startsWith(BOSS_PREFIX) && !(run.waitingFiles?.state==="queued" && run.waitingFiles.before===index) &&
                  <button type="button" onClick={() => revise("up")}>{t("queue.up")}</button>}
                {queue[index + 1]?.startsWith(BOSS_PREFIX) && !(run.waitingFiles?.state==="queued" && run.waitingFiles.before===index+1) &&
                  <button type="button" onClick={() => revise("down")}>{t("queue.down")}</button>}
                <button type="button" onClick={() => setEditing({ queue, index, value: body })}>{t("queue.edit")}</button>
                <button type="button" onClick={() => revise("remove")}>{t("queue.remove")}</button>
              </div>
            </li>;
          })}</ol>
        </details>}
        {run.rewind && rewind && <div className="mb-1 flex flex-wrap items-center gap-x-2 text-xs">
          <button type="button" className="underline disabled:opacity-50" disabled={!rewind.ready}
            onClick={() => openRewind(null)}>{t("rewind.swap")}</button>
          {needsFileCheck(run) && <>
            <span role="alert" className="font-semibold">{t("rewind.uncertain")}</span>
            <button type="button" className="underline" onClick={() => {
              void askUser(t("rewind.resume", { folder: office.workspace ?? "" })).then(async (yes) => {
                const now = live.current;
                if (yes && now.officeId === office.id && now.workspace === office.workspace) await now.rewind?.acknowledge();
              }).catch((error) => showToast(t(rewindError(error)), "error"));
            }}>{t("rewind.checked")}</button>
          </>}
          {run.rewind.files === "restored" && <span role="status">{t("rewind.restored")}</span>}
          {run.rewind.safety && <details><summary className="cursor-pointer">{t("rewind.safety")}</summary>
            <code className="select-all break-all">{run.rewind.safety}</code></details>}
        </div>}
        {(review || run.localGoal) && <LocalGoalPanel key={JSON.stringify([office.id,review?.draft,run.localGoal?.target])}
          review={review} text={text} office={office} run={run} limit={settings.jobTokenBudget} picked={!!picked}
          ready={!!active && !stopping && !editing && !rejecting && assigned && settings.authMode==="subscription" &&
            !modelControl.blocked && !modelControl.place.block} controls={onGoal} pause={onStop}
          close={clear=>{
            if (clear && review && draftNow.current===review.draft) setText("");
            setGoalEdit(null);
          }}/>}
        <IdleCompact office={office} run={run} settings={settings} start={onCompact}
          ready={!!active && !stopping && !text && !picked && !editing && !rejecting && !sharingStatus} />
        {compact && <details key={compact.replyId} className="mb-2 max-h-[min(34dvh,17rem)] overflow-y-auto px-2 py-1 text-xs text-[var(--crew-ink)]">
          <summary className="cursor-pointer font-semibold text-[var(--crew-focus)]">{t("short.label", { tokens: compact.tokens.toLocaleString(locale) })}</summary>
          <p className="my-1">{t("short.explain", { n: compact.count })}</p>
          <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded bg-[var(--crew-compose)] p-2">{compact.draft}</pre>
          <button type="button" className="mt-2 rounded-md bg-indigo-600 px-3 py-1.5 font-bold text-white"
            onClick={() => onShorten?.(compact.replyId)}>{t("short.open")}</button>
        </details>}
        {active && !stopping && !text && !picked && !editing && !rejecting && !sharingStatus && !review &&
          canSuggest(settings) && <PromptSuggestion office={office} run={run} insert={(value)=>{
            if(!boxRef.current || boxRef.current.value || live.current.text || live.current.officeId!==office.id)return false;
            setText(value);
            boxRef.current.focus();
            return true;
          }}/>}
        {settings.questionTools === true && settings.conversationTools === true &&
          <IncomingQuestion office={office} disabled={!!text.trim() || willQueue || !!run.approval || !!run.permissions.length}
            insert={(prompt) => { setText(prompt); boxRef.current?.focus(); }} />}
        {projectReview}
        <ComposerWorkspace office={office} run={run} keep={settings.keepWorkspaceVisible} open={onOpenWorkspace} />
        </div>
        <div className="relative shrink-0">
        {commands.menu}
        {references.menu}
        {willQueue && !run.approval && <div className="mb-2 flex items-center gap-2 text-xs" role="status">
          <span className="flex-1">{t(adding ? "steer.sending" : canSteer ? (lead?.provider === "claude" ? "steer.claude" : "steer.available") : lead?.provider === "claude" && isTauri() ? "steer.later"
            : lead?.provider === "codex" && isTauri() ? "steer.codex" : "steer.unsupported")}</span>
          {canAdd && <button type="button" data-other-follow={addFirst?"queue":"steer"}
            className="shrink-0 rounded-full border px-3 py-1 font-bold disabled:opacity-50" disabled={!text.trim()}
            onClick={() => send(!addFirst)}>{t(addFirst?"steer.after":"steer.now")}</button>}
        </div>}
        <ChatComposer input={boxRef} place={modelControl.place} ctrlEnter={ctrlEnter} references={references.hint} commands
          prompt={{ office, staff: lead, value: text, choice: modelControl.enabled && !modelControl.blocked ? modelControl.value : null }}
          voice={{ identity: JSON.stringify([office.id, office.workspace, lead?.id, lead?.provider]),
            name: agentName(office, lead, t("staff.unset")), setDraft: setText }}
          disabled={!office.workspace || !!run.approval} sendBlocked={adding || stopping || !assigned || !text.trim() || modelControl.blocked}
          send={() => send()} stop={run.busy ? onStop : undefined} stopKey={stopKey}
          sendLabel={t(commands.active ? "command.use" : addFirst || adding ? "steer.now" : willQueue ? "steer.after" : "boss.send")}
          showLabel={commands.active || willQueue}
          files={lead && <AttachmentButton office={office} windowCapture={settings.windowCapture === true}
            feedback={captureFeedback(settings)} run={run} staff={lead} text={text} setText={setText}
            model={modelControl.value ? modelLabel(modelControl.value) : undefined}
            send={onAttach && !modelControl.blocked && (!pick || canSeparate(run)) ? (message, files) => {
              // 添付の窓から送るときも同じく照合する（替わっていたら窓に知らせを出し、窓の文と添付はそのまま残す）
              const moved = questionMoved();
              if (moved) return { notice: moved };
              if (!onAttach(message, files, pick)) return false;
              followLatest(logRef.current);
              setPicked(null);
              return true;
            } : undefined} />}
          actions={<>
            {isTauri() && lead?.provider === "claude" && !commands.active && canPlan(run, office) &&
              <ChatButton label={t("plan.send")} hint={t("plan.hint")}
                disabled={stopping || !text.trim() || modelControl.blocked}
                onClick={() => {
                  const value = text.trim();
                  if (value && checkSend(value) === true && give(value, true)) setText("");
                }}><ClipboardList size={17} aria-hidden /></ChatButton>}
            {lead && settings.androidPreview === true && <AndroidButton
              key={androidContext(office, lead) + String(settings.androidProposals === true)}
              office={office} staff={lead} run={run} draft={text} setDraft={setText}
              suggestions={settings.androidProposals === true} focus={() => boxRef.current?.focus()} />}
            {rewind && isTauri() && office.workspace && !willQueue && !commands.active &&
              <ChatButton label={t("rewind.record")} hint={t(rewind.ready ? "rewind.hint" : "rewind.busy")}
                disabled={!rewind.ready || !text.trim() || modelControl.blocked}
                onClick={() => send(false, true)}><Camera size={17} aria-hidden /></ChatButton>}
            {!!text.trim() && <ChatButton label={t("boss.stash")} hint={t("boss.stashHint")} onClick={() => {
              if (!putAside(stash)) return;
              setPicked(null);
              setText("");
            }}><Archive size={16} aria-hidden /></ChatButton>}
          </>}
          model={lead && <ProviderModelPicker office={office} staff={lead} settings={settings} buttonRef={modelRef}
            control={modelControl} once={{ picked, setPicked, onKeepModel }} change={onProvider} onPrepareAi={onPrepareAi}
            history={onProvider && !text && !run.importedChat ? (next, lang) => historyDraft(office, run, lead, next, lang) : undefined}
            quote={onProvider && !text ? providerQuote(office, run, lead) : undefined} />}>
          <textarea
            ref={boxRef}
            data-boss-composer=""
            value={text}
            {...references.props}
            {...commands.aria}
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
            }}
            disabled={!office.workspace || !!run.approval}
            placeholder={placeholder}
            rows={2}
            aria-label={placeholder || t("boss.title")}
          />
        </ChatComposer>
        </div>
      </footer>
      {rewinding && rewind && <RewindDialog {...rewinding} office={office} run={run} actions={rewind}
        onClose={() => setRewinding(null)}
        onDone={(value) => {
          setRewinding(null);
          if (value !== undefined) {
            setPicked(null);
            setText(value);
            requestAnimationFrame(() => boxRef.current?.focus());
          } else showToast(t("rewind.swapped"));
        }} />}
    </section>
  );
}

/* ───────── 右：通知・納品・相談の受け箱 ───────── */

type Status = Awaited<ReturnType<typeof workspaceStatus>>;
type OpenReview = (request: ReviewRequest, trigger: HTMLButtonElement, sequence?:ChangeSequence) => void;

/** 一覧に戻ったり会話を移ったりした後の書きかけ。ほかの作業場所の分も、ここから続きに戻れる。 */
export function UnsavedEdits({ onOpen }: { onOpen: OpenReview }) {
  const { t } = useOfficeT();
  const edits = useSyncExternalStore(subscribeEdits, pendingEdits, pendingEdits);
  if (!edits.length) return null;
  return <div data-unsaved-edits="" className="mb-3 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">
    <p className="font-semibold">{t("review.openEdits", { n: edits.length })}</p>
    {edits.map((edit) => <button key={editKey(edit.request)} type="button" className="mt-1 block w-full text-left hover:underline"
      onClick={(event) => onOpen(edit.request, event.currentTarget)}>
      <bdi className="block break-all font-medium underline">{edit.request.file.split(/[\\/]/).pop()}</bdi>
      <bdi className="block break-all">{edit.request.workspace}</bdi>
    </button>)}
  </div>;
}

function ChangeList({ office, workspace, expected, blocked, onBranch, onDraft, settings, onReview, initial, related, busy, reviewing }: {
  busy:boolean; reviewing:boolean;
  related?: RelatedRepository;
  settings: AppSettings;
  office: Office;
  onReview: OpenReview;
  initial: Status | null;
  onDraft: (text: string) => boolean;
  workspace: string | null; expected?: string; blocked: boolean; onBranch?: ApplyBranch;
}) {
  const { t,locale } = useOfficeT();
  const { panel,result,loading,error,load }=useChangeStatus(workspace,related,initial,busy,reviewing);
  const requests=useMemo(()=>{
    if(!workspace||!result)return [];
    const items=changeRequests(workspace,result,locale);
    if(!related)return items;
    return items.map(req=>({...req,related,label:repositoryCaption(related.repository)+" · "+req.label}));
  },[workspace,result,locale,related]);
  if (!workspace || !isTauri()) return <p className="text-sm">{t("changes.desktop")}</p>;
  return <div ref={panel} data-changes="" className="space-y-2 text-[12px]">
    {initial && result === initial && <p role="status" className="rounded bg-indigo-50 p-2 text-indigo-900">{t("review.auto")}</p>}
    <p>{t("changes.hint")}</p>
    <button type="button" disabled={loading} aria-busy={loading} onClick={load} className="rounded-lg border px-3 py-2 font-bold disabled:opacity-50">
      {t("changes.read")}{loading ? "…" : ""}
    </button>
    {error && <p role="alert">{t(error)}</p>}
    {result && (result.history ? <div data-loaded-changes="" className="space-y-1 rounded-lg border p-2">
      <p className="break-all font-semibold">{result.history.branch
        ? t("changes.branch", { branch: result.history.branch }) : t("changes.detached")}</p>
      {expected && expected !== result.history.branch && <p role="alert" className="font-bold text-red-700">
        {t("changes.wrongBranch", { branch: expected })}
      </p>}
      {!related && (!expected || expected === result.history.branch) && <GitSteps
        workspace={workspace} status={result} disabled={blocked||loading} refresh={load} apply={onBranch}/>}
      {!related && (!expected || expected === result.history.branch) && result.paths.some((p) => p.staged) &&
        <CommitDraft key={JSON.stringify(["subject", office.id, office.createdAt, workspace, office.folderVisit, result.history.branch, result.history.commits[0]?.id])}
          office={office} changes={result} settings={settings} blocked={blocked} />}
      {!related && onBranch && !!result.history.branch && !!result.history.commits[0] && <BranchActions
        key={JSON.stringify([result.history.branch, result.history.commits[0].id])}
        project={projectRoot(office)} workspace={workspace} branch={result.history.branch} head={result.history.commits[0].id}
        autoUpdateDefault={settings.autoUpdateDefault === true && (!expected || expected === result.history.branch)}
        blocked={blocked} onApply={onBranch} onRefresh={load} />}
      {!related && !!result.history.branch && !!result.history.commits[0] && (!expected || expected === result.history.branch) &&
        <GitHubPanel office={office} styleSettings={settings} key={JSON.stringify(["github", office.id, office.createdAt, workspace, office.folderVisit, result.history.branch, result.history.commits[0].id])} writing={settings.prWriting === true} guide={settings.reviewGuide === true} source={{ workspace, branch: result.history.branch, head: result.history.commits[0].id }} onDraft={onDraft} />}
      {result.history.commits.length === 0 ? <p>{t("changes.noHistory")}</p> : <>
      {result.history.comparison ? <>
        <p className="break-all">{t("changes.distance", { ...result.history.comparison })}</p>
        <p>{t("changes.local")}</p>
      </> : <p>{t("changes.noBase")}</p>}
      <CommitHistory key={JSON.stringify([workspace, result.history.branch, result.history.commits[0].id])}
        recent={result.history.commits} base={result.history.comparison?.base} onReview={onReview}
        source={{ workspace, branch: result.history.branch, head: result.history.commits[0].id, related }} />
      </>}
    </div> : <p>{t("changes.noHistory")}</p>)}
    {result?.truncated && <p>{t("changes.more")}</p>}
    {result?.paths.length === 0 && <p>{t("changes.empty")}</p>}
    {result?.paths.map(({ file, staged, working, staged_lines, working_lines, conflict }) => {
      const open = (comparison?: "staged" | "unstaged") => {
        const label = comparison ? t(comparison === "staged" ? "changes.staged" : "changes.unstaged") : t("changes.open");
        const history = result.history;
        const side = comparison ?? "head";
        const count=side==="staged"?staged_lines:working_lines;
        const source = t(side === "staged" ? "review.staged" : side === "unstaged" ? "review.unstaged" : "review.head");
        return <div className="flex flex-wrap items-center gap-1">
          <span data-change-count={side} className="font-mono tabular-nums">{conflict?t("changes.conflict"):
            !count?t("changes.uncounted"):count.binary?t("changes.binary"):"+"+count.added+" / −"+count.deleted}</span>
          {history && (!expected || expected === history.branch) && <button type="button"
            className="rounded border bg-white px-2 py-1 font-semibold hover:bg-indigo-50"
            data-open-change={side} onClick={(e) => {
              const index=requests.findIndex(req=>req.file===file&&req.comparison===side);
              if(index>=0) onReview(requests[index],e.currentTarget,{items:requests,index});
            }}>{label}</button>}
          {!related && <button type="button" className="rounded border bg-white px-2 py-1 hover:bg-indigo-50"
            aria-label={source + " · " + t("review.window")}
            onClick={() => void openDiffInEditorWindow({ workspace, file, comparison, label }).catch(() => showToast(t("changes.openError"), "error"))}>
            {t("review.window")}
          </button>}
        </div>;
      };
      return <div key={file} className="rounded-md bg-slate-50 p-2 text-indigo-800">
        <p className="whitespace-pre-wrap break-all font-mono">{file}</p>
        <div className="mt-1 flex flex-wrap gap-1">
          {staged && open("staged")}
          {working && open(staged ? "unstaged" : undefined)}
        </div>
      </div>;
    })}
  </div>;
}

export function OfficeSide({
  changesTab,
  threadNavigation,
  direct,
  onDockTerminal,
  reviewKey,
  earlierMemos,
  onForget,
  memo,
  onMemo,
  autoAllowed,
  onAutomatic,
  office,
  run,
  theme,
  onOpenFile,
  onReveal,
  creating,
  comparison,
  onSeparate,
  onHandoff,
  onBranch,
  onDraft,
  settings,
  onInquiry,
  onOpenStaff,
  shown = false,
  fill = false,
}: {
  office: Office;
  run: OfficeRun;
  theme: OfficeTheme;
  changesTab?: React.Ref<HTMLButtonElement>;
  threadNavigation: ThreadNavigation;
  /** 右の欄が画面に出ているか */
  shown?: boolean;
  direct: Staff | null;
  onDockTerminal?: () => void;
  reviewKey: string;
  earlierMemos: [string, ReviewMemo][];
  onForget: (key: string) => void;
  memo?: ReviewMemo;
  onMemo: (value?: ReviewMemo) => void;
  /** 大きな変更を自動で見せてよいか。欄が閉じていても、会話の横に並べられる広さなら見せる。 */
  autoAllowed: boolean;
  /** 自動で見せるとき。閉じていた欄を開く。 */
  onAutomatic?: () => void;
  /** 右の欄いっぱいに出す（2026-12-13 段3） */
  fill?: boolean;
  onOpenFile: (file: string, from?: "chat" | "review") => void;
  onReveal: (file: string) => void;
  creating: boolean;
  settings: AppSettings;
  comparison?: React.ReactNode;
  onSeparate: (name: string, options: WorktreeOptions, reviewSetup: boolean, move: boolean) => void;
  onHandoff: HandoffAction;
  onBranch: ApplyBranch;
  onDraft: (text: string, keepReview?:boolean) => boolean;
  onInquiry: (text: string) => boolean;
  onOpenStaff: (id: string) => void;
}) {
  const { t } = useOfficeT();
  const clock = useClock();
  const [tab, setTab] = useState<SideTab>(() => threadNavigation.active && !hiddenSideTabs(settings.sideTabs).has("threads")
    ? "threads" : firstSideTab(settings.sideTabs));
  const [inq, setInq] = useState("");
  const pair = handoffPair(office);
  const [choosing, setChoosing] = useState(false);
  const [refresh, setRefresh] = useState(0);
  // ブランチ切替の確認画面、相談の入力を保ったまま、前の作業場所の比較だけを閉じる。
  const [opened, setOpened] = useState<{ key: string; request: ReviewRequest; sequence?:ChangeSequence } | null>(null);
  const review = opened?.key === reviewKey ? opened.request : memo?.request;
  const [automatic, setAutomatic] = useState<{ key: string; status: Status } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const openReview: OpenReview = (request, button, sequence) => {
    trigger.current = button;
    setOpened({ key: reviewKey, request, sequence });
  };
  const back = () => {
    setOpened(null);
    const original = opened?.key === reviewKey ? trigger.current : null;
    requestAnimationFrame(() => {
      if (original?.isConnected && original.getClientRects().length) original.focus();
    });
  };
  const previous = useRef({ key: reviewKey, ids: new Set(run.deliveries.map((d) => d.id)) });
  const branch = office.worktree?.branch ?? office.localBranch?.current ?? null;
  const workspace = office.workspace;
  const actionTarget = targetOf(office);
  const chooseDocument = async (button: HTMLButtonElement) => {
    if (!workspace || choosing) return;
    setChoosing(true);
    try {
      const file = await pickEditorFile(t("review.pick"), workspace);
      // 別の窓で作業先を変えた場合は、元のボタンをもう使わない。
      if (!file || !button.isConnected || !button.getClientRects().length) return;
      openReview({ workspace, file, comparison: "document", label: file.split(/[\\/]/).pop() || file }, button);
    } catch (err) {
      console.warn("資料を選べませんでした", err);
      showToast(t("review.error"), "error");
    } finally {
      setChoosing(false);
    }
  };
  const automaticRef = useRef(() => {});
  useEffect(() => {
    automaticRef.current = () => {
      if (threadNavigation.active) threadNavigation.remember(false);
      onAutomatic?.();
    };
  });
  /** 閉じるたびに増える。大きさを調べている間に閉じた人の前で、欄を開き直さない。 */
  const closings = useRef(0);
  useEffect(() => { if (!shown) closings.current++; }, [shown]);
  const allowed = autoAllowed && !choosing && settings.reviewAuto === true && !review && !creating
    // 欄を見ている間は、納品か、開いたときの欄（先頭。順番は変えられる・追補644）からだけ移る。
    && (!shown || (tab !== "threads" && (tab === "deliveries" || tab === firstSideTab(settings.sideTabs))));
  useEffect(() => {
    // 切替前の納品や画面を閉じていた間の結果では開かない。作業中に担当から届いた分は最後にまとめる。
    const active = allowed && !!workspace && isTauri() && !document.hidden && window.matchMedia("(min-width: 64rem)").matches;
    const samePlace = previous.current.key === reviewKey;
    if (samePlace && active && run.busy) return;
    const newFiles = samePlace ? run.deliveries.filter((d) => !previous.current.ids.has(d.id) && d.artifact.kind !== "web") : [];
    previous.current = { key: reviewKey, ids: new Set(run.deliveries.map((d) => d.id)) };
    if (!active || !newFiles.length) return;
    let current = true;
    const closed = closings.current;
    const visible = () => current && closed === closings.current && !document.hidden && window.matchMedia("(min-width: 64rem)").matches;
    void (async () => {
      try {
        const status = await largeChange(workspace, branch, newFiles.map((d) => d.artifact.target));
        if (!status || !visible() || !status.paths.length || (branch && status.history?.branch !== branch)) return;
        setAutomatic({ key: reviewKey, status });
        setTab("changes");
        automaticRef.current();
      } catch (err) {
        if (!visible() || String(err).includes("NOT_A_REPO")) return;
        console.warn("変更の大きさを確認できませんでした", err);
        showToast(t("review.autoError"), "error");
      }
    })();
    return () => { current = false; };
  }, [allowed, workspace, branch, run.busy, run.deliveries, t, reviewKey]);
  const openInbox = openInquiries(run);
  const tabList: { key: SideTab; label: string; icon: React.ReactNode; count: number }[] = [
    { key: "deliveries", label: t("side.deliveries"), icon: <PackageCheck size={14} aria-hidden="true" />, count: run.deliveries.length },
    { key: "changes", label: t("changes.title"), icon: <GitCompare size={14} aria-hidden="true" />, count: 0 },
    { key: "notices", label: t("side.notices"), icon: <Bell size={14} aria-hidden="true" />, count: 0 },
    { key: "inbox", label: t("inbox.title"), icon: <Inbox size={14} aria-hidden="true" />, count: openInbox },
    { key: "threads", label: t("family.title"), icon: <MessagesSquare size={15} aria-hidden />, count: 0 },
    { key: "assignments", label: t("assign.title"), icon: <Network size={14} aria-hidden="true" />,
      count: office.staff.filter((s) => !s.lead && ["working", "waiting"].includes(run.staff[s.id]?.status)).length },
  ];
  // 並びと隠す欄は設定（追補644）。隠した欄も、開いている間（変更を開くボタン・自動で開いたとき）は出す。
  const hiddenTabs = hiddenSideTabs(settings.sideTabs);
  const tabs = sideTabOrder(settings.sideTabs).map((key) => tabList.find((x) => x.key === key)!);
  return (
    <section className={fill ? "flex h-full w-full min-h-0 flex-col overflow-hidden bg-white text-slate-900" : `pointer-events-auto flex max-h-full w-[300px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl ${card(theme.dark)}`}>
      {shown && <RightPaneDivider kind={review ? "review" : "side"} saved={settings.rightPaneWidths?.[review ? "review" : "side"]} />}
      {review && <ReviewPane key={JSON.stringify([reviewKey,review.file,review.comparison])} memo={memo} onMemo={onMemo}
        sequence={opened?.key===reviewKey?opened.sequence:undefined}
        onMove={(index)=>{
          const sequence=opened?.sequence;
          if(!sequence||opened?.key!==reviewKey||memo||!sequence.items[index])return;
          setOpened({key:reviewKey,request:sequence.items[index],sequence:{...sequence,index}});
        }}
        request={review} settings={settings} onBack={back} onDraft={onDraft} working={run.busy ? workspace : null} />}
      <div className={review ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
      <div className="crew-place">
        <div className="min-w-0 flex-1">
          <h2 className="truncate" title={workspace || undefined}>
            <FolderOpen size={14} aria-hidden /><bdi>{folderLabel(workspace) || t("company.workspaceNone")}</bdi>
          </h2>
          {branch && <div className="flex min-w-0 items-center gap-1.5" title={t("crew.branch") + " · " + branch}>
            <GitBranch size={13} aria-hidden /><bdi className="truncate">{branch}</bdi>
          </div>}
        </div>
        {onDockTerminal && <ChatButton label={t("side.terminal")} data-dock-terminal="" onClick={onDockTerminal}>
          <PanelRightOpen size={16} aria-hidden />
        </ChatButton>}
      </div>
      <div className="crew-side-tabs" role="tablist" aria-label={t("crew.sideOpen")}>
        {tabs.map((x) => (
          <ChatButton key={x.key} label={x.label}
            ref={!review && x.key === "changes" ? changesTab : undefined}
            role="tab" aria-selected={tab === x.key} hidden={hiddenTabs.has(x.key) && tab !== x.key}
            data-side-tab={x.key}
            onKeyDown={event => {
              if (event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
              const controls = Array.from(event.currentTarget.closest('[role="tablist"]')!
                .querySelectorAll<HTMLButtonElement>('[role="tab"]:not([hidden]):enabled'));
              const i = controls.indexOf(event.currentTarget);
              const next = event.key === "Home" ? 0 : event.key === "End" ? controls.length - 1 :
                event.key === "ArrowLeft" ? i - 1 : event.key === "ArrowRight" ? i + 1 : null;
              if (next === null || i < 0) return;
              event.preventDefault();
              controls[(next + controls.length) % controls.length]?.focus();
            }}
            onClick={() => {
              if (x.key !== tab) setAutomatic(null);
              threadNavigation.remember(x.key === "threads");
              setTab(x.key);
            }}>
            {x.icon}
            {x.count > 0 && <span className="crew-side-count">{x.count}</span>}
          </ChatButton>
        ))}
      </div>
      <div className="unipilot-scroll crew-side-content min-h-0 overflow-y-auto px-3 pb-3">
        <UnsavedEdits onOpen={openReview} />
        <h3 className="crew-side-label">{tabs.find((item) => item.key === tab)?.label}</h3>
        {earlierMemos.map(([key, old]) => (
          <details key={key} className="mb-2 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">
            <summary className="cursor-pointer font-semibold">{t("review.earlier")}</summary>
            <p className="mt-1">{t("review.kept")}</p>
            <p className="break-all"><bdi>{old.request.workspace}</bdi></p>
            <p className="break-all"><bdi>{old.request.file}</bdi> · {old.request.label} · {old.picked.line.number}</p>
            <p className="whitespace-pre-wrap break-all"><bdi>{old.picked.line.text}</bdi></p>
            <textarea className="mt-1 w-full rounded border bg-white p-1" readOnly rows={3}
              value={old.note} aria-label={t("review.note")} onFocus={(e) => e.currentTarget.select()} />
            <button className="mt-1 underline" type="button" onClick={async () => {
              if (await askUser(t("review.forgetConfirm"))) onForget(key);
            }}>{t("review.forget")}</button>
          </details>
        ))}
        {tab === "deliveries" && <ConversationCopy key={direct?.id} source={{ office, run, direct }} />}
        {tab === "deliveries" && workspace && isTauri() && <button type="button" key={reviewKey}
          disabled={choosing} className="mb-3 w-full rounded-md border border-slate-300 px-2 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
          onClick={(event) => void chooseDocument(event.currentTarget)}>{t("review.pick")}</button>}
        {tab === "threads" && <RelatedThreads office={office} run={run} settings={settings} selected={direct?.id} nav={threadNavigation} />}
        {tab === "assignments" && <AssignmentsPanel settings={settings} office={office} run={run} onOpen={onOpenStaff} center={settings.assignmentView === "center"} />}
        {tab === "changes" && <>
          {actionTarget && isTauri() && <div className="mb-3">
            <ProjectActions key={JSON.stringify(actionTarget)} target={actionTarget} disabled={creating || !canSeparate(run)} />
          </div>}
          {comparison}
          {office.worktree ? <div className="mb-3 space-y-1 px-1.5 py-2 text-xs">
            <h3 className="font-semibold">{t("split.active")}</h3>
            <p className="break-all font-mono">{office.worktree.branch}</p>
            <p className="break-all">{office.workspace}</p>
            <button type="button" className="underline" onClick={() => onReveal(office.worktree!.root)}>{t("split.show")}</button>
            {office.workspace && office.worktreeStart?.modules && <WorktreeModulesStatus key={office.id + office.worktree.root}
              root={office.worktree.root} branch={office.worktree.branch} workspace={office.workspace} setup={office.worktreeStart.modules} />}
            <p>{t("split.keep")}</p>
          </div> : office.workspace && isTauri() && (
            <WorktreeForm key={JSON.stringify([office.id, office.workspace])} workspace={office.workspace} office={office}
              settings={settings} run={run} creating={creating} onSeparate={onSeparate} />
          )}
          {pair && isTauri() && <WorktreeHandoff key={JSON.stringify([office.workspace, pair])} pair={pair}
            inWorktree={!!office.worktree} run={run} creating={creating} onHandoff={onHandoff}
            onApplied={() => { setAutomatic(null); setRefresh((n) => n + 1); }} />}
          <div data-detail-repos="">
          <RepositorySelection key={JSON.stringify([office.id, office.workspace, office.folderVisit])} project={projectRoot(office)}>
            {(related) => <ChangeList office={office} settings={settings} related={related}
              busy={!!run.busy} reviewing={!!review} onReview={openReview}
              initial={!related && automatic?.key === reviewKey ? automatic.status : null}
              key={JSON.stringify([office.id, office.workspace, office.folderVisit, refresh, related?.repository.identity])}
              workspace={related?.repository.path ?? office.workspace}
              expected={related ? undefined : office.worktree?.branch ?? office.localBranch?.current} onDraft={onDraft}
              blocked={!!related || creating || !canSeparate(run)} onBranch={related || office.worktree ? undefined : onBranch} />}
          </RepositorySelection>
          </div>
        </>}
        {tab === "deliveries" ? (
          run.deliveries.length === 0 ? (
            <p className={`py-6 text-center text-[12.5px] ${sub(theme.dark)}`}>{t("side.noDeliveries")}</p>
          ) : (
            <ul className="space-y-2">
              {run.deliveries.map((d) => {
                const who = office.staff.find((s) => s.id === d.staffId);
                return (
                  <li key={d.id} className={`office-pop rounded-xl p-2.5 ${theme.dark ? "bg-white/5" : "bg-slate-50"}`}>
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-bold">{d.artifact.name}</div>
                        <div className={`text-[12px] ${sub(theme.dark)}`}>
                          <AgentIcon provider={d.agent?.provider ?? who?.provider} />{d.agent ? stampedName(d.agent) : agentName(office, who)}・{clock.message(d.at)}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {office.workspace && isTauri() && d.artifact.kind !== "web" && (
                        <button type="button" className="rounded-full border border-indigo-200 bg-white px-3 py-1 text-[12px] font-bold text-indigo-800"
                          onClick={(e) => openReview({ workspace: office.workspace!, file: d.artifact.target,
                            comparison: "document", label: d.artifact.name }, e.currentTarget)}>{t("review.here")}</button>
                      )}
                      <button type="button" onClick={() => onOpenFile(d.artifact.target)} className="flex items-center gap-1 rounded-full bg-indigo-500 px-3 py-1 text-[12px] font-bold text-white">
                        <Eye size={12} aria-hidden="true" />
                        {t("side.open")}
                      </button>
                      {d.artifact.kind !== "web" ? (
                        <button type="button" onClick={() => onReveal(d.artifact.target)} className={`flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-bold ${theme.dark ? "bg-white/10 text-slate-200" : "bg-slate-200 text-slate-700"}`}>
                          <FolderOpen size={12} aria-hidden="true" />
                          {t("side.folder")}
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )
        ) : null}
        {tab === "notices" && (run.autoLog?.length ?? 0) > 0 ? (
          <details className={`mb-2 rounded-lg px-2.5 py-2 text-[12.5px] ${theme.dark ? "bg-white/5" : "bg-slate-100"}`}>
            <summary className="cursor-pointer font-bold">{t("side.autoLog", { n: run.autoLog?.length ?? 0 })}</summary>
            <p className={`mt-1 text-[12px] ${sub(theme.dark)}`}>{t("side.autoLogHint", { max: MAX_AUTO_LOG })}</p>
            <ul className="mt-1.5 space-y-1.5">
              {(run.autoLog ?? []).map((g) => (
                <li key={g.id} className="border-t border-slate-300/40 pt-1.5">
                  <div className={`text-[12px] ${sub(theme.dark)}`}>{clock.message(g.at)}・<AgentIcon provider={g.agent?.provider} />{stampedName(g.agent)}</div>
                  <div className="whitespace-pre-wrap break-words">{g.text || t("work.privateTool")}</div>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {tab === "notices" ? (
          run.notices.length === 0 ? (
            <p className={`py-6 text-center text-[12.5px] ${sub(theme.dark)}`}>{t("side.noNotices")}</p>
          ) : (
            <ul className="space-y-1.5">
              {run.notices.map((n) => {
                const color = office.staff.find((s) => s.id === n.staffId);
                const c = color ? (color.lead ? theme.ring : office.departments.find((d) => d.id === color.deptId)?.color ?? "#94a3b8") : "#94a3b8";
                return (
                  <li key={n.id} className="flex items-start gap-2 text-[12.5px]">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: c }} />
                    <span className="min-w-0 flex-1 break-words"><AgentIcon provider={n.agent?.provider} />{typeof n.display === "string" ? n.display : n.text}</span>
                    <span className={`shrink-0 text-[12px] ${sub(theme.dark)}`}>{clock.message(n.at)}</span>
                  </li>
                );
              })}
            </ul>
          )
        ) : null}
        {tab === "inbox" ? (
          <div>
            <p className={`text-[12px] ${sub(theme.dark)}`}>{t("inbox.sub")}</p>
            <textarea
              value={inq}
              onChange={(e) => setInq(e.target.value.slice(0, 3000))}
              placeholder={t("inbox.placeholder")}
              rows={3}
              disabled={!office.workspace}
              className={`mt-2 w-full resize-none rounded-xl border px-3 py-2 text-[12.5px] outline-none focus:border-teal-400 ${
                theme.dark ? "border-white/15 bg-slate-950/60 text-slate-100 placeholder:text-slate-500" : "border-slate-300 bg-white text-slate-900 placeholder:text-slate-400"
              }`}
            />
            <button
              type="button"
              disabled={!inq.trim() || !office.workspace || needsFileCheck(run)}
              title={needsFileCheck(run) ? t("rewind.uncertain") : undefined}
              onClick={() => {
                if (onInquiry(inq.trim())) setInq("");
              }}
              className="mt-1.5 flex items-center gap-1.5 rounded-full bg-indigo-500 px-3.5 py-1.5 text-[12.5px] font-bold text-white disabled:opacity-40"
            >
              <Send size={12} aria-hidden="true" />
              {t("inbox.send")}
            </button>
            <p className={`mt-1 text-[12px] ${sub(theme.dark)}`}>{t("inbox.note")}</p>
            {run.inbox.length === 0 ? <p className={`py-4 text-center text-[12.5px] ${sub(theme.dark)}`}>{t("inbox.empty")}</p> : null}
            <ul className="mt-3 space-y-2.5">
              {run.inbox.map((q) => (
                <li key={q.id} className={`rounded-xl p-2.5 ${theme.dark ? "bg-white/5" : "bg-slate-50"}`}>
                  {q.text ? (
                    <>
                      <div className={`text-[12px] font-bold ${sub(theme.dark)}`}>
                        {t("inbox.customer")}・{clock.message(q.at)}
                      </div>
                      <p className="mt-0.5 max-h-[72px] overflow-hidden whitespace-pre-wrap break-words text-[12.5px]">{q.text}</p>
                    </>
                  ) : <p className={`text-[12px] ${sub(theme.dark)}`}>{t("inbox.loose")}</p>}
                  <div className="mt-2 text-[12px] font-bold text-slate-600">{t("inbox.draft")}</div>
                  {q.reply === null ? (
                    <p className={`mt-0.5 text-[12.5px] ${sub(theme.dark)}`}>{t(`inbox.${inquiryState(run, q)}`)}</p>
                  ) : (
                    <>
                      <p className={`mt-0.5 whitespace-pre-wrap break-words rounded-lg p-2 text-[12.5px] ${theme.dark ? "bg-teal-400/10" : "bg-slate-50 text-slate-800"}`}>{q.reply}</p>
                      <button
                        type="button"
                        onClick={() => {
                          void writeClipboardText(q.reply ?? "").then(() => showToast(t("inbox.copied")));
                        }}
                        className={`mt-1.5 flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-bold ${theme.dark ? "bg-white/10 text-slate-200" : "bg-slate-200 text-slate-700"}`}
                      >
                        <ClipboardCopy size={12} aria-hidden="true" />
                        {t("inbox.copy")}
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      </div>
    </section>
  );
}
