/**
 * RUNner（UNIHUB のゴールを、このパソコンの AI が無人で進める仕組み）と AIオフィスをつなぐ。
 *
 * RUNner の受け取り役は、AI の作業の記録を「作業フォルダ/<ゴールの番号8桁>/.run-runner.log」に書き足している。
 * その末尾を読むだけで、いまどのゴールが動いているか・何をしているか・止まったかが分かる。
 * UNICREW は読むだけ（RUNner には何も送らない・記録を書き換えない）。指示や承認は、今までどおり UNIHUB の画面で行う。
 *
 * 見え方：ゴールを受け取る＝社員が扉から入って席に着く／調べる・読む＝資料の棚へ／
 *        承認や質問で止まる＝利用者への受け渡し口で手を挙げて待つ／終わる＝ガッツポーズをして報告に行く
 */
import type { TerminalEvent } from "./terminal-link";

export const RUN_LOG_NAME = ".run-runner.log";
/** 初めて見る記録は、この時間のうちに書かれた物だけ読む（承認待ちで止まってから開いた場合も拾えるように長め） */
export const RUN_RECENT_MS = 30 * 60_000;
/** 作業中のまま、この時間なにも書き足されなければ「止まった」と見る（時間のかかるコマンドの最中は書かれないので長め） */
export const RUN_WORK_IDLE_MS = 10 * 60_000;
/** あなた待ちのまま、この時間なにも書き足されなければ、手を下ろす */
export const RUN_WAIT_MAX_MS = 6 * 60 * 60_000;
/** 末尾から読む量 */
export const RUN_TAIL_BYTES = 64 * 1024;

export type RunState = "working" | "waiting" | "done";

export interface RunSnapshot {
  state: RunState;
  /** いま使っている道具（無ければ null） */
  tool: { key: string; name: string; detail: string } | null;
  /** AI が自分で書いた「いまやっていること」の一言（report_run_status の文） */
  message: string | null;
  /** ゴールの番号（全部）。記録から読めたときだけ */
  goalId: string | null;
  /** 会話の AI が開いた依頼か（この PC のランナーが動かした仕事ではない）。記録から読めたときだけ */
  chat?: boolean;
}

interface Json {
  [key: string]: unknown;
}

function asObj(v: unknown): Json | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** 道具の中身から、吹き出しに出す短い説明（ファイル名・コマンド・検索の言葉） */
function detailOf(input: Json | null): string {
  if (!input) return "";
  for (const k of ["file_path", "path", "command", "pattern", "query", "url", "title"]) {
    const v = input[k];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 120);
    if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v.join(" ").slice(0, 120);
  }
  return "";
}

const WAITING_STATUS = /waiting|approval|blocked|needs_/i;
const WAITING_TOOLS = /request_approval|ask_member/i;

/**
 * 記録の末尾（何行か）から、そのゴールの「いま」を読む。
 * Claude Code の記録（stream-json）と Codex の記録（--json）の両方を読む。読めない行は読み飛ばす。
 */
export function parseRunLog(tail: string): RunSnapshot {
  const snap: RunSnapshot = { state: "working", tool: null, message: null, goalId: null };
  let waiting = false;
  let ended = false;
  const lines = tail.split("\n");
  // 末尾だけを読むので、最初の行は途中から始まっていることがある（読めなければ捨てる）
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line[0] !== "{") return;
    let o: Json | null = null;
    try {
      o = asObj(JSON.parse(line));
    } catch {
      return;
    }
    if (!o) return;
    const type = str(o.type);
    if (type.startsWith("run.") && (type === "run.started" || o.target === "chat")) snap.chat = o.target === "chat";

    const noteTool = (key: string, name: string, input: Json | null) => {
      ended = false; // 終わったあとにまた動いた（返事を受けて続きから）
      snap.state = "working";
      snap.tool = { key, name, detail: detailOf(input) };
      const goal = str(input?.goal_id);
      if (goal) snap.goalId = goal;
      const short = name.replace(/^mcp__run__/, "");
      if (short === "report_run_status") {
        const message = str(input?.message).trim();
        if (message) snap.message = message.replace(/\s+/g, " ").slice(0, 140);
        const status = str(input?.status);
        waiting = WAITING_STATUS.test(status);
      } else if (WAITING_TOOLS.test(short)) {
        waiting = true;
      } else {
        waiting = false;
      }
    };

    if (type === "assistant") {
      // Claude Code：{"type":"assistant","message":{"content":[{"type":"tool_use","id":…,"name":…,"input":{…}}]}}
      const content = asObj(o.message)?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          const b = asObj(block);
          if (b && b.type === "tool_use") noteTool(str(b.id) || `l${index}`, str(b.name), asObj(b.input));
        }
      }
    } else if (type === "item.started" || type === "item.completed") {
      // Codex：{"type":"item.started","item":{"id":"item_1","type":"mcp_tool_call","server":"run","tool":"…","arguments":{…}}}
      const item = asObj(o.item);
      const kind = str(item?.type);
      if (item && kind === "mcp_tool_call") {
        const server = str(item.server);
        noteTool(str(item.id) || `l${index}`, server === "run" ? `mcp__run__${str(item.tool)}` : str(item.tool), asObj(item.arguments));
      } else if (item && (kind === "command_execution" || kind === "local_shell_call")) {
        noteTool(str(item.id) || `l${index}`, "Bash", { command: str(item.command) });
      } else if (item && (kind === "file_change" || kind === "patch")) {
        noteTool(str(item.id) || `l${index}`, "Edit", asObj(item));
      }
    } else if (type === "result" || type === "turn.completed" || type === "turn.failed") {
      ended = true;
    } else if (type === "run.started") {
      // ランナー 0.8.4〜：新しい依頼の始まり。前の依頼の「返事待ち・終わった」を持ち越さない（監査 2026-12-03）
      ended = false;
      waiting = false;
      snap.state = "working";
      snap.tool = null;
    } else if (type === "run.ended") {
      ended = true;
    }
  });
  if (ended) {
    snap.state = waiting ? "waiting" : "done";
    snap.tool = null;
  }
  return snap;
}

interface Tracked {
  /** 席の割り当てに使う番号。動き出したときに決める（まだなら -1） */
  slot: number;
  state: RunState | "idle";
  toolKey: string | null;
  message: string | null;
  goalId: string | null;
  chat?: boolean;
  /** 最後に読んだ記録の更新時刻 */
  modified: number;
}

export interface RunLogReading {
  /** ゴールのフォルダ名（番号8桁） */
  key: string;
  modifiedMs: number;
  /** 末尾の文字。読まなかったときは null */
  tail: string | null;
}

/**
 * 読んだ結果を前回と比べて、オフィスに流す知らせを作る（同じ知らせを何度も流さない）。
 * 画面にもファイルにも触らないので、記録を読んだ結果を渡して試験できる。
 */
export class RunWatcher {
  private tracked = new Map<string, Tracked>();
  private nextSlot = 0;

  /** いま追っているゴール（動いている・待っている） */
  active(): { key: string; goalId: string | null; state: RunState | "idle" }[] {
    return [...this.tracked.entries()].filter(([, t]) => t.state === "working" || t.state === "waiting").map(([key, t]) => ({ key, goalId: t.goalId, state: t.state }));
  }

  /** この記録の末尾を読む必要があるか（初めて見る物は最近書かれた物だけ。追っている物は書き足されたときだけ）。 */
  wantsTail(key: string, modifiedMs: number, now: number): boolean {
    const t = this.tracked.get(key);
    return t ? modifiedMs > t.modified : now - modifiedMs < RUN_RECENT_MS;
  }

  /** 記録を読めなかった回：追っている物は忘れず、長く動きが無い物だけ終わりにする。 */
  expire(now: number): TerminalEvent[] {
    const events: TerminalEvent[] = [];
    for (const [key, t] of this.tracked) {
      const quiet = now - t.modified;
      if ((t.state === "working" && quiet > RUN_WORK_IDLE_MS) || (t.state === "waiting" && quiet > RUN_WAIT_MAX_MS)) {
        t.state = "done";
        events.push(this.ev(key, t, "stop", now));
      }
    }
    return events;
  }

  /** partial＝追っているゴールだけを読んだ回（読んでいないフォルダを「消えた」と見なさない。追っているのに読めなかった物だけ、消えたと見る） */
  feed(readings: readonly RunLogReading[], now: number, opts: { partial?: boolean } = {}): TerminalEvent[] {
    const events: TerminalEvent[] = [];
    const seen = new Set<string>();
    for (const r of readings) {
      seen.add(r.key);
      let t = this.tracked.get(r.key);
      if (!t) {
        // 初めて見るフォルダ：末尾を読めた物だけ覚える（昔の記録は読まない＝社員を動かさない）
        if (r.tail === null) continue;
        t = { slot: -1, state: "idle", toolKey: null, message: null, goalId: null, modified: 0 };
        this.tracked.set(r.key, t);
      }
      if (r.tail === null || r.modifiedMs <= t.modified) {
        // 書き足されていない（遅れて届いた古い読み込みも、ここで捨てる）
        const quiet = now - t.modified;
        // 動いていたのに長く何も書かれない＝受け取り役が止まった等。時間のかかるコマンドの最中は書かれないので、長めに待つ
        // 待ちのまま長く放置された物も、手を下ろす
        if ((t.state === "working" && quiet > RUN_WORK_IDLE_MS) || (t.state === "waiting" && quiet > RUN_WAIT_MAX_MS)) {
          t.state = "done";
          events.push(this.ev(r.key, t, "stop", now));
        }
        continue;
      }
      t.modified = r.modifiedMs;
      const snap = parseRunLog(r.tail);
      if (snap.goalId) t.goalId = snap.goalId;
      if (snap.chat !== undefined) t.chat = snap.chat;
      const label = snap.message ?? t.message;
      // 初めて見た記録が、だいぶ前から書かれていない「作業中」なら、もう動いていないと見る
      const state: RunState = snap.state === "working" && now - r.modifiedMs > RUN_WORK_IDLE_MS ? "done" : snap.state;
      if (state === "working") {
        if (t.state !== "working") {
          t.state = "working";
          t.toolKey = null;
          events.push({ ...this.ev(r.key, t, "start", now), instruction: label });
        }
        if (snap.tool && snap.tool.key !== t.toolKey) {
          t.toolKey = snap.tool.key;
          events.push({ ...this.ev(r.key, t, "activity", now), tool: snap.tool.name, detail: snap.tool.detail, instruction: label });
        } else if (snap.message && snap.message !== t.message) {
          events.push({ ...this.ev(r.key, t, "start", now), instruction: snap.message });
        }
      } else if (state === "waiting") {
        if (t.state !== "waiting") {
          t.state = "waiting";
          events.push({ ...this.ev(r.key, t, "waiting", now), instruction: label });
        }
      } else if (t.state === "working" || t.state === "waiting") {
        t.state = "done";
        events.push({ ...this.ev(r.key, t, "stop", now), instruction: label });
      }
      t.message = label;
    }
    // フォルダや記録が消えたゴール：動いていた・待っていたなら、終わりを知らせてから追うのをやめる
    for (const [key, t] of [...this.tracked.entries()]) {
      if (seen.has(key)) continue;
      const wasActive = t.state === "working" || t.state === "waiting";
      if (opts.partial && !wasActive) continue;
      if (wasActive) events.push(this.ev(key, t, "stop", now));
      this.tracked.delete(key);
    }
    return events;
  }

  private ev(key: string, t: Tracked, kind: TerminalEvent["kind"], at: number): TerminalEvent {
    if (t.slot < 0) t.slot = this.nextSlot++;
    return { pane: RUN_PANE_BASE + t.slot, kind, source: "runner", key, at, ...(t.chat ? { chat: true } : {}) };
  }
}

/** RUNner の知らせに使う「ペインの番号」の始まり（ターミナルの番号と重ならないようにする） */
export const RUN_PANE_BASE = 1000;

/** UNIHUB の RUNner の画面（指示・承認はここで行う） */
export const RUN_SITE_URL = "https://hub.uni-core.jp/app/run";

/** RUNner の作業フォルダを探す候補（受け取り役は --dir で場所を決める。既定の場所は無い） */
export const RUN_DIR_CANDIDATES = ["~/run-work", "D:/run-work"];

/**
 * 候補のうち、どれを RUNner の作業フォルダとして見るか（found＝存在した候補。goals は 8桁のフォルダの数、読めなければ null）。
 * - 🚨 「先に見つかった所」に決め打ちしない：空の ~/run-work が残っている PC で、本物（D:/run-work）を見なくなる（2026-12-03 実機で発見）
 * - 🚨 いま見ている所（current）からは動かない。動くのは、いまの所が「無くなった」か、
 *   「一度もゴールを見ていない（currentUsed=false）まま空だと読めた」ときだけ。
 *   仕事を見た所から動くと、追っている仕事・入った記録・送った終了の行方が、別の候補の同じ名前のフォルダと混ざる（2026-12-04 監査 r11・r12）
 * - 読めなかった候補（null）は 0件と見なさない（一時的に読めないだけで本物から外れない）
 * 選べる所が無ければ、先に見つかった所（まだ仕事が無いだけかもしれない）。候補がどれも無ければ null
 */
export function chooseRunDir(found: { dir: string; goals: number | null }[], current: string | null = null, currentUsed = false): string | null {
  if (found.length === 0) return null;
  const cur = current ? found.find((f) => f.dir === current) : undefined;
  if (cur && (currentUsed || cur.goals !== 0)) return cur.dir;
  let best: { dir: string; goals: number } | null = null;
  for (const f of found) if (f.goals !== null && (!best || f.goals > best.goals)) best = { dir: f.dir, goals: f.goals };
  if (cur && (!best || best.goals === 0)) return cur.dir;
  return best?.dir ?? found[0].dir;
}
