"use client";

import { AgentIcon } from "./office/AgentIcon";

import { loadOffices } from "@/lib/office/store";
import { currentStaffTerminal, resolveStaffTerminal, sameStaffTerminal, type SelectTerminal, type StaffTerminal } from "@/lib/staff-terminal";
import { askPasteGuard } from "@/components/PasteGuardDialog";
import { findHiddenChars, stripHiddenChars } from "@/lib/hidden-chars";
import {
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  type Ref,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Columns2,
  X,
  FolderOpen,
  SquareTerminal,
  Bot,
  ChevronDown,
  Plus,
  Maximize2,
  Minimize2,
  Megaphone,
  CornerDownLeft,
  ChevronRight,
  ListChecks,
  Play,
  Plug,
  Copy,
  Cpu,
} from "lucide-react";
import { InteractiveTerminal } from "./InteractiveTerminal";
import {
  availableTerminalClis,
  terminalCliById,
  terminalLaunchDef,
  TERMINAL_CLIS,
  type TerminalCli,
} from "@/lib/terminal-clis";
import { useTranslation } from "@/lib/i18n";
import { askUser } from "@/lib/ask-user";
import { askBefore } from "@/lib/office/close-confirm";
import { loadSettings } from "@/lib/storage";
import { cancelPtyTask, ptyWriteText, ptyIdForPane } from "@/lib/pty";
import { oneLine, registerPttTarget, type PttFocus } from "@/lib/push-to-talk";
import { WorkDetector } from "@/lib/work-detector";
import { PaneWorkState, shareWorkingClis } from "@/lib/pane-work-state";
import { CrashBanner, useWorkGuards } from "@/components/WorkGuards";
import { paneNumberOf, publishTerminal, ToolLineWatcher } from "@/lib/office/terminal-link";
import { onResumePane } from "@/lib/office/run-resume";
import RunPane from "@/components/RunPane";
import { VoiceInputButton } from "./VoiceInputButton";
import {
  TERMINAL_MODEL_CHOICES,
  appendTail,
  awaitsAnswer,
  isAwaitingChoice,
  modelCommand,
  splitModelTargets,
  type TerminalModelChoice,
  showsNumberedAsk,
} from "@/lib/terminal-model";
import { screenNow, waitUntilDrawn, watchTyping } from "@/lib/terminal-screen";
import {
  effortLevelsFor,
  supportsEffort,
  isValidEffort,
  paneLaunchCommand,
} from "@/lib/terminal-effort";
import { showToast } from "@/lib/toast";
import { bumpSendCount } from "@/lib/star-prompt";
import {
  integrationSnippet,
  type IntegrationShell,
} from "@/lib/terminal-shell-integration";
import { writeClipboardText, copyTextSync } from "@/lib/tauri";
import { listDirectory, readTextFile } from "@/lib/tauri";
import {
  packageManagerFrom,
  parsePackageScripts,
  parseMakefileTargets,
  cargoTasks,
  sortTasks,
  type DetectedTask,
} from "@/lib/task-runner";
import { useTerminalTheme } from "@/lib/terminal-theme";
import {
  clearTerminalLayout,
  loadTerminalLayout,
  saveTerminalLayout,
  toSavedLayout,
  type SavedLayout,
} from "@/lib/terminal-layout";
import {
  templateFromFractions,
  boundaryPercents,
  resizeAtBoundary,
  fitFractions,
} from "@/lib/terminal-grid";

/**
 * 同時に開けるターミナルペインの上限（1ページあたり）。
 * 3カラム以上は自動的に「上段＋下段3列」の2段グリッドになるため、
 * 2段ぶん（最大 3×2）まで許可する。
 */
const MAX_PANES = 6;
/** 1行あたりの最大カラム数。これを超えると段（行）が増える。 */
const COLS = 3;
/**
 * ページ（6分割セット）の上限。1ページ最大6 PTY × 4ページ = 24 PTY。
 * 使える CLI が増えたため複数ページを保持できるようにした（2026-08-28）。
 * 無制限にするとプロセスが際限なく増えるので上限を置く。
 */
const MAX_PAGES = 4;

interface Pane {
  /** PTY ID にも使う一意なキー。タブを閉じるまで PTY を保持する。 */
  key: string;
  /**
   * 前回終了時に PTY を開いていた作業ディレクトリ（復元されたペインだけ持つ）。
   * 新規に開いたペインは undefined で、従来どおり現在の workspace で開く。
   */
  savedCwd?: string | null;
  /** 設計書⑤: ペインで起動するプログラム。claude（既定）または OS シェル。 */
  kind: "claude" | "shell";
  /**
   * マルチAI: lib/terminal-clis.ts の CLI id。指定時は該当 CLI を PTY で起動する。
   * - "claude"（または未指定）→ 従来どおり kind="claude" 経路（完全互換）
   * - その他 → kind="shell" + command 指定（claude 固有のペースト特殊処理を
   *   他 CLI に送らないため。起動プログラムは command が上書きする）
   */
  cliId?: string;
  /**
   * エフォート（思考の深さ）。未指定なら CLI におまかせ＝引数を 1 つも足さない。
   * 起動時に固定される（途中変更は現状しない）。
   */
  effort?: string;
  /**
   * 開いた直後に 1 回だけ流すコマンド（タスクランナーから開いたとき）。
   * 🚨 保存しない。保存すると次回起動で勝手に走る。
   */
  initialInput?: string;
  /**
   * RUNner の仕事を映す「読むだけのペイン」（PTY を開かない）。オフィスの見張りが、依頼が始まったときに開く。
   * 🚨 保存しない（次回の起動では、もう終わった仕事なので）。
   */
  run?: { key: string; folder: string; title: string };
}

/** ページ = 最大6ペインの1セット。ページを切り替えても全ページの PTY は生きたまま。 */
interface Page {
  id: string;
  /** 担当専用ページは一つのシェルだけ。アプリを閉じたら復元しない。 */
  owner?: StaffTerminal;
  panes: Pane[];
}

interface Props {
  selectTerminal?: Ref<SelectTerminal>;
  showExistingPane?: Ref<(key: string) => boolean>;
  onPageSwitch?: (owner: StaffTerminal | null) => void;
  workspace?: string | null;
  /**
   * ターミナルで選択したテキストを AI へ渡す。cwd と CLI 名も一緒に渡して、
   * 受け取る側（チャット）が「どこで何を動かしていたか」を書けるようにする。
   */
  onSendToAi?: (
    text: string,
    meta: { cwd: string | null; label: string; owner?: StaffTerminal },
  ) => void;
  /**
   * いまのスレッドで AI ごとに切られている作業場（git worktree）。
   * 「その作業場でターミナルを開く」ために使う。v0.4.0 で worktree は切られる
   * ようになったのに、中を覗く手段がターミナル側に無かった。
   */
  worktrees?: { label: string; path: string; branch?: string }[];
  /**
   * AI のターミナルが働いたあと静かになった（作業が終わった・確認待ち）とき。
   * label はペインの名前（例: "2. Claude"）。シェルのペインでは呼ばない
   */
  onWorkDone?: (key: string, label: string, workedMs: number, detail?: WorkDoneDetail) => void;
}

/** 作業の終わりの詳しい中身（Claude Code はタイトルで正確に取れるので付く） */
export interface WorkDoneDetail {
  /** 許可の確認で止まっている（終わったのではない） */
  waiting: boolean;
  /** 最後に送った指示 */
  instruction: string | null;
}

const paneKeys = (panes: Pane[]) => panes.map((pn) => pn.key).join();

/** 本人に見えている部品か（ターミナルごと隠した・ほかの画面が重なっているときは違う） */
const isOnTop = (el: HTMLElement | null) => {
  if (!el) return false;
  const { left, top, width, height } = el.getBoundingClientRect();
  return el.contains(el.ownerDocument.elementFromPoint(left + width / 2, top + height / 2));
};

const newKey = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const newPane = (
  kind: "claude" | "shell" = "claude",
  cliId?: string,
  effort?: string,
): Pane => ({
  key: newKey("pane"),
  kind,
  cliId,
  effort,
});

/** 各ペインの grid 上の配置（1-based の行・列）を返す。
 *
 *  方針: 下段を3列で埋め、余り（remainder）は上段に置く。
 *   - n<=3: 1段に n 列
 *   - n=4 : 上1 / 下3
 *   - n=5 : 上2 / 下3
 *   - n=6 : 上3 / 下3
 *  これにより「3カラム以上で上段＋下段3列」になる。
 */
function placement(index: number, total: number): { row: number; col: number } {
  if (total <= COLS) return { row: 1, col: index + 1 };
  const totalRows = Math.ceil(total / COLS);
  const topCount = total - (totalRows - 1) * COLS; // 上段（部分行）の個数
  if (index < topCount) return { row: 1, col: index + 1 };
  const k = index - topCount;
  return { row: 2 + Math.floor(k / COLS), col: (k % COLS) + 1 };
}

/**
 * ペインの分割線（グリッドに重ねるオーバーレイ）。
 *
 * 🚨 グリッドの「子」として挿さないのが要点。子として入れると列数が変わり、
 * 「段組みが変わってもペインを再マウントしない（＝PTY とスクロールバックを保つ）」
 * という既存の性質が壊れる。ここは絶対配置なのでグリッドの構造に影響しない。
 */
function GridResizers({
  colFr,
  rowFr,
  onColFr,
  onRowFr,
  getEl,
  colTitle,
  rowTitle,
}: {
  colFr: number[];
  rowFr: number[];
  onColFr: (next: number[]) => void;
  onRowFr: (next: number[]) => void;
  getEl: () => HTMLDivElement | null;
  colTitle: string;
  rowTitle: string;
}) {
  const dragRef = useRef<{ axis: "col" | "row"; index: number } | null>(null);

  const onDown =
    (axis: "col" | "row", index: number) =>
    (e: ReactPointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragRef.current = { axis, index };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* noop */
      }
    };

  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const el = getEl();
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (drag.axis === "col") {
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      onColFr(resizeAtBoundary(colFr, drag.index, pct));
    } else {
      const pct = ((e.clientY - rect.top) / rect.height) * 100;
      onRowFr(resizeAtBoundary(rowFr, drag.index, pct));
    }
  };

  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* noop */
    }
  };

  return (
    <>
      {boundaryPercents(colFr).map((pct, i) => (
        <div
          key={`c${i}`}
          role="separator"
          aria-orientation="vertical"
          title={colTitle}
          onPointerDown={onDown("col", i)}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          className="absolute top-0 bottom-0 z-30 w-1.5 -translate-x-1/2 cursor-col-resize touch-none hover:bg-[var(--color-accent)]/30"
          style={{ left: `${pct}%` }}
        />
      ))}
      {boundaryPercents(rowFr).map((pct, i) => (
        <div
          key={`r${i}`}
          role="separator"
          aria-orientation="horizontal"
          title={rowTitle}
          onPointerDown={onDown("row", i)}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          className="absolute left-0 right-0 z-30 h-1.5 -translate-y-1/2 cursor-row-resize touch-none hover:bg-[var(--color-accent)]/30"
          style={{ top: `${pct}%` }}
        />
      ))}
    </>
  );
}

/**
 * 複数ページ × 複数ペインのターミナル表示。
 *
 * - ページ = 最大6ペインの1セット。上部タブで切り替え、最大 MAX_PAGES ページ。
 *   非アクティブページは display:none で保持し（アンマウントしない）、
 *   全ページの PTY / xterm バッファが生き続ける（メインビュー切替と同じ方式）。
 * - ページの × は誤爆で PTY を殺さないよう二度押し（1回目で赤くなり、
 *   もう一度押すと閉じる。3秒で解除）。
 *
 * チャットの「並列ペイン」（Columns2 アイコン）と同じ感覚で
 * ターミナルでもワンクリックでペインを増やせる「扉ボタン」を提供する。
 * さらに「＋AI」メニューから Claude 以外の対話 CLI（Codex / Gemini / Grok /
 * OpenCode / Qwen / Kimi / Goose 等）も同じ PTY 基盤で開ける（マルチAI対応）。
 * ペインを増やしても 1 ペインあたりの PTY は独立しており、
 * `/clear` や `/compact` 等はそのペインだけに作用する。
 *
 * レイアウト: 1〜3 ペインは横一列、3カラムを超えると自動的に
 * 「上段（余り）＋下段3列」の 2 段グリッドになる。
 * 全ペインは単一 grid の直接の子のままなので、段組みが変わっても
 * InteractiveTerminal は再マウントされず PTY/xterm バッファを保持する。
 *
 * cwd は「ペインの PTY を開いた瞬間」のアクティブ workspace で確定する。
 * 以後 workspace が変わっても既存ペインの PTY は維持される（VS Code と同じ）。
 */
/**
 * ペインを1枚足した後のページ。見ているページに空きがあればそこへ、無ければ新しいページへ。どちらも無理なら null。
 * 担当専用のページには足さない。ページの数が上限なら、空きのあるほかの通常のページへ置く。
 * pageId を渡すと、そのページへ（無ければ新しいページを同じ id で作る）＝状態の更新でやり直しても同じ所に置く
 */
function placePane(pages: Page[], pane: Pane, activeId: string | null, pageId?: string): { pages: Page[]; pageId: string } | null {
  const already = pages.find((pg) => pg.panes.some((pn) => pn.key === pane.key));
  if (already) return { pages, pageId: already.id };
  const ordinary = pages.filter((pg) => !pg.owner);
  const hasRoom = (pg: Page | undefined) => !!pg && pg.panes.length < MAX_PANES;
  const wanted = pageId ? ordinary.find((pg) => pg.id === pageId) : ordinary.find((pg) => pg.id === activeId) ?? ordinary[0];
  const target = !hasRoom(wanted) && pages.length >= MAX_PAGES ? ordinary.find(hasRoom) : wanted;
  if (target && hasRoom(target)) {
    return { pages: pages.map((pg) => (pg.id === target.id ? { ...pg, panes: [...pg.panes, pane] } : pg)), pageId: target.id };
  }
  if (pages.length >= MAX_PAGES) return null;
  const id = pageId && !target ? pageId : newKey("page");
  return { pages: [...pages, { id, panes: [pane] }], pageId: id };
}

export function TerminalPanes({
  selectTerminal,
  showExistingPane,
  onPageSwitch,
  workspace = null,
  onSendToAi,
  worktrees = [],
  onWorkDone,
}: Props) {
  const { t } = useTranslation();
  // ターミナル画面の枠もアプリの外観プリセットに追従させる
  // （明るいテーマでは従来の #faf9f6 がそのまま入る）。
  const theme = useTerminalTheme();
  /**
   * 前回の構成を復元する。壊れていれば null が返るので、その時は従来どおり
   * 「1ページ・1ペイン（claude）」で始める。復元しても PTY はページを
   * 表示するまで開かない（既存の遅延起動のまま）。
   */
  const restored = useRef<SavedLayout | null>(null);
  if (restored.current === null) {
    restored.current = loadTerminalLayout({
      maxPages: MAX_PAGES,
      maxPanes: MAX_PANES,
      knownCliIds: TERMINAL_CLIS.map((c) => c.id),
      isValidEffort,
    });
  }
  const [pages, setPages] = useState<Page[]>(() => {
    const saved = restored.current;
    if (!saved) return [{ id: newKey("page"), panes: [newPane()] }];
    return saved.pages.map((pg) => ({
      id: pg.id,
      panes: pg.panes.map((pn) => ({
        key: pn.key,
        kind: pn.kind,
        cliId: pn.cliId,
        effort: pn.effort,
        savedCwd: pn.cwd ?? null,
      })),
    }));
  });
  const [activePageId, setActivePageId] = useState<string>(
    () => restored.current?.activePageId ?? "",
  );
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  // 初期表示や閉じた直後に activePageId が実在しない場合は先頭ページへ倒す
  const resolvedActiveId = pages.some((p) => p.id === activePageId)
    ? activePageId
    : pages[0].id;
  useEffect(() => {
    // シェルとその入力はそのままに、割り当てた AI の表示だけ更新する。
    const refresh = () => {
      const offices = loadOffices();
      setPages((previous) => {
        let changed = false;
        const next = previous.map((page) => {
          if (!page.owner) return page;
          const current = resolveStaffTerminal(page.owner, offices);
          const staffName = current?.staffName ?? "—";
          if (page.owner.staffName === staffName) return page;
          changed = true;
          return { ...page, owner: { ...page.owner, staffName } };
        });
        return changed ? next : previous;
      });
    };
    window.addEventListener("unicrew:roster", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("unicrew:roster", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  const activeOwner = pages.find((pg) => pg.id === resolvedActiveId)?.owner;
  const lastOrdinary = useRef(resolvedActiveId);
  useLayoutEffect(() => {
    if (!activeOwner) lastOrdinary.current = resolvedActiveId;
  }, [activeOwner, resolvedActiveId]);
  /** ＋AI メニューを開いているペインの key（1つだけ開く） */
  const [aiMenuFor, setAiMenuFor] = useState<string | null>(null);
  /** ＋AI メニューでエフォートを選んでいる最中の CLI（null なら一覧表示）。 */
  const [effortPick, setEffortPick] = useState<TerminalCli | null>(null);
  /** 二度押しで閉じる: 1回押されて「もう一度で閉じる」状態のページ id */
  const [armedClose, setArmedClose] = useState<string | null>(null);
  const armedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  /**
   * ペインごとの「実際に PTY を開いた cwd」。ヘッダー表示用。
   * workspace 切替でも既存ペインの PTY は維持される（2026-08-28 修正）ため、
   * prop の workspace ではなく実際の cwd を表示して嘘をつかない。
   */
  const [paneCwds, setPaneCwds] = useState<Record<string, string | null>>({});
  const paneCwdsRef = useRef(paneCwds);
  paneCwdsRef.current = paneCwds;
  /** 「このペインで切り替える」メニューを開いているペインの鍵 */
  const [switchFor, setSwitchFor] = useState<string | null>(null);
  const switchMenuRef = useRef<HTMLDivElement | null>(null);
  /**
   * 見ていないページで起きたこと（タブのバッジ）。
   * "output" = 新しい出力が来た / "exit" = プロセスが終了した（こちらが優先）。
   * 24 セッションまで持てるのに、これまでタブは本数しか出しておらず、
   * 「裏で終わったか・落ちたか」が分からなかった。
   */
  const [pageActivity, setPageActivity] = useState<
    Record<string, "output" | "exit">
  >({});
  /**
   * ページごとの列・行の比率（分割線のドラッグ結果）。
   * ペイン枚数が変わったら fitFractions が均等へ戻す。
   */
  const [gridFr, setGridFr] = useState<
    Record<string, { colFr?: number[]; rowFr?: number[] }>
  >(() => {
    const saved = restored.current;
    if (!saved) return {};
    const out: Record<string, { colFr?: number[]; rowFr?: number[] }> = {};
    for (const pg of saved.pages) out[pg.id] = { colFr: pg.colFr, rowFr: pg.rowFr };
    return out;
  });
  /**
   * ページごとの「最大化中のペイン」。
   * 🚨 最大化しても他のペインはアンマウントしない（＝PTY を殺さない）。
   * 最大化したペインをグリッド全面に広げて上に重ねるだけ。
   */
  const [maximized, setMaximized] = useState<Record<string, string | null>>({});
  /** ページごとのグリッド要素（分割線のドラッグ量を測るのに使う）。 */
  const gridEls = useRef<Record<string, HTMLDivElement | null>>({});

  // ── タスクランナー（package.json / Makefile / Cargo.toml を読む）────
  const taskScan = useRef(0);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [tasks, setTasks] = useState<DetectedTask[] | null>(null);
  const [tasksLoading, setTasksLoading] = useState(false);
  const tasksMenuRef = useRef<HTMLDivElement>(null);

  // ── シェル統合の案内（こちらからは設定を書き換えない）──────────────
  const [integrationOpen, setIntegrationOpen] = useState(false);
  const [integrationShell, setIntegrationShell] =
    useState<IntegrationShell>("bash");
  const integrationRef = useRef<HTMLDivElement>(null);

  // ── 一斉送信（同じ指示を複数の AI へ同時に投げて見比べる）──────────
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  /** ボタンで開いたときだけ、すぐ書けるように欄を選ぶ（担当のページから戻って出直したときは、打っている端末から奪わない） */
  const broadcastFocus = useRef(false);
  const [broadcastText, setBroadcastText] = useState("");
  /**
   * 送信対象から**外した**ペイン（既定は全部が対象）。
   * 「入っているものを消す」方式にしておくと、ペインを増やしたときに
   * 自動で対象へ入る＝「増やしたのに届かない」という分かりにくい事故を防げる。
   */
  const [broadcastOff, setBroadcastOff] = useState<Record<string, boolean>>({});
  const broadcastTextRef = useRef(broadcastText);
  broadcastTextRef.current = broadcastText;
  const [broadcastBusy, setBroadcastBusy] = useState(false);
  /** いまの文がもう届いたペイン。確認待ちで残した端末にだけ、答えたあとに送り直せるように覚える（文を変えたら忘れる） */
  const [broadcastDone, setBroadcastDone] = useState<string[]>([]);
  /** もう一度送るときの案内と、そのときの並びと送り先。どちらかが変わると、文の番号や「そこにだけ届く」が合わなくなるので出さない */
  const [broadcastNote, setBroadcastNote] = useState<{ order: string; to: string; text: string }>();
  const broadcastBar = useRef<HTMLDivElement>(null);

  // ── 作業の終わりの見分け（ペインごと。出力の止まり方で判断する）──────────
  const detectorsRef = useRef<Map<string, WorkDetector>>(new Map());
  /** AIオフィスとの連動：画面に出た「● Read(…)」の行を、同じ物で何度も知らせないための見張り */
  const toolLinesRef = useRef(new ToolLineWatcher());
  const onWorkDoneRef = useRef(onWorkDone);
  onWorkDoneRef.current = onWorkDone;
  /** ペインの key → 通知に出す名前（描画のたびに更新。tick から読む） */
  const paneLabelsRef = useRef<Map<string, string>>(new Map());
  /** ペインの key → 最近の出力の末尾（確認画面の見張り用・lib/terminal-model.ts） */
  const tailsRef = useRef<Map<string, string>>(new Map());
  /** 落ちたあとの［前の会話を選ぶ］を待っているペイン */
  const resumePendingRef = useRef<Set<string>>(new Set());
  // ペインの中の CLI が終わった回数（押して話す：押してから送るまでに CLI が終わって開き直されたら、新しい相手へは届けない・監査 2026-12-05 第1回）
  const ptyGenRef = useRef<Map<string, number>>(new Map());
  /** ペインごとの、いま送っている文（終わると次を送る） */
  const typingRef = useRef<Map<string, Promise<unknown>>>(new Map());
  /**
   * タイトルで終わりを取れるペイン（Claude Code）。ここに入ったペインは
   * 出力量による推測（WorkDetector）では鳴らさない＝誤報を出さない
   */
  const titleAwareRef = useRef<Set<string>>(new Set());
  /** ペインごとの作業中（眠らせない・落ちたあとの再開が読む＝lib/pane-work-state.ts） */
  const paneWorkRef = useRef(new PaneWorkState());
  useEffect(() => shareWorkingClis(() => {
    const working = paneWorkRef.current.workingKeys(Date.now());
    return pagesRef.current.flatMap((page) => page.panes).filter((pane) => working.includes(pane.key)).map((pane) => pane.cliId ?? pane.kind);
  }), []);
  const guards = useWorkGuards(paneWorkRef.current);
  const dismissCrashRef = useRef(guards.dismissCrashKey);
  dismissCrashRef.current = guards.dismissCrashKey;
  const dismissCrashKey = useCallback((key: string) => dismissCrashRef.current?.(key), []);
  const detectorFor = useCallback((key: string) => {
    let d = detectorsRef.current.get(key);
    if (!d) {
      d = new WorkDetector();
      detectorsRef.current.set(key, d);
    }
    return d;
  }, []);
  const noteOutput = useCallback(
    (key: string, text: string) => {
      detectorFor(key).output(Date.now());
      paneWorkRef.current.output(key, Date.now());
      tailsRef.current.set(key, appendTail(tailsRef.current.get(key) ?? "", text));
      // AIオフィスとの連動：AI が道具を使った行が出たら、そのペインの社員を動かす
      const pane = paneNumberOf(paneLabelsRef.current.get(key));
      if (pane !== null) {
        const hit = toolLinesRef.current.feed(pane, text, Date.now());
        if (hit) publishTerminal({ pane, key, kind: "activity", tool: hit.tool, detail: hit.detail, at: Date.now() });
      }
    },
    [detectorFor],
  );
  const noteInput = useCallback(
    (key: string) => detectorFor(key).input(Date.now()),
    [detectorFor],
  );
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      for (const [key, d] of detectorsRef.current) {
        const worked = d.tick(now);
        const label = paneLabelsRef.current.get(key);
        // 閉じたペインの見分け器は捨てる
        if (label === undefined) {
          detectorsRef.current.delete(key);
          continue;
        }
        if (titleAwareRef.current.has(key)) continue;
        if (worked !== null) onWorkDoneRef.current?.(key, label, worked);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // ── 文を入れて Enter を押す（一斉送信・モデルの一括切替・押して話す・前の会話の選び直しで同じ道）──
  /** 確認の答えを待っている端末か。まだ画面の無いペインは、出力の末尾の記録で見る */
  const waitsForAnswer = useCallback((key: string): boolean => {
    const screen = screenNow(key);
    const tail = tailsRef.current.get(key) ?? "";
    if (screen === null) return isAwaitingChoice(tail) || showsNumberedAsk(tail);
    const pane = pagesRef.current.flatMap((page) => page.panes).find((pn) => pn.key === key);
    return awaitsAnswer(screen, pane?.cliId ?? pane?.kind);
  }, []);
  /**
   * 確認が出ている端末には、文も Enter も入れない（選択中の「はい」を、読まないまま押してしまう）。
   * 文と Enter は分け、文が相手の入力欄に出切ってから押す。続けて届いた Enter は、Claude も Codex も改行として扱い、
   * 文が入力欄に残ったまま始まらない（0.2秒は、出切った直後の Enter も改行にする Codex のため）。
   * 同じペインへは1つずつ送る（文と Enter の間に、ほかの操作の文が入らないように）。
   * 戻り値：sent＝送った／typed＝文だけ入れた（入れるだけの指定・入れた直後に確認が出た）／waiting＝確認待ちなので何も入れていない／
   * changed＝待つ間に CLI が終わった・開き直された（mark は、頼んだ時の世代）。まだ開いていないペインでは例外になる
   */
  const typeLine = useCallback((key: string, line: string,
    { enter = true, mark = ptyGenRef.current.get(key) ?? 0, gone }: { enter?: boolean; mark?: number; gone?: () => boolean } = {}) => {
    /** いま入れない訳。画面を読み切れないときも、確認が隠れているかもしれないので入れない */
    const held = async () => {
      const drawn = await waitUntilDrawn(key);
      if (mark !== (ptyGenRef.current.get(key) ?? 0) || gone?.()) return "changed";
      return drawn && !waitsForAnswer(key) ? null : "waiting";
    };
    const send = async () => {
      const before = await held();
      if (before) return before;
      // 起動待ちのタスクが残っていたら取り消す（送る文と混ざって動かないように）
      cancelPtyTask(ptyIdForPane(key));
      const shown = watchTyping(key, line);
      await ptyWriteText(ptyIdForPane(key), line);
      if (!enter) return "typed";
      await shown();
      await new Promise((r) => setTimeout(r, 200));
      const after = await held();
      if (after) return after === "waiting" ? "typed" : after;
      await ptyWriteText(ptyIdForPane(key), "\r");
      return "sent";
    };
    const turn = (typingRef.current.get(key) ?? Promise.resolve()).then(send);
    typingRef.current.set(key, turn.catch(() => undefined));
    return turn;
  }, [waitsForAnswer]);
  /** 並べた端末へまとめて送る。closed＝まだ開いていない・送る間に終わった */
  const typeToAll = useCallback((panes: readonly Pane[], line: string) => Promise.all(panes.map((pn) =>
    typeLine(pn.key, line).then((r) => (r === "changed" ? "closed" as const : r), () => "closed" as const))), [typeLine]);

  // ── 音声入力の入力先＝マイクを押したペイン ────────────────────────────
  /** そのペインの端末へフォーカスを当てる（各ペインのヘッダーのマイクから呼ぶ）。 */
  const focusPaneForVoice = useCallback((key: string): PttFocus => {
    // 話した「1」が答えになるので、確認が出ている間は開かない
    if (waitsForAnswer(key)) return "waiting";
    const ta = document.querySelector<HTMLTextAreaElement>(
      `[data-pane-key="${CSS.escape(key)}"] textarea.xterm-helper-textarea`,
    );
    if (!ta) return false;
    ta.focus();
    return document.activeElement === ta;
  }, [waitsForAnswer]);

  // ── モデル一括切替（並べた Claude Code へ同じ /model を流す）──────────
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  const modelMenuRef = useRef<HTMLSpanElement>(null);

  /** いま表示中のページ id（イベント側から参照するため ref で持つ）。 */
  const activePageIdRef = useRef<string>("");
  activePageIdRef.current = resolvedActiveId;

  /**
   * ページに未確認の出来事を記録する（exit は output で上書きしない）。
   * 🚨 表示中のページには印を付けない。ページを切り替えた直後は
   * 「子の visible が true になる」より先に出力イベントが届きうるので、
   * ここで弾かないと「見ているページに未確認の印」が残る。
   */
  const markPageActivity = useCallback(
    (pageId: string, kind: "output" | "exit") => {
      if (pageId === activePageIdRef.current) return;
      setPageActivity((prev) => {
        if (prev[pageId] === kind) return prev;
        if (prev[pageId] === "exit" && kind === "output") return prev;
        return { ...prev, [pageId]: kind };
      });
    },
    [],
  );

  /** ページを見た＝バッジを消す。 */
  const clearPageActivity = useCallback((pageId: string) => {
    setPageActivity((prev) => {
      if (!(pageId in prev)) return prev;
      const next = { ...prev };
      delete next[pageId];
      return next;
    });
  }, []);

  /**
   * 構成が変わったら保存する（次回の起動で同じ形に戻すため）。
   * 保存するのは構成と cwd だけ。会話・出力・プロセスは保存しない。
   */
  useEffect(() => {
    // 🚨 保存してよい項目は toSavedLayout に固めてある（initialInput のような
    //    「次回に勝手に走ってしまう値」を保存しないため）。
    // 担当専用のページと、RUNner を映すペインは保存しない（空になったページごと外す）
    const keep = pages
      .filter((pg) => !pg.owner)
      .map((pg) => ({ ...pg, panes: pg.panes.filter((pn) => !pn.run) }))
      .filter((pg) => pg.panes.length > 0);
    if (keep.length === 0) {
      // 読むだけのペインだけが残った＝閉じたターミナルを次の起動で戻さない（古い並びを消す）
      clearTerminalLayout();
      return;
    }
    const selected = keep.some((pg) => pg.id === lastOrdinary.current) ? lastOrdinary.current : keep[0].id;
    saveTerminalLayout(toSavedLayout(keep, paneCwds, gridFr, selected));
  }, [pages, paneCwds, resolvedActiveId, gridFr]);

  /**
   * 🚨 いま表示されているページのバッジは必ず消す。
   * タブのクリックだけで消していると、**アクティブなページを閉じた**ときに
   * 先頭ページへ自動で倒れる経路（resolvedActiveId のフォールバック）を通らず、
   * 「見ているのにバッジが残り、次に別ページへ移った瞬間に未確認の印が復活する」
   * ＝一度も起きていない出来事を知らせる嘘のバッジになる。
   */
  useEffect(() => {
    clearPageActivity(resolvedActiveId);
  }, [resolvedActiveId, clearPageActivity]);

  const isWindows =
    typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");
  const clis = availableTerminalClis(isWindows);

  // 外側クリックで ＋AI メニューを閉じる
  useEffect(() => {
    if (!aiMenuFor) return;
    const onDoc = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) {
        setAiMenuFor(null);
        setEffortPick(null);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [aiMenuFor]);

  // 外側クリックで「このペインで切り替える」メニューを閉じる
  useEffect(() => {
    if (!switchFor) return;
    const onDoc = (e: MouseEvent) => {
      if (!switchMenuRef.current?.contains(e.target as Node)) setSwitchFor(null);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [switchFor]);

  // アンマウント時に二度押しタイマーを掃除
  useEffect(
    () => () => {
      if (armedTimerRef.current) clearTimeout(armedTimerRef.current);
    },
    [],
  );

  const handleSplit = useCallback(
    (
      pageId: string,
      kind: "claude" | "shell" = "claude",
      cliId?: string,
      effort?: string,
    ) => {
      setPages((prev) =>
        prev.map((pg) => {
          if (pg.id !== pageId) return pg;
          if (pg.owner || pg.panes.length >= MAX_PANES) return pg;
          return { ...pg, panes: [...pg.panes, newPane(kind, cliId, effort)] };
        }),
      );
      setAiMenuFor(null);
      setEffortPick(null);
    },
    [],
  );

  const handleSplitCli = useCallback(
    (pageId: string, cli: TerminalCli, effort?: string) => {
      // claude は従来経路（完全互換）。他 CLI は shell 扱い + command 上書き。
      // 🚨 エフォート未指定なら、どちらも従来と 1 バイトも同じ引数で起動する。
      const level = isValidEffort(cli.id, effort) ? effort : undefined;
      if (cli.id === "claude") handleSplit(pageId, "claude", "claude", level);
      else handleSplit(pageId, "shell", cli.id, level);
    },
    [handleSplit],
  );

  /**
   * ペインの起動コマンドを決める。
   * 🚨 claude でエフォート未指定のときは **undefined を返す**（＝ command prop を
   * 渡さない＝従来の起動経路そのまま）。ここを常に返す実装にすると、
   * 既存ユーザーの claude ペインの起動経路が静かに変わってしまう。
   */
  const paneCommand = useCallback(
    (pane: Pane): { program: string; args?: string[] } | undefined =>
      paneLaunchCommand(pane.kind, pane.cliId, pane.effort, (id) =>
        terminalLaunchDef(id, typeof navigator !== "undefined" && navigator.userAgent.includes("Windows")),
      ),
    [],
  );

  const forgetPaneCwds = useCallback((keys: string[]) => {
    if (keys.length === 0) return;
    setPaneCwds((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const k of keys) {
        if (k in next) {
          delete next[k];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  /**
   * いま表示しているページの、送信対象になっているペイン。
   * 🚨 対象は**アクティブページに限る**。裏ページまで送ると、見ていない
   * ターミナルに勝手に指示が流れて気づけない（24 セッション持てるため）。
   */
  const broadcastPanes = pages.find((pg) => pg.id === resolvedActiveId)?.panes ?? [];
  /** done＝いまの文がもう届いたペイン */
  const broadcastTo = (done: string[]) => broadcastPanes.filter((pn) => !broadcastOff[pn.key] && !done.includes(pn.key) && !pn.run);
  const broadcastTargets = broadcastTo(broadcastDone);
  /** 送っている処理が、送り終わったときの送り先を読む（送っている間に変えられるため） */
  const broadcastToNow = useRef(broadcastTo);
  broadcastToNow.current = broadcastTo;

  /** 選んだペインへ同じ文を送る。確認の答えを待っている端末には送らず、どれかを知らせて文を残す。 */
  const sendBroadcast = useCallback(async () => {
    let text = broadcastText.trim();
    if (!text || broadcastBusy || activeOwner) return;
    // 見えない文字は、ターミナルへの貼り付けと同じく送る前に聞く（一斉送信は全部のペインに届くため）
    const hidden = findHiddenChars(text);
    if (hidden.length > 0) {
      const choice = await askPasteGuard(text, hidden);
      if (choice === "cancel") return;
      if (choice === "strip") text = stripHiddenChars(text).trim();
      if (!text) return;
    }
    const panes = pages.find((pg) => pg.id === resolvedActiveId)?.panes ?? [];
    const targets = panes.filter((pn) => !broadcastOff[pn.key] && !broadcastDone.includes(pn.key) && !pn.run);
    if (targets.length === 0) return;
    setBroadcastBusy(true);
    // 送っている間に次の文を打ち始めても消さないように、欄は先に空ける
    setBroadcastText("");
    setBroadcastNote(undefined);
    // まだ一度も表示していないペインは PTY が開いていない＝失敗する。黙って落とさず、件数として出す。
    const results = await typeToAll(targets, text);
    setBroadcastBusy(false);
    const of = (result: (typeof results)[number]) => targets.filter((_, i) => results[i] === result);
    // 送っている間にページを切り替えていたら、文を戻さない（欄はいまのページへ送る欄なので、別の端末に届いてしまう）
    const moved = activePageIdRef.current !== resolvedActiveId;
    // 番号は、送ったページのいまの並びで言う（送っている間に閉じたターミナルは言わない）
    const order = (pagesRef.current.find((pg) => pg.id === resolvedActiveId)?.panes ?? []).map((pn) => pn.key);
    const here = (list: typeof targets) => list.filter((pn) => order.includes(pn.key));
    const numbers = (list: typeof targets) => list.map((pn) => order.indexOf(pn.key) + 1).join(", ");
    const [waiting, typed, ok, ng] = [here(of("waiting")), here(of("typed")), of("sent").length, of("closed").length];
    const again = waiting.length > 0 && !moved && broadcastTextRef.current === "";
    const done = again ? [...broadcastDone, ...targets.filter((pn) => !waiting.includes(pn)).map((pn) => pn.key)] : [];
    if (again) setBroadcastText(text);
    setBroadcastDone(done);
    // もう一度押すと、送らなかったターミナルにだけ届くか（送っている間に、送り先を変えていることがある）
    const to = paneKeys(waiting);
    const only = again && paneKeys(broadcastToNow.current(done)) === to;
    const result = (next: string) => [
      ng > 0 ? t("terminal.broadcastSentPartial", { n: ok, ng }) : ok > 0 ? t("terminal.broadcastSent", { n: ok }) : "",
      waiting.length > 0 ? t("terminal.broadcastWaiting", { n: waiting.length, panes: numbers(waiting) }) + next : "",
      typed.length > 0 ? t("terminal.broadcastTyped", { panes: numbers(typed) }) : "",
      moved && waiting.length + typed.length > 0 ? t("terminal.broadcastMoved") : "",
    ].filter(Boolean);
    // もう一度押してもらう案内は、欄の下にだけ出す（右下だと送信のボタンに重なり、送り先を変えても消えない）。欄が見えていなければ、送っていないことだけを右下にも出す
    if (only) setBroadcastNote({ order: order.join(), to, text: result(t("terminal.broadcastAgain")).join(" ") });
    if (!only || !isOnTop(broadcastBar.current)) showToast(result(moved || again ? "" : t("terminal.broadcastNotKept")).join("\n"), ok === targets.length ? "info" : "error");
  }, [
    broadcastText,
    broadcastBusy,
    activeOwner,
    pages,
    resolvedActiveId,
    broadcastOff,
    broadcastDone,
    typeToAll,
    t,
  ]);

  /** いま表示しているページの Claude Code ペイン（モデル一括切替の対象）。 */
  const modelSplit = splitModelTargets(
    pages.find((pg) => pg.id === resolvedActiveId)?.panes ?? [],
  );

  /**
   * 表示中ページの Claude Code 全部へ `/model <別名>` を流す。
   * 🚨 対象は一斉送信と同じく**アクティブページに限る**（見ていないターミナルを変えない）。
   * 確認の答えを待っている端末には送らない（typeLine）。
   */
  const switchAllModels = useCallback(
    async (model: TerminalModelChoice) => {
      if (modelBusy) return;
      const panes = pages.find((pg) => pg.id === resolvedActiveId)?.panes ?? [];
      const { targets, skipped } = splitModelTargets(panes);
      setModelMenuOpen(false);
      if (targets.length === 0) {
        showToast(t("terminal.modelSwitchNoTarget"), "error");
        return;
      }
      setModelBusy(true);
      const line = modelCommand(model);
      // ペイン同士は並列に送る（6枚を順に待つと遅い）。まだ一度も表示していないペインは PTY が開いていない
      const results = await typeToAll(targets, line);
      setModelBusy(false);
      const ok = results.filter((r) => r === "sent").length;
      const ng = results.filter((r) => r === "closed").length;
      const waiting = results.filter((r) => r === "waiting").length;
      const typed = targets.filter((_, i) => results[i] === "typed").map((pn) => panes.indexOf(pn) + 1);
      if (waiting === results.length) {
        showToast(t("terminal.modelSwitchAllWaiting", { n: waiting }), "error");
        return;
      }
      showToast(
        [
          ng > 0 ? t("terminal.modelSwitchedPartial", { n: ok, ng, model }) : ok > 0 ? t("terminal.modelSwitched", { n: ok, model }) : "",
          skipped > 0 ? t("terminal.modelSwitchSkipped", { n: skipped }) : "",
          waiting > 0 ? t("terminal.modelSwitchWaiting", { n: waiting }) : "",
          typed.length > 0 ? t("terminal.broadcastTyped", { panes: typed.join(", ") }) : "",
        ].filter(Boolean).join(" "),
        ok === results.length ? "info" : "error",
      );
    },
    [modelBusy, pages, resolvedActiveId, t, typeToAll],
  );

  /**
   * ワークスペースから実行できるタスクを探す（読むだけ・実行はしない）。
   * 見つからなければ空配列。失敗しても例外は投げない（ターミナルを壊さない）。
   */
  const scanTasks = useCallback(async (ws: string | null) => {
    const generation = ++taskScan.current;
    const current = () => taskScan.current === generation;
    if (!ws) {
      setTasks([]);
      return;
    }
    setTasksLoading(true);
    try {
      const entries = await listDirectory(ws);
      if (!current()) return;
      const names = entries.filter((e) => !e.is_dir).map((e) => e.name);
      const has = (n: string) =>
        names.some((x) => x.toLowerCase() === n.toLowerCase());
      const read = async (n: string) => {
        if (!current()) return null;
        try {
          return await readTextFile(`${ws}/${n}`);
        } catch (error) {
          if (current()) console.warn("タスクのファイルを読めませんでした", n, error);
          return null;
        }
      };
      const found: DetectedTask[] = [];
      if (has("package.json")) {
        const text = await read("package.json");
        if (text) {
          found.push(...sortTasks(parsePackageScripts(text, packageManagerFrom(names))));
        }
      }
      if (has("Makefile")) {
        const text = await read("Makefile");
        if (text) found.push(...sortTasks(parseMakefileTargets(text)));
      }
      if (has("Cargo.toml")) {
        const text = await read("Cargo.toml");
        if (text) found.push(...cargoTasks(text));
      }
      if (current()) setTasks(found);
    } catch (error) {
      if (current()) {
        console.warn("タスクを確認できませんでした", error);
        setTasks([]);
      }
    } finally {
      if (current()) setTasksLoading(false);
    }
  }, []);

  // 以前の作業場所から遅れて届く候補を、新しい場所のメニューに混ぜない。
  useLayoutEffect(() => {
    taskScan.current++;
    setTasksOpen(false);
    setTasksLoading(false);
    setTasks(null);
  }, [workspace]);

  // 外側クリックでシェル統合の案内を閉じる
  useEffect(() => {
    if (!integrationOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!integrationRef.current?.contains(e.target as Node)) {
        setIntegrationOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [integrationOpen]);

  // 外側クリックでモデル一括切替のメニューを閉じる
  useEffect(() => {
    if (!modelMenuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!modelMenuRef.current?.contains(e.target as Node)) setModelMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [modelMenuOpen]);

  // 外側クリックでタスク一覧を閉じる
  useEffect(() => {
    if (!tasksOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!tasksMenuRef.current?.contains(e.target as Node)) setTasksOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [tasksOpen]);

  /** タスクを新しいシェルのペインで実行する（クリックしたときだけ走る）。 */
  const runTask = useCallback(
    (pageId: string, command: string) => {
      if (!workspace || tasksLoading || !tasks?.some((task) => task.command === command)) return;
      setPages((prev) =>
        prev.map((pg) => {
          if (pg.id !== pageId) return pg;
          if (pg.owner || pg.panes.length >= MAX_PANES) return pg;
          return {
            ...pg,
            panes: [
              ...pg.panes,
              { ...newPane("shell"), savedCwd: workspace, initialInput: command },
            ],
          };
        }),
      );
      setTasksOpen(false);
    },
    [workspace, tasksLoading, tasks],
  );

  /**
   * 指定した作業場（worktree）で新しいシェルのペインを開く。
   * cwd は「開く瞬間」に固定される既存の仕組みに、初期 cwd として渡すだけ。
   */
  const openInWorktree = useCallback((pageId: string, path: string) => {
    setPages((prev) =>
      prev.map((pg) => {
        if (pg.id !== pageId) return pg;
        if (pg.owner || pg.panes.length >= MAX_PANES) return pg;
        return {
          ...pg,
          panes: [...pg.panes, { ...newPane("shell"), savedCwd: path }],
        };
      }),
    );
    setAiMenuFor(null);
    setEffortPick(null);
  }, []);

  /** ペインの最大化を切り替える（同じペインをもう一度押すと元に戻る）。 */
  const toggleMaximize = useCallback((pageId: string, key: string) => {
    setMaximized((prev) => ({
      ...prev,
      [pageId]: prev[pageId] === key ? null : key,
    }));
  }, []);

  const handleClosePane = useCallback(
    async (pageId: string, key: string, button: HTMLButtonElement) => {
      const page = pagesRef.current.find((pg) => pg.id === pageId);
      const pane = page?.panes.find((p) => p.key === key);
      const label = paneLabelsRef.current.get(key);
      if (!pane || !page || page.panes.length < 2 || !label) return;
      // 作業表示だけでは子プロセスの有無が分からない。本人が設定で外すまでは確認する。
      if (askBefore(loadSettings(), "confirmTerminalClose") && !await askUser(t("terminal.closePaneCheck", { name: label }), {
        ok: t("terminal.stopPane"), cancel: t("common.cancel"),
      })) return;
      const latest = pagesRef.current.find((pg) => pg.id === pageId);
      if (!button.isConnected || activePageIdRef.current !== pageId || !latest || latest.panes.length < 2 ||
          !latest.panes.includes(pane) || paneLabelsRef.current.get(key) !== label) return;
      // 閉じたペインの作業見分けを止める（閉じた後に「終わりました」と鳴らさない）
      // AIオフィスには終わりを知らせる（閉じたペインの社員が、作業中・待ちのまま残らないように）
      const closedNumber = paneNumberOf(paneLabelsRef.current.get(key));
      if (closedNumber !== null) publishTerminal({ pane: closedNumber, key, kind: "stop", at: Date.now() });
      paneLabelsRef.current.delete(key);
      detectorsRef.current.delete(key);
      tailsRef.current.delete(key);
      titleAwareRef.current.delete(key);
      paneWorkRef.current.forget(key);
      setPages((prev) =>
        prev.map((pg) => {
          if (pg.id !== pageId) return pg;
          // 最後の 1 ペインは閉じない（必ず 1 つ残す）。
          if (pg.panes.length <= 1) return pg;
          return { ...pg, panes: pg.panes.filter((p) => p.key !== key) };
        }),
      );
      forgetPaneCwds([key]);
      // 最大化中のペインを閉じたら最大化も解除する
      //（残さないと「1 枚も最大化していないのに全面表示」に見える）
      setMaximized((prev) =>
        prev[pageId] === key ? { ...prev, [pageId]: null } : prev,
      );
    },
    [forgetPaneCwds, t],
  );

  const opening = useRef(false);
  const onPageSwitchRef = useRef(onPageSwitch);
  onPageSwitchRef.current = onPageSwitch;
  useLayoutEffect(() => { opening.current = false; }, [pages]);
  // 通知では端末を新しく作らず、同じペインが残っているときだけ開く。
  useImperativeHandle(showExistingPane, () => (key: string) => {
    const page = pages.find((p) => p.panes.some((pane) => pane.key === key));
    if (!page || opening.current || (page.owner && !currentStaffTerminal(page.owner, loadOffices()))) return false;
    setArmedClose(null);
    setActivePageId(page.id);
    setMaximized((prev) => prev[page.id] && prev[page.id] !== key ? { ...prev, [page.id]: null } : prev);
    // 画面の切り替え（ターミナルの表示）が次の描画に間に合わないことがあるので、見えるまで数フレーム待って当てる
    let frames = 0;
    const focusPane = () => {
      const pane = document.querySelector<HTMLElement>(`[data-pane-key="${CSS.escape(key)}"]`);
      // タイトル側に印を付ける。返事待ちの入力欄には触れない。
      if (pane?.getClientRects().length) pane.focus({ preventScroll: true });
      else if (++frames < 30) requestAnimationFrame(focusPane);
    };
    requestAnimationFrame(focusPane);
    return true;
  });
  useImperativeHandle(selectTerminal, (): SelectTerminal => (owner) => {
    if (opening.current) return false;
    const found = owner
      ? pages.find((pg) => pg.owner && sameStaffTerminal(pg.owner, owner))
      : pages.find((pg) => !pg.owner && pg.id === lastOrdinary.current) ?? pages.find((pg) => !pg.owner);
    if (!found && (!owner || pages.length >= MAX_PAGES)) return false;
    setArmedClose(null);
    setAiMenuFor(null);
    setModelMenuOpen(false);
    setTasksOpen(false);
    setIntegrationOpen(false);
    // 一斉送信の書きかけはそのまま。担当用ページでは対象に入れず、入力欄も隠す。
    if (found) {
      setActivePageId(found.id);
      if (owner && (found.owner?.staffName !== owner.staffName || found.owner.target.name !== owner.target.name)) {
        setPages((prev) => prev.map((pg) => pg.id === found.id ? { ...pg, owner } : pg));
      }
    } else if (owner) {
      const pg: Page = { id: newKey("page"), owner, panes: [{ ...newPane("shell"), savedCwd: owner.target.workspace }] };
      opening.current = true;
      setPages((prev) => [...prev, pg]);
      setActivePageId(pg.id);
    }
    return true;
  }, [pages]);

  const canClosePage = (pg: Page) => !!pg.owner || pages.filter((p) => !p.owner).length > 1;

  /**
   * 開いているペインの中で AI を切り替える（新しいペインは増やさない）。
   * 同じ場所・同じ作業フォルダで、選んだ AI を開き直す。いまのペインの会話は終わる（PTY は閉じる）。
   * 🚨 鍵（key）は新しくする。同じ鍵のまま中身だけ替えると、押して話すの送り先・作業の見分け・世代が前の AI のまま残る
   */
  const handleSwitchCli = useCallback(
    (pageId: string, key: string, cli: TerminalCli | null) => {
      // 担当専用のページは、その担当のシェルだけ。ほかの AI に置き換えない
      if (pagesRef.current.find((pg) => pg.id === pageId)?.owner) return;
      const closedNumber = paneNumberOf(paneLabelsRef.current.get(key));
      if (closedNumber !== null) publishTerminal({ pane: closedNumber, key, kind: "stop", at: Date.now() });
      paneLabelsRef.current.delete(key);
      detectorsRef.current.delete(key);
      tailsRef.current.delete(key);
      titleAwareRef.current.delete(key);
      // 前の AI の「作業中」と「前の会話を選ぶ」の待ちを、新しい AI に引き継がない
      paneWorkRef.current.forget(key);
      resumePendingRef.current.delete(key);
      dismissCrashKey(key);
      const cwd = paneCwdsRef.current[key];
      const fresh =
        cli === null
          ? newPane("shell")
          : cli.id === "claude"
            ? newPane("claude", "claude")
            : newPane("shell", cli.id);
      setPages((prev) =>
        prev.map((pg) => {
          if (pg.id !== pageId || pg.owner) return pg;
          return {
            ...pg,
            panes: pg.panes.map((p) =>
              p.key === key ? { ...fresh, savedCwd: cwd ?? p.savedCwd ?? null } : p,
            ),
          };
        }),
      );
      forgetPaneCwds([key]);
      setMaximized((prev) =>
        prev[pageId] === key ? { ...prev, [pageId]: fresh.key } : prev,
      );
      setSwitchFor(null);
    },
    [forgetPaneCwds, dismissCrashKey],
  );

  const handleAddPage = useCallback(() => {
    if (opening.current || pages.length >= MAX_PAGES) return;
    opening.current = true;
    const pg: Page = { id: newKey("page"), panes: [newPane()] };
    setPages((prev) => [...prev, pg]);
    setActivePageId(pg.id);
    onPageSwitch?.(null);
  }, [pages.length, onPageSwitch]);

  /**
   * AIオフィスの「この仕事に入る」：RUNner の仕事の作業フォルダで、同じ会話の続きを開く。
   * いま見ているページに空きがあればそこへ、無ければ新しいページへ足す（どちらも無理なら知らせて何もしない）。
   * コマンドは run-resume.ts で形を確かめた物だけが届く。開いたペインは保存しない（initialInput は保存しない作り）。
   */
  // 押して話す（右Alt・2026-12-05）の送り先：ターミナルのペインごとに登録する（RUNner の仕事を映すペインは RunPane が自分で登録する）。
  //   文を打ってから少し待って Enter（同じ書き込みに Enter を混ぜると、Claude の入力欄が貼り付けの改行として受けて送られない）
  //   ふつうのシェル（AI の CLI ではない）には Enter を押さない＝話した言葉がそのままコマンドとして動かないように、入れるだけ
  const paneKeysSig = pages
    .flatMap((pg) => pg.panes.filter((pn) => !pn.run).map((pn) => `${pn.key}${pn.kind === "shell" && !pn.cliId ? "!" : ""}`))
    .join("|");
  useEffect(() => {
    const keys = paneKeysSig ? paneKeysSig.split("|") : [];
    const offs = keys.map((sig) => {
      const plainShell = sig.endsWith("!");
      const key = plainShell ? sig.slice(0, -1) : sig;
      return registerPttTarget(
        `pane:${key}`,
        "terminal",
        async (text, send, mark) => {
          const line = oneLine(text);
          try {
            if (!line) return mark !== undefined && mark !== (ptyGenRef.current.get(key) ?? 0) ? "changed" : waitsForAnswer(key) ? "waiting" : false;
            // 待っている間に CLI が終わって開き直された＝新しい相手へは入れない・Enter も送らない（mark はマイクを押した時の世代）
            const result = await typeLine(key, line, { enter: send && !plainShell, mark: mark as number | undefined });
            if (result === "typed") return "inserted";
            if (result !== "sent") return result;
            try { bumpSendCount(window.localStorage); } catch { /* 数えられなくても困らない */ }
            return true;
          } catch {
            // まだ一度も表示していないペイン（PTY が開いていない）
            return false;
          }
        },
        () => ptyGenRef.current.get(key) ?? 0,
        () => {
          const n = paneNumberOf(paneLabelsRef.current.get(key));
          return n === null ? null : t("ptt.target.terminalN", { n });
        },
        // ふつうのシェルは入れるだけ（Enter は押さない）
        () => plainShell,
        () => focusPaneForVoice(key),
      );
    });
    return () => offs.forEach((off) => off());
  }, [paneKeysSig, t, typeLine, waitsForAnswer, focusPaneForVoice]);
  useEffect(() => {
    return onResumePane((req) => {
      // 担当の端末を会話に並べている途中でも、通常のページへ移ってから開く
      if (opening.current) return false;
      const pane: Pane = { ...newPane("shell"), savedCwd: req.cwd, initialInput: req.command };
      const placed = placePane(pagesRef.current, pane, lastOrdinary.current);
      if (!placed) {
        showToast(t("terminal.resumeFull"), "error");
        return false;
      }
      pagesRef.current = placed.pages;
      // 更新は「その時点の最新」に対して同じ置き方をやり直す（同じ回に届いたほかの更新を消さない）
      setPages((prev) => placePane(prev, pane, lastOrdinary.current, placed.pageId)?.pages ?? prev);
      // 別のペインを最大化したままだと、開いた続きが裏に隠れて触れず、起動した端末へ焦点も移らない
      setMaximized((prev) => (prev[placed.pageId] ? { ...prev, [placed.pageId]: null } : prev));
      setActivePageId(placed.pageId);
      onPageSwitchRef.current?.(null);
      return true;
    });
  }, [t]);

  // RUNner の仕事は、ここ（ターミナル）ではなくサイドバーの「RUNner」の画面に流す（components/RunnerView.tsx）

  /** ページを閉じる（既定は二度押しで確認）。閉じるとそのページの全 PTY が終了する。 */
  const handleClosePage = useCallback(
    (pageId: string) => {
      if (armedClose !== pageId && askBefore(loadSettings(), "confirmTerminalClose")) {
        setArmedClose(pageId);
        if (armedTimerRef.current) clearTimeout(armedTimerRef.current);
        armedTimerRef.current = setTimeout(() => {
          armedTimerRef.current = null;
          setArmedClose(null);
        }, 3000);
        return;
      }
      if (armedTimerRef.current) {
        clearTimeout(armedTimerRef.current);
        armedTimerRef.current = null;
      }
      setArmedClose(null);
      // 監査LOW（2026-08-28 Codex）: updater を純粋に保つため、削除対象の
      // pane key 回収と activePageId の切替は updater の外で行う。
      // 🚨 閉じるペインは、いま見えている一覧から updater の外で決める。
      //    updater の中で代入すると、React が updater を後で動かしたとき空のまま下へ進み、
      //    作業中の印・AIオフィスへの終わりの知らせが残っていた（2026-12-13 監査）
      if (pages.length <= 1) return; // 最後の 1 ページは閉じない
      const target = pages.find((p) => p.id === pageId);
      if (!target || (!target.owner && pages.filter((p) => !p.owner).length <= 1)) return;
      const closedKeys: string[] = target.panes.map((p) => p.key);
      setPages((prev) => (prev.length <= 1 ? prev : prev.filter((p) => p.id !== pageId)));
      if (closedKeys.length > 0) {
        // AIオフィスに終わりを知らせる（閉じたページの社員が、作業中・待ちのまま残らないように）
        for (const key of closedKeys) {
          // 作業中の印を外す（残すとスリープを止め続け、落ちたときの一覧にも出る）
          paneWorkRef.current.forget(key);
          const n = paneNumberOf(paneLabelsRef.current.get(key));
          if (n !== null) publishTerminal({ pane: n, key, kind: "stop", at: Date.now() });
          paneLabelsRef.current.delete(key);
        }
        forgetPaneCwds(closedKeys);
        clearPageActivity(pageId);
        // 閉じたページの参照・比率・最大化状態を残さない
        //（DOM 参照を持ち続けると、外した要素が解放されない）
        delete gridEls.current[pageId];
        setGridFr((prev) => {
          if (!(pageId in prev)) return prev;
          const next = { ...prev };
          delete next[pageId];
          return next;
        });
        setMaximized((prev) => {
          if (!(pageId in prev)) return prev;
          const next = { ...prev };
          delete next[pageId];
          return next;
        });
        // 別の担当を誤って表示しないよう、直前の通常ページへ戻す。
        if (resolvedActiveId === pageId) onPageSwitch?.(null);
        const ordinary = pages.filter((pg) => !pg.owner && pg.id !== pageId);
        const next = ordinary.find((pg) => pg.id === lastOrdinary.current) ?? ordinary[0];
        setActivePageId((cur) => (cur === pageId ? next.id : cur));
      }
    },
    [armedClose, forgetPaneCwds, clearPageActivity, pages, resolvedActiveId, onPageSwitch],
  );

  // 前回、作業の途中で止まったペイン（今の構成にあるものだけ）
  const crashedPanes = guards.crashedKeys.flatMap((key) => {
    for (const pg of pages) {
      const idx = pg.panes.findIndex((p) => p.key === key);
      if (idx < 0) continue;
      const p = pg.panes[idx];
      const isClaude = p.kind === "claude" && (!p.cliId || p.cliId === "claude");
      const name = p.cliId && p.cliId !== "claude" ? terminalCliById(p.cliId)?.label ?? p.cliId : "Claude";
      return [{ key, canPick: isClaude, label: `${idx + 1}. ${name}` }];
    }
    return [];
  });

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0" style={{ backgroundColor: theme.background }}>
      <CrashBanner
        panes={crashedPanes}
        onPick={(key) => {
          // 本人が押したときだけ、Claude の会話の選び画面を開く（最新を自動で開かない・続きの指示は送らない）
          // まだ表示していないページのペインは PTY が開いていないので、そのページを出し、
          // Claude が立ち上がった（画面に何か出た）のを待ち、少し置いてから入れる。入れられたペインだけ帯から外す
          // 同じペインで待っている間にもう一度押されても、2回入れない
          if (resumePendingRef.current.has(key)) return;
          resumePendingRef.current.add(key);
          // 待つ間に端末が終わった・開き直されたら入れない（立ち上がりきる前の新しい端末に届いてしまう）
          const mark = ptyGenRef.current.get(key) ?? 0;
          const pg = pages.find((p) => p.panes.some((pn) => pn.key === key));
          if (pg) {
            setActivePageId(pg.id);
            onPageSwitch?.(pg.owner ?? null);
          }
          void (async () => {
            try {
              let seenAt: number | null = null;
              for (let i = 0; i < 40; i++) {
                // 待っている間に、このペインの AI が切り替えられた
                if (!resumePendingRef.current.has(key)) return;
                if (seenAt === null && tailsRef.current.has(key)) seenAt = Date.now();
                if (seenAt !== null && Date.now() - seenAt >= 2000) {
                  try {
                    const result = await typeLine(key, "/resume", { mark, gone: () => !resumePendingRef.current.has(key) });
                    // 確認が出ているときは送らずに止める（Enter がその確認に答えてしまう）
                    if (result === "sent") guards.dismissCrashKey(key);
                    else if (result === "typed") showToast(t("terminal.broadcastTyped", { panes: paneNumberOf(paneLabelsRef.current.get(key)) ?? "" }), "error");
                    else if (result === "waiting") showToast(t("crashResume.pickBusy"), "error");
                    else if (resumePendingRef.current.has(key)) showToast(t("crashResume.pickFailed"), "error");
                    return;
                  } catch {
                    /* まだ開いていない。少し待って試す */
                  }
                }
                await new Promise((r) => setTimeout(r, 500));
              }
              showToast(t("crashResume.pickFailed"), "error");
            } finally {
              resumePendingRef.current.delete(key);
            }
          })();
        }}
        onDismiss={guards.dismissCrash}
      />
      {/* ページタブバー */}
      <div data-terminal-pages className="shrink-0 min-h-7 px-2 flex flex-wrap items-center gap-1 border-b border-[var(--color-border)] bg-[var(--color-surface)]">
        {pages.map((pg, i) => {
          const isActive = pg.id === resolvedActiveId;
          const isArmed = armedClose === pg.id;
          const activity = pageActivity[pg.id];
          return (
            <span
              key={pg.id}
              data-terminal-page
              className={`inline-flex items-center rounded-md border text-[11px] transition ${
                isActive
                  ? "bg-[var(--color-accent)] text-white border-[var(--color-accent)]"
                  : "bg-[var(--color-panel,var(--color-bg))] text-[var(--color-muted)] border-[var(--color-border)] hover:bg-[var(--color-surface)]"
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setActivePageId(pg.id);
                  onPageSwitch?.(pg.owner ?? null);
                  clearPageActivity(pg.id);
                }}
                className="pl-2 pr-1 py-0.5 inline-flex items-center gap-1"
                title={
                  activity === "exit"
                    ? t("terminal.pageTabExited", { n: i + 1 })
                    : activity === "output"
                      ? t("terminal.pageTabOutput", { n: i + 1 })
                      : t("terminal.pageTabTitle", { n: i + 1 })
                }
              >
                <SquareTerminal size={11} />
                {i + 1}
                {pg.owner && <bdi className="max-w-20 truncate" title={pg.owner.staffName}>{pg.owner.staffName}</bdi>}
                <span
                  className={`px-1 rounded-full text-[9.5px] font-mono ${
                    isActive ? "bg-white/25" : "bg-[var(--color-surface)]"
                  }`}
                >
                  {pg.panes.length}
                </span>
                {/* 見ていない間の出来事。赤=終了（落ちた）／橙=新しい出力 */}
                {!isActive && activity && (
                  <span
                    aria-hidden
                    className={`h-1.5 w-1.5 rounded-full ${
                      activity === "exit" ? "bg-red-500" : "bg-amber-500"
                    }`}
                  />
                )}
              </button>
              {canClosePage(pg) && (
                <button
                  type="button"
                  onClick={() => handleClosePage(pg.id)}
                  className={`px-1 py-0.5 rounded-r-md transition ${
                    isArmed
                      ? "bg-red-500 text-white"
                      : isActive
                        ? "hover:bg-white/20"
                        : "hover:bg-red-50 hover:text-red-500"
                  }`}
                  title={
                    isArmed
                      ? t("terminal.closePageConfirm")
                      : t("terminal.closePageTitle")
                  }
                >
                  <X size={11} />
                </button>
              )}
            </span>
          );
        })}
        {!activeOwner && <>
        {/* シェル統合の案内（貼り付けてもらう。こちらからは書き換えない） */}
        <span className="relative ml-auto">
          <button
            type="button"
            onClick={() => setIntegrationOpen((v) => !v)}
            className={`p-1 rounded transition ${
              integrationOpen
                ? "bg-[var(--color-accent)] text-white"
                : "text-[var(--color-muted)] hover:bg-[var(--color-surface)] hover:text-[var(--color-text)]"
            }`}
            title={t("terminal.integrationTitle")}
            aria-label={t("terminal.integrationTitle")}
            aria-pressed={integrationOpen}
          >
            <Plug size={13} />
          </button>
          {integrationOpen && (
            <div
              ref={integrationRef}
              className="absolute right-0 top-full mt-1 w-[420px] rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg z-50 p-2"
            >
              <div className="text-[11.5px] text-[var(--color-text)]">
                {t("terminal.integrationHeading")}
              </div>
              <div className="mt-1 text-[10.5px] leading-relaxed text-[var(--color-muted)]">
                {t("terminal.integrationBody")}
              </div>
              <div className="mt-1.5 flex items-center gap-1">
                {(["bash", "zsh", "powershell"] as IntegrationShell[]).map(
                  (sh) => (
                    <button
                      key={sh}
                      type="button"
                      onClick={() => setIntegrationShell(sh)}
                      className={`rounded-full border px-2 py-0.5 text-[10.5px] transition ${
                        integrationShell === sh
                          ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-white"
                          : "border-[var(--color-border)] text-[var(--color-muted)] hover:bg-[var(--color-bg)]"
                      }`}
                    >
                      {sh}
                    </button>
                  ),
                )}
                <button
                  type="button"
                  onClick={() => {
                    const text = integrationSnippet(integrationShell);
                    if (!copyTextSync(text)) void writeClipboardText(text);
                    showToast(t("terminal.integrationCopied"));
                  }}
                  className="ml-auto inline-flex items-center gap-1 rounded border border-[var(--color-border)] px-1.5 py-0.5 text-[10.5px] text-[var(--color-text)] transition hover:bg-[var(--color-bg)]"
                >
                  <Copy size={10} />
                  {t("terminal.integrationCopy")}
                </button>
              </div>
              <pre className="mt-1.5 max-h-[220px] overflow-auto rounded border border-[var(--color-border)] bg-[var(--color-bg)] p-2 font-mono text-[10px] leading-relaxed text-[var(--color-text)] whitespace-pre">
                {integrationSnippet(integrationShell)}
              </pre>
            </div>
          )}
        </span>

        {/* タスク（package.json / Makefile / Cargo.toml から拾う） */}
        <span className="relative">
          <button
            type="button"
            onClick={() => {
              const next = !tasksOpen;
              setTasksOpen(next);
              if (next) void scanTasks(workspace);
            }}
            className={`p-1 rounded transition ${
              tasksOpen
                ? "bg-[var(--color-accent)] text-white"
                : "text-[var(--color-muted)] hover:bg-[var(--color-surface)] hover:text-[var(--color-text)]"
            }`}
            title={t("terminal.tasksTitle")}
            aria-label={t("terminal.tasksTitle")}
            aria-pressed={tasksOpen}
          >
            <ListChecks size={13} />
          </button>
          {tasksOpen && (
            <div
              ref={tasksMenuRef}
              className="absolute right-0 top-full mt-1 w-[320px] max-h-[320px] overflow-auto rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg z-50 py-1"
              role="menu"
            >
              {tasksLoading && (
                <div className="px-3 py-2 text-[11.5px] text-[var(--color-muted)]">
                  {t("terminal.tasksLoading")}
                </div>
              )}
              {!tasksLoading && (tasks?.length ?? 0) === 0 && (
                <div className="px-3 py-2 text-[11.5px] text-[var(--color-muted)]">
                  {t("terminal.tasksEmpty")}
                </div>
              )}
              {!tasksLoading &&
                (tasks ?? []).map((task) => (
                  <button
                    key={`${task.source}:${task.name}`}
                    type="button"
                    onClick={() => runTask(resolvedActiveId, task.command)}
                    className="w-full px-3 py-1.5 text-left hover:bg-[var(--color-bg)] flex items-start gap-2"
                    role="menuitem"
                    title={t("terminal.tasksRunTitle", {
                      command: task.command,
                    })}
                  >
                    <Play
                      size={11}
                      className="mt-0.5 shrink-0 text-[var(--color-accent)]"
                    />
                    <span className="min-w-0">
                      <span className="block text-[12px] text-[var(--color-text)]">
                        {task.name}
                        <span className="ml-1.5 text-[10px] text-[var(--color-muted)]">
                          {task.source}
                        </span>
                      </span>
                      <span className="block truncate font-mono text-[10.5px] text-[var(--color-muted)]">
                        {task.detail ?? task.command}
                      </span>
                    </span>
                  </button>
                ))}
            </div>
          )}
        </span>

        {/* モデル一括切替（このページに Claude Code が1つでもあれば出す） */}
        {modelSplit.targets.length > 0 && (
          <span className="relative" ref={modelMenuRef}>
            <button
              type="button"
              onClick={() => setModelMenuOpen((v) => !v)}
              disabled={modelBusy}
              className={`p-1 rounded transition disabled:opacity-40 ${
                modelMenuOpen
                  ? "bg-[var(--color-accent)] text-white"
                  : "text-[var(--color-muted)] hover:bg-[var(--color-surface)] hover:text-[var(--color-text)]"
              }`}
              title={t("terminal.modelSwitchTitle")}
              aria-label={t("terminal.modelSwitchTitle")}
              aria-expanded={modelMenuOpen}
              data-testid="terminal-model-switch"
            >
              <Cpu size={13} />
            </button>
            {modelMenuOpen && (
              <div className="absolute right-0 top-full z-50 mt-1 w-64 rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] p-1 shadow-lg">
                <div className="px-2 py-1 text-[11px] text-[var(--color-muted)]">
                  {t("terminal.modelSwitchHeading", {
                    n: modelSplit.targets.length,
                  })}
                </div>
                {TERMINAL_MODEL_CHOICES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => void switchAllModels(m)}
                    className="flex w-full items-baseline gap-2 rounded px-2 py-1.5 text-left text-[12px] text-[var(--color-text)] hover:bg-[var(--color-surface)]"
                    data-testid={`terminal-model-${m}`}
                  >
                    <span className="font-medium capitalize">{m}</span>
                    <span className="text-[10.5px] text-[var(--color-muted)]">
                      {t(`terminal.modelHint.${m}`)}
                    </span>
                  </button>
                ))}
                <div className="border-t border-[var(--color-border)] px-2 pt-1 pb-0.5 text-[10.5px] leading-snug text-[var(--color-muted)]">
                  {modelSplit.skipped > 0
                    ? `${t("terminal.modelSwitchSkipNote", { n: modelSplit.skipped })} `
                    : ""}
                  {t("terminal.modelSwitchNote")}
                </div>
              </div>
            )}
          </span>
        )}

        {/* 一斉送信の開閉（1 ペインのときは意味が無いので出さない） */}
        {(pages.find((pg) => pg.id === resolvedActiveId)?.panes.length ?? 0) >
          1 && (
          <button
            type="button"
            onClick={() => {
              broadcastFocus.current = !broadcastOpen;
              setBroadcastOpen(!broadcastOpen);
            }}
            className={`p-1 rounded transition ${
              broadcastOpen
                ? "bg-[var(--color-accent)] text-white"
                : "text-[var(--color-muted)] hover:bg-[var(--color-surface)] hover:text-[var(--color-text)]"
            }`}
            title={t("terminal.broadcastTitle")}
            aria-label={t("terminal.broadcastTitle")}
            aria-pressed={broadcastOpen}
          >
            <Megaphone size={13} />
          </button>
        )}
        </>}
        {pages.length < MAX_PAGES && (
          <button
            type="button"
            onClick={handleAddPage}
            className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-text)] transition"
            title={t("terminal.newPageTitle")}
            aria-label={t("terminal.newPageTitle")}
          >
            <Plus size={13} />
          </button>
        )}
      </div>

      {/* 各ページ。非アクティブは hidden（アンマウントしない＝PTY 保持）。 */}
      {pages.map((pg) => {
        const n = pg.panes.length;
        const cols = Math.min(n, COLS);
        const rows = n <= COLS ? 1 : Math.ceil(n / COLS);
        const isActivePage = pg.id === resolvedActiveId;
        // 分割線で変えた比率。枚数が変わっていたら均等へ戻る。
        const colFr = fitFractions(gridFr[pg.id]?.colFr, cols);
        const rowFr = fitFractions(gridFr[pg.id]?.rowFr, rows);
        const maxKey = maximized[pg.id] ?? null;
        return (
          <div
            key={pg.id}
            ref={(el) => {
              gridEls.current[pg.id] = el;
            }}
            className={
              isActivePage
                ? "relative flex-1 grid min-w-0 min-h-0"
                : "hidden"
            }
            style={{
              gridTemplateColumns: templateFromFractions(colFr),
              gridTemplateRows: templateFromFractions(rowFr),
              backgroundColor: theme.background,
            }}
          >
            {/* 分割線（最大化中は出さない） */}
            {isActivePage && !maxKey && (cols > 1 || rows > 1) && (
              <GridResizers
                colFr={colFr}
                rowFr={rowFr}
                onColFr={(next) =>
                  setGridFr((prev) => ({
                    ...prev,
                    [pg.id]: { ...prev[pg.id], colFr: next },
                  }))
                }
                onRowFr={(next) =>
                  setGridFr((prev) => ({
                    ...prev,
                    [pg.id]: { ...prev[pg.id], rowFr: next },
                  }))
                }
                getEl={() => gridEls.current[pg.id] ?? null}
                colTitle={t("terminal.resizeCol")}
                rowTitle={t("terminal.resizeRow")}
              />
            )}
            {pg.panes.map((pane, idx) => {
              const { row, col } = placement(idx, n);
              const canSplit = !pg.owner && pg.panes.length < MAX_PANES;
              const canClose = pg.panes.length > 1;
              const cli =
                pane.cliId && pane.cliId !== "claude"
                  ? terminalCliById(pane.cliId)
                  : undefined;
              const isMax = maxKey === pane.key;
              // 作業終わりの通知に出す名前（例: "2. Claude"）
              paneLabelsRef.current.set(
                pane.key,
                `${idx + 1}. ${cli?.label ?? (pane.kind === "shell" ? t("terminal.shellBadge") : "Claude")}`,
              );
              // 🚨 最大化は「全面に広げて上に重ねる」だけ。他のペインを
              // 描画から外すと unmount → PTY が死ぬ（セッションが消える）。
              // 変数名は既存の placement()（グリッド上の行・列を決める関数）と
              // 衝突させない。同名にすると自分自身を参照する初期化になる。
              const cellStyle = isMax
                ? { gridColumn: "1 / -1", gridRow: "1 / -1", zIndex: 20 }
                : { gridColumn: col, gridRow: row };
              return (
                <div
                  key={pane.key}
                  data-pane-key={pane.key}
                  tabIndex={-1}
                  data-staff-shell={pg.owner ? "true" : undefined}
                  inert={!!maxKey && !isMax}
                  data-ptt-id={pane.run ? `run:${pane.run.key}` : `pane:${pane.key}`}
                  style={cellStyle}
                  className={`min-w-0 min-h-0 flex flex-col focus:ring-2 focus:ring-inset focus:ring-sky-600 ${
                    !isMax && col > 1
                      ? "border-l border-[var(--color-border)]"
                      : ""
                  } ${
                    !isMax && row > 1
                      ? "border-t border-[var(--color-border)]"
                      : ""
                  }`}
                >
                  <div
                    data-terminal-bar
                    className="shrink-0 h-7 px-2 flex items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface)] text-[11px] text-[var(--color-muted)] select-none"
                    onDoubleClick={() => {
                      if (pg.panes.length > 1) toggleMaximize(pg.id, pane.key);
                    }}
                  >
                    {pg.owner && <strong className="max-w-[45%] truncate text-[var(--color-text)]" title={t("terminal.staffHint")}>
                      <bdi>{pg.owner.target.name}</bdi> / <bdi>{pg.owner.staffName}</bdi>
                    </strong>}
                    {(paneCwds[pane.key] ?? pane.savedCwd ?? workspace) && (
                      <span className="flex items-center gap-1 truncate font-mono">
                        <FolderOpen size={11} />
                        <span
                          className="truncate"
                          title={paneCwds[pane.key] ?? pane.savedCwd ?? workspace ?? undefined}
                        >
                          {paneCwds[pane.key] ?? pane.savedCwd ?? workspace}
                        </span>
                      </span>
                    )}
                    {isValidEffort(
                      pane.cliId ?? (pane.kind === "claude" ? "claude" : ""),
                      pane.effort,
                    ) && (
                      <span
                        className="shrink-0 px-1 rounded border border-[var(--color-accent)] text-[var(--color-accent)] font-mono text-[10px]"
                        title={t("terminal.effortBadgeTitle", {
                          level: pane.effort ?? "",
                        })}
                      >
                        {pane.effort}
                      </span>
                    )}
                    {!pane.run && !pg.owner && (
                      <span className="relative shrink-0">
                        {/* いまの AI の名前。押すと、このペインの中で別の AI に切り替えられる */}
                        <button
                          type="button"
                          onClick={() => setSwitchFor((cur) => (cur === pane.key ? null : pane.key))}
                          className="px-1 rounded bg-[var(--color-surface)] border border-[var(--color-border)] font-mono text-[10px] inline-flex items-center gap-0.5 hover:text-[var(--color-text)] hover:border-[var(--color-accent)]"
                          title={t("terminal.switchTitle")}
                          aria-label={t("terminal.switchTitle")}
                          aria-haspopup="menu"
                          aria-expanded={switchFor === pane.key}
                        >
                          {cli ? <AgentIcon provider={cli.id} size={13} /> : pane.kind !== "shell" && <AgentIcon provider="claude" size={13} />}
                          {cli?.label ?? (pane.kind === "shell" ? t("terminal.shellBadge") : terminalCliById("claude")?.label)}
                          <ChevronDown size={9} className="opacity-60" />
                        </button>
                        {switchFor === pane.key && (
                          <div
                            ref={switchMenuRef}
                            className="absolute left-0 top-full mt-1 min-w-[200px] rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg z-50 py-1"
                            role="menu"
                          >
                            <div className="px-3 py-1 text-[10.5px] text-[var(--color-muted)]">
                              {t("terminal.switchHeading")}
                            </div>
                            {clis.map((c) => {
                              const current = (pane.cliId ?? (pane.kind === "claude" ? "claude" : "")) === c.id;
                              return (
                                <button
                                  key={c.id}
                                  type="button"
                                  disabled={current}
                                  onClick={() => handleSwitchCli(pg.id, pane.key, c)}
                                  className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--color-surface)] disabled:opacity-50 disabled:cursor-default"
                                  role="menuitem"
                                >
                                  <AgentIcon provider={c.id} />{c.label}
                                  {current && <span className="ml-2 text-[10.5px] text-[var(--color-muted)]">{t("terminal.switchCurrent")}</span>}
                                </button>
                              );
                            })}
                            <div className="my-1 border-t border-[var(--color-border)]" />
                            <button
                              type="button"
                              disabled={pane.kind === "shell" && !pane.cliId}
                              onClick={() => handleSwitchCli(pg.id, pane.key, null)}
                              className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--color-surface)] disabled:opacity-50 disabled:cursor-default"
                              role="menuitem"
                            >
                              {t("terminal.menuShell")}
                            </button>
                            <div className="px-3 pt-1 pb-0.5 text-[10px] text-[var(--color-muted)] max-w-[240px]">
                              {t("terminal.switchNote")}
                            </div>
                          </div>
                        )}
                      </span>
                    )}
                    {/* 担当専用のページは切り替えられないので、名前だけを出す */}
                    {pg.owner && (cli ? (
                      <span className="shrink-0 px-1 rounded bg-[var(--color-surface)] border border-[var(--color-border)] font-mono text-[10px]">
                        <AgentIcon provider={cli.id} size={13} />{cli.label}
                      </span>
                    ) : pane.kind === "shell" ? (
                      <span className="shrink-0 px-1 rounded bg-[var(--color-surface)] border border-[var(--color-border)] font-mono text-[10px]">
                        {t("terminal.shellBadge")}
                      </span>
                    ) : <span className="shrink-0 text-[11px]"><AgentIcon provider="claude" size={13} />Claude</span>)}
                    <span data-terminal-actions className="ml-auto flex items-center gap-0.5 shrink-0">
                      {canSplit && (
                        <span className="relative">
                          <button
                            type="button"
                            onClick={() => {
                              setEffortPick(null);
                              setAiMenuFor((cur) =>
                                cur === pane.key ? null : pane.key,
                              );
                            }}
                            className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-text)] transition inline-flex items-center"
                            title={t("terminal.newAiTitle")}
                            aria-label={t("terminal.newAiAria")}
                          >
                            <Bot size={13} />
                            <ChevronDown size={9} className="opacity-60" />
                          </button>
                          {aiMenuFor === pane.key && (
                            <div
                              ref={menuRef}
                              className="absolute right-0 top-full mt-1 min-w-[170px] rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg z-50 py-1"
                              role="menu"
                            >
                              {effortPick ? (
                                <>
                                  {/* エフォート選択（この CLI をどの深さで開くか） */}
                                  <div className="px-3 py-1 text-[10.5px] text-[var(--color-muted)]">
                                    {t("terminal.effortHeading", {
                                      cli: effortPick.label,
                                    })}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleSplitCli(pg.id, effortPick)
                                    }
                                    className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--color-surface)]"
                                    role="menuitem"
                                  >
                                    {t("terminal.effortDefault")}
                                  </button>
                                  {effortLevelsFor(effortPick.id).map((lv) => (
                                    <button
                                      key={lv}
                                      type="button"
                                      onClick={() =>
                                        handleSplitCli(pg.id, effortPick, lv)
                                      }
                                      className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--color-surface)]"
                                      role="menuitem"
                                    >
                                      <span className="font-mono">{lv}</span>
                                      <span className="ml-2 text-[10.5px] text-[var(--color-muted)]">
                                        {t(`terminal.effortHint.${lv}`)}
                                      </span>
                                    </button>
                                  ))}
                                  <div className="my-1 border-t border-[var(--color-border)]" />
                                  <button
                                    type="button"
                                    onClick={() => setEffortPick(null)}
                                    className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--color-muted)] hover:bg-[var(--color-surface)]"
                                    role="menuitem"
                                  >
                                    {t("terminal.effortBack")}
                                  </button>
                                </>
                              ) : (
                                <>
                                  {clis.map((c) => (
                                    <button
                                      key={c.id}
                                      type="button"
                                      onClick={() => {
                                        // エフォートを選べる CLI は 1 段深く聞く。
                                        // 選べない CLI は今までどおり即開く。
                                        if (supportsEffort(c.id))
                                          setEffortPick(c);
                                        else handleSplitCli(pg.id, c);
                                      }}
                                      className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--color-surface)] flex items-center justify-between gap-2"
                                      role="menuitem"
                                    >
                                      <span><AgentIcon provider={c.id} />{c.label}</span>
                                      {supportsEffort(c.id) && (
                                        <ChevronRight
                                          size={12}
                                          className="opacity-50"
                                        />
                                      )}
                                    </button>
                                  ))}
                                  <div className="my-1 border-t border-[var(--color-border)]" />
                                  <button
                                    type="button"
                                    onClick={() => handleSplit(pg.id, "shell")}
                                    className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--color-surface)]"
                                    role="menuitem"
                                  >
                                    {t("terminal.menuShell")}
                                  </button>
                                  {/* AI ごとの作業場（worktree）。無いときは何も出さない。 */}
                                  {worktrees.length > 0 && (
                                    <>
                                      <div className="my-1 border-t border-[var(--color-border)]" />
                                      <div className="px-3 py-1 text-[10.5px] text-[var(--color-muted)]">
                                        {t("terminal.worktreeHeading")}
                                      </div>
                                      {worktrees.map((w) => (
                                        <button
                                          key={w.path}
                                          type="button"
                                          onClick={() =>
                                            openInWorktree(pg.id, w.path)
                                          }
                                          className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--color-surface)]"
                                          role="menuitem"
                                          title={w.path}
                                        >
                                          {w.label}
                                          {w.branch && (
                                            <span className="ml-1.5 font-mono text-[10px] text-[var(--color-muted)]">
                                              {w.branch}
                                            </span>
                                          )}
                                        </button>
                                      ))}
                                    </>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </span>
                      )}
                      {/* 音声入力（このペインの端末にだけ入力する） */}
                      <VoiceInputButton
                        focusTarget={() => focusPaneForVoice(pane.key)}
                        saySend
                        size={13}
                        className="p-1 rounded transition text-[var(--color-muted)] hover:bg-[var(--color-surface)] hover:text-[var(--color-text)]"
                      />
                      {canSplit && (
                        <button
                          type="button"
                          onClick={() => handleSplit(pg.id, "shell")}
                          className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-text)] transition"
                          title={t("terminal.newShellTitle")}
                          aria-label={t("terminal.newShellAria")}
                        >
                          <SquareTerminal size={13} />
                        </button>
                      )}
                      {canSplit && (
                        <button
                          type="button"
                          onClick={() => handleSplit(pg.id, "claude")}
                          className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-text)] transition"
                          title={t("terminal.splitTitle")}
                          aria-label={t("terminal.splitAria")}
                        >
                          <Columns2 size={13} />
                        </button>
                      )}
                      {pg.panes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => toggleMaximize(pg.id, pane.key)}
                          className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-text)] transition"
                          title={
                            isMax
                              ? t("terminal.restoreSizeTitle")
                              : t("terminal.maximizeTitle")
                          }
                          aria-label={
                            isMax
                              ? t("terminal.restoreSizeTitle")
                              : t("terminal.maximizeTitle")
                          }
                          aria-pressed={isMax}
                        >
                          {isMax ? (
                            <Minimize2 size={13} />
                          ) : (
                            <Maximize2 size={13} />
                          )}
                        </button>
                      )}
                      {canClose && (
                        <button
                          type="button"
                          data-close-pane={pane.key}
                          onClick={(event) => void handleClosePane(pg.id, pane.key, event.currentTarget)}
                          className="p-1 rounded hover:bg-red-50 text-[var(--color-muted)] hover:text-red-500 transition"
                          title={t("terminal.closePaneTitle")}
                          aria-label={t("terminal.closePaneAria")}
                        >
                          <X size={13} />
                        </button>
                      )}
                    </span>
                  </div>
                  <div className="flex-1 min-h-0">
                    {/* cwd は「PTY を開いた瞬間」の workspace で確定し、以後の workspace
                        切替では開き直さない（セッション維持・2026-08-28 修正）。
                        新しい workspace で開きたいときは新しいペインを開く。 */}
                    {pane.run ? (
                      <RunPane goalKey={pane.run.key} folder={pane.run.folder} title={pane.run.title} />
                    ) : (
                    <InteractiveTerminal
                      workspace={workspace}
                      paneKey={pane.key}
                      kind={pane.kind}
                      command={paneCommand(pane)}
                      initialCwd={pane.savedCwd ?? null}
                      historyOwner={pg.owner}
                      verifyOwner={pg.owner ? () => currentStaffTerminal(pg.owner!, loadOffices()) : undefined}
                      initialInput={pane.initialInput}
                      cliId={
                        pane.cliId ??
                        (pane.kind === "claude" ? "claude" : undefined)
                      }
                      effort={pane.effort}
                      visible={isActivePage}
                      onActivity={(k) => markPageActivity(pg.id, k)}
                      onExited={() => {
                        // 押して話すの送り先の世代を進め、作業中の印も外す
                        ptyGenRef.current.set(pane.key, (ptyGenRef.current.get(pane.key) ?? 0) + 1);
                        paneWorkRef.current.forget(pane.key);
                      }}
                      onRestart={() => ptyGenRef.current.set(pane.key, (ptyGenRef.current.get(pane.key) ?? 0) + 1)}
                      onWorkOutput={
                        // AI のペインだけ見分ける（シェルは常駐サーバーのログで鳴りっぱなしになる）
                        pane.kind === "claude" || pane.cliId
                          ? (text) => noteOutput(pane.key, text)
                          : undefined
                      }
                      onWorkInput={
                        pane.kind === "claude" || pane.cliId
                          ? () => noteInput(pane.key)
                          : undefined
                      }
                      onSent={
                        pane.kind === "claude" || pane.cliId
                          ? () => { try { bumpSendCount(window.localStorage); } catch { /* 数えられなくても困らない */ } }
                          : undefined
                      }
                      onClaudeTitleSeen={() => {
                        titleAwareRef.current.add(pane.key);
                        paneWorkRef.current.markTitleAware(pane.key);
                      }}
                      onClaudeWork={(ev) => {
                        paneWorkRef.current.titleStart(pane.key);
                        const n = paneNumberOf(paneLabelsRef.current.get(pane.key));
                        if (n !== null) publishTerminal({ pane: n, key: pane.key, kind: "start", instruction: ev.instruction, at: Date.now() });
                      }}
                      onClaudeIdle={() => paneWorkRef.current.titleStop(pane.key)}
                      onClaudeStop={(ev) => {
                        // 確認待ちは作業中のまま（PC を眠らせず、落ちたときの一覧にも残す＝設計 R10）。
                        // 確認に答えて手が空けば onClaudeIdle で外れる
                        if (!ev.waiting) paneWorkRef.current.titleStop(pane.key);
                        const label = paneLabelsRef.current.get(pane.key);
                        if (label === undefined) return; // 閉じたペイン
                        const n = paneNumberOf(label);
                        if (n !== null) {
                          toolLinesRef.current.forget(n);
                          publishTerminal({ pane: n, key: pane.key, kind: ev.waiting ? "waiting" : "stop", instruction: ev.instruction, at: Date.now() });
                        }
                        onWorkDoneRef.current?.(pane.key, label, ev.workedMs, {
                          waiting: ev.waiting,
                          instruction: ev.instruction,
                        });
                      }}
                      onSendToAi={
                        onSendToAi
                          ? (text) =>
                              onSendToAi(text, {
                                ...(pg.owner ? { owner: pg.owner } : {}),
                                cwd: paneCwds[pane.key] ?? workspace ?? null,
                                label:
                                  cli?.label ??
                                  (pane.kind === "shell"
                                    ? t("terminal.shellBadge")
                                    : "Claude"),
                              })
                          : undefined
                      }
                      onCwd={(cwd) =>
                        setPaneCwds((prev) =>
                          prev[pane.key] === cwd
                            ? prev
                            : { ...prev, [pane.key]: cwd },
                        )
                      }
                    />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}

      {/* 一斉送信バー。ここに打った文字は、押すまでどのターミナルにも届かない。 */}
      {broadcastOpen && !activeOwner && (
        <div ref={broadcastBar} className="shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5">
          <div className="flex items-center gap-2">
            <Megaphone size={13} className="shrink-0 text-[var(--color-muted)]" />
            <input
              ref={(el) => {
                if (!el || !broadcastFocus.current) return;
                broadcastFocus.current = false;
                el.focus();
              }}
              value={broadcastText}
              onChange={(e) => {
                setBroadcastText(e.target.value);
                setBroadcastDone([]);
                setBroadcastNote(undefined);
              }}
              onKeyDown={(e) => {
                // 変換を決める Enter では送らない
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void sendBroadcast();
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setBroadcastOpen(false);
                }
              }}
              placeholder={t("terminal.broadcastPlaceholder")}
              aria-label={t("terminal.broadcastPlaceholder")}
              spellCheck={false}
              className="flex-1 min-w-0 bg-transparent text-[12.5px] text-[var(--color-text)] outline-none placeholder:text-[var(--color-muted)]"
            />
            <button
              type="button"
              onClick={() => void sendBroadcast()}
              disabled={broadcastBusy || broadcastTargets.length === 0}
              className="shrink-0 inline-flex items-center gap-1 rounded-md bg-[var(--color-accent)] px-2 py-1 text-[11.5px] text-white transition hover:opacity-90 disabled:opacity-40"
            >
              <CornerDownLeft size={12} />
              {t("terminal.broadcastSend", { n: broadcastTargets.length })}
            </button>
          </div>
          {/* 送り先の選択。押すと対象から外れる（既定は全部が対象。いまの文がもう届いた端末は外れて見える）。 */}
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {broadcastPanes.map((pn, i) => {
              const on = !broadcastOff[pn.key] && !broadcastDone.includes(pn.key);
              const cli =
                pn.cliId && pn.cliId !== "claude"
                  ? terminalCliById(pn.cliId)
                  : undefined;
              const label =
                cli?.label ??
                (pn.kind === "shell"
                  ? t("terminal.shellBadge")
                  : "Claude");
              return (
                <button
                  key={pn.key}
                  type="button"
                  onClick={() => {
                    setBroadcastOff((prev) => ({ ...prev, [pn.key]: on }));
                    setBroadcastDone((prev) => prev.filter((key) => key !== pn.key));
                  }}
                  aria-pressed={on}
                  className={`rounded-full border px-2 py-0.5 text-[10.5px] transition ${
                    on
                      ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-white"
                      : "border-[var(--color-border)] text-[var(--color-muted)] hover:bg-[var(--color-bg)]"
                  }`}
                  title={t("terminal.broadcastToggleTarget")}
                >
                  {i + 1}. {label}
                </button>
              );
            })}
            {broadcastNote?.order === paneKeys(broadcastPanes) && broadcastNote.to === paneKeys(broadcastTargets) && (
              <p role="alert" data-broadcast-note="" className="min-w-[14rem] flex-1 px-1 text-[11px] leading-[1.45] text-red-700">{broadcastNote.text}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
