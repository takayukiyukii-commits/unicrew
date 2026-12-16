/**
 * RUNner の仕事を「読むだけのペイン」に映し、ペインから［止める］［追加の指示］を出すための部品（画面に触らない）。
 *
 * ランナー（0.8.4〜）との約束：
 * - 記録（<作業の置き場>/<ゴール8桁>/.run-runner.log）の始まりに {"type":"run.started","run_id","goal_id","title","agent","at"}、
 *   終わりに {"type":"run.ended","run_id","stopped","code","at"} が1行ずつ入る
 * - 止める・追加の指示＝ <作業の置き場>/.run-control/<ゴール8桁>/<番号>.json に1件1ファイル。中身は {"stop":true} か {"note":"…"}。
 *   番号は [A-Za-z0-9_-]{1,64}・1ファイル8KBまで。ランナーが2秒以内に拾ってサーバーに送り、送れたら消す（消えた＝届いた）
 * - 受け箱を読むのは run.started〜run.ended の間だけ。終わったあとに置いた物は読まれず、次の依頼の始まりに消される
 * - 追加の指示は「AI が次に RUNner の道具を呼んだとき」に渡る（すぐ割り込むわけではない）。同じ本文を同じ依頼に2回置くと2回目は捨てられる
 * - 🚨 受け箱から消えた＝届いた、ではない（cf8c727〜）。依頼が止まった・終わったせいで AI に渡さなかった指示も消える。
 *   見分けは記録の {"type":"pc.note","id":<ファイル名から .json を除いた物>,"delivered":true|false,"reason"?} の行（ランナーは消す前に書く）。
 *   delivered:false の reason＝"stopped"（止まった・終わった。reason が無いときも同じ）／"refused"（この鍵では PC の画面からの指示を受けない）／
 *   "not_sent"（前の仕事のあいだに RUNner に届けられなかった・次の仕事の始めに書く・run_id は null）
 * - AI の起動に失敗したときも run.ended が出る（"code":-1・"reason":"AI を起動できませんでした：…"）
 * - ランナー 0.8.8〜（2026-12-06 段4）：RUNner 側で起きたことも1行ずつ入る（知らない行は読み飛ばす＝古い UNICREW でも壊れない）
 *   {"type":"note.web","id","text","at"}＝RUNner の画面から追加の指示／{"type":"note.given","id","from":"web"|"pc","at"}＝AI がその指示を受け取った時刻
 *   （from:"pc" の id はこちらが置いたファイルの番号）／{"type":"approval","id","state":"pending"|"approved"|"rejected","what","at"}／
 *   {"type":"checks","total","ok","ng","unknown","at"}
 * - 会話の AI（Claude Code など）が開いた依頼も並ぶ：run.started に "target":"chat"。途中は {"type":"run.status","status","message"}、終わりは run.ended。
 *   ランナーは進めない＝受け箱は読まれない（［止める］［追加の指示］・「この仕事に入る」は出さない。指示はその会話か RUNner の画面で）
 */

/** 追加の指示の行き先：AI に渡る／止まった・終わったので渡さなかった／この鍵では受け付けない／RUNner に届けられなかった */
export type NoteResult = "delivered" | "stopped" | "refused" | "not_sent";

export type RunViewState = "idle" | "working" | "waiting" | "done" | "stopped" | "failed";

export interface RunViewLine {
  kind: "start" | "text" | "tool" | "end" | "info";
  /** info のときは文言の番号（runPane.info.<text>）。ほかは出す文 */
  text: string;
  /** info の差し込み（{text}・{at} など） */
  params?: Record<string, string>;
}

export interface RunView {
  /** いちばん新しい依頼の題（run.started の title） */
  title: string | null;
  runId: string | null;
  state: RunViewState;
  /** ランナーが依頼を動かしている最中か（run.started のあと run.ended がまだ）＝受け箱を読んでいる間 */
  running: boolean;
  lines: RunViewLine[];
  /** まだ返事の無い承認の番号（いまの依頼の分。行が末尾から押し出されても次の回へ引き継ぐ・監査 r16-2） */
  approvals?: string[];
  /** 追加の指示ごとの行き先（pc.note の行） */
  notes: Record<string, NoteResult>;
  /** 終わりの理由（AI を起動できなかったときなど。run.ended の reason） */
  reason: string | null;
  /** 0 以外で終わったときの終了コード（止めたとき・理由があるときは null） */
  code: number | null;
  /** pc＝この PC のランナーが進める依頼／chat＝会話の AI が開いた依頼（ランナーは並べるだけ・受け箱は読まない） */
  target: "pc" | "chat";
  /** 追加の指示ごとの「AI が受け取った時刻」（note.given の行・ISO） */
  given: Record<string, string>;
}

/** 時刻（ISO）を「12:34」（この PC の時刻）に。読めなければ空 */
export function clockOf(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** ペインに残す行の数 */
export const RUN_VIEW_MAX_LINES = 300;
/** 追加の指示の長さの上限（ランナーは2000字で切る） */
export const RUN_NOTE_MAX = 2000;

const WAIT_TOOLS = /request_approval|ask_member/;
const CONTROL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const GOAL_KEY = /^[0-9a-f]{8}$/i;
const WAIT_STATUS = /waiting|approval|blocked|needs_/i;

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function s(v: unknown): string {
  return typeof v === "string" ? v : "";
}
function oneLine(t: string, max = 300): string {
  const x = t.replace(/\s+/g, " ").trim();
  return x.length > max ? `${x.slice(0, max)}…` : x;
}
function toolDetail(input: Record<string, unknown> | null): string {
  if (!input) return "";
  for (const k of ["file_path", "path", "command", "pattern", "query", "url", "title", "message"]) {
    const v = input[k];
    if (typeof v === "string" && v.trim()) return oneLine(v, 120);
  }
  return "";
}
function toolName(name: string): string {
  return name.replace(/^mcp__run__/, "RUNner：");
}

/**
 * 記録の末尾から、ペインに出す行と「いま」を作る。
 * 末尾だけを読むので、最初の行は途中から始まっていることがある（読めない行は読み飛ばす）。
 * prev（前の回の結果）を渡すと：
 * - 始まり・終わりの行が末尾から押し出されていたら、前の回の「どの依頼か・動いているか」を引き継ぐ
 *   （🚨 AI の出力が多いと run.started が末尾の外に出て、動いているのに［止める］が消えていた＝監査 2026-12-03）
 * - 一度読めた pc.note の結果は忘れない（行が押し出されたあと「届けました」に戻らない）
 */
/** この PC から［追加の指示］を送ってよい仕事か（会話の AI の依頼はランナーが読まないので送らない・監査 r15-1） */
export function runTakesNote(v: Pick<RunView, "running" | "target"> | null | undefined): boolean {
  return !!v?.running && v.target !== "chat";
}

export function runLogView(tail: string, prev?: RunView | null): RunView {
  const view: RunView = { title: null, runId: null, state: "idle", running: false, lines: [], notes: { ...(prev?.notes ?? {}) }, reason: null, code: null, target: prev?.target ?? "pc", given: { ...(prev?.given ?? {}) } };
  let waiting = false;
  let ended = false;
  let marked = false;
  // まだ返事の無い承認（番号ごと）。承認・却下で外す（監査 r15-3）
  const pendingAp = new Set<string>(prev?.approvals ?? []);
  // 待ちの出どころ（承認のお願いの道具か、人への質問か）。承認の返事で下ろすのは前者だけ（r17-1）
  let waitByApproval = false;
  const push = (l: RunViewLine) => {
    view.lines.push(l);
  };
  // いま表示している依頼の番号（始まりの行が押し出されたら、前の回の依頼）。別の依頼の終わり・状態の行で、この依頼を終わらせない（監査 r10-3・r10-4）
  const curId = () => view.runId ?? (marked ? null : prev?.runId ?? null);
  // 会話の AI の依頼（target: chat）の状態・終わりの行から、始まりの行が無くても「どの依頼か・会話の依頼か」を戻す（r10-4）
  const adopt = (o: Record<string, unknown>) => {
    const id = s(o.run_id);
    if (!id || o.target !== "chat" || curId() === id) return;
    marked = true;
    view.runId = id;
    view.title = null;
    view.target = "chat";
    view.running = true;
    view.state = "working";
    view.reason = null;
    view.code = null;
    waiting = false;
    waitByApproval = false;
    ended = false;
    pendingAp.clear();
  };
  for (const raw of tail.split("\n")) {
    const line = raw.trim();
    if (!line || line[0] !== "{") continue;
    let o: Record<string, unknown> | null = null;
    try {
      o = obj(JSON.parse(line));
    } catch {
      continue;
    }
    if (!o) continue;
    const type = s(o.type);
    if (type === "run.started") {
      marked = true;
      view.code = null;
      view.title = oneLine(s(o.title), 200) || null;
      view.runId = s(o.run_id) || null;
      view.running = true;
      view.state = "working";
      view.reason = null;
      view.target = o.target === "chat" ? "chat" : "pc";
      waiting = false;
      waitByApproval = false;
      ended = false;
      pendingAp.clear();
      push({ kind: "start", text: view.title ?? "" });
      if (view.target === "chat") push({ kind: "info", text: "chatRun" });
      continue;
    }
    if (type === "run.status") {
      // 会話の AI が開いた依頼の、状態と一言（RUNner の report_run_status の文）
      adopt(o);
      if (s(o.run_id) && curId() && s(o.run_id) !== curId()) continue;
      if (!ended) view.running = true;
      waiting = s(o.status) === "waiting_human";
      waitByApproval = false;
      if (!ended) view.state = waiting ? "waiting" : "working";
      const m = oneLine(s(o.message), 300);
      if (m) push({ kind: "text", text: m });
      continue;
    }
    if (type === "note.web") {
      const t = oneLine(s(o.text), 300);
      if (t) push({ kind: "info", text: "webNote", params: { text: t } });
      continue;
    }
    if (type === "note.given") {
      const id = s(o.id), at = s(o.at);
      if (!CONTROL_ID.test(id) || !at) continue;
      view.given[id] = at;
      push({ kind: "info", text: o.from === "pc" ? "givenPc" : "givenWeb", params: { at: clockOf(at) } });
      continue;
    }
    if (type === "approval") {
      const st = s(o.state);
      if (!(["pending", "approved", "rejected"].includes(st))) continue;
      // 別の依頼の承認の行（前の依頼の心拍が遅れて書いた）は、いまの依頼に数えない（r17-2）
      if (s(o.run_id) && curId() && s(o.run_id) !== curId()) continue;
      // ランナーは承認の行に必ず番号を書く（run-runner.mjs）。番号の無い行は数えない（r16-1）
      const apId = s(o.id);
      if (apId && st === "pending") pendingAp.add(apId);
      else if (apId) {
        pendingAp.delete(apId);
        // 承認のお願い（request_approval）で立った待ちは、返事が来て残りが無ければ下ろす（r16-3）
        if (pendingAp.size === 0 && waitByApproval) {
          waiting = false;
          waitByApproval = false;
        }
      }
      push({ kind: "info", text: `approval.${st}`, params: { text: oneLine(s(o.what), 200) } });
      continue;
    }
    if (type === "checks") {
      const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0);
      const all = n(o.total) > 0 && n(o.ok) === n(o.total);
      push({ kind: "info", text: all ? "checksPass" : "checks", params: { ok: String(n(o.ok)), total: String(n(o.total)), ng: String(n(o.ng)), unknown: String(n(o.unknown)) } });
      continue;
    }
    if (type === "run.ended") {
      // 別の依頼の終わり（前の依頼の終わりが、新しい依頼の後ろに来た）は、いまの依頼を終わらせない（監査 r10-3）
      const eid = s(o.run_id), cur = curId();
      if (eid && cur && eid !== cur) continue;
      // 始まりの行が押し出されて、前の回も無い＝この終わりの行から、どの依頼か・会話の依頼かを戻す（r10-4）
      if (eid && !cur) { view.runId = eid; if (o.target === "chat") view.target = "chat"; }
      marked = true;
      view.running = false;
      ended = true;
      const stopped = o.stopped === true;
      view.reason = oneLine(s(o.reason), 300) || null;
      // 0 以外で終わった（AI が途中で落ちた・利用上限で止められた 等）。理由が無くても「終わりました」にしない（監査 2026-12-03）
      view.code = !stopped && typeof o.code === "number" && o.code !== 0 ? o.code : null;
      // 会話の依頼は終わりの行が正（途中の waiting_human を持ち越さない・r15-2）。承認は返事が無いものが残っていれば待ち（r15-3）
      const waitAtEnd = (view.target === "chat" ? false : waiting) || pendingAp.size > 0;
      view.state = stopped ? "stopped" : view.reason || view.code !== null ? "failed" : waitAtEnd ? "waiting" : "done";
      push({ kind: "end", text: view.state === "failed" ? view.reason ?? `code:${view.code}` : view.state });
      continue;
    }
    if (type === "pc.note") {
      const id = s(o.id);
      if (!CONTROL_ID.test(id) || typeof o.delivered !== "boolean") continue;
      // 知らない理由・理由なしの「渡さなかった」は「止まった・終わった」と同じに扱う（約束）
      view.notes[id] = o.delivered ? "delivered" : o.reason === "refused" ? "refused" : o.reason === "not_sent" ? "not_sent" : "stopped";
      continue;
    }
    const noteTool = (name: string, input: Record<string, unknown> | null) => {
      const short = name.replace(/^mcp__run__/, "");
      if (short === "report_run_status") waiting = WAIT_STATUS.test(s(input?.status));
      else waiting = WAIT_TOOLS.test(short);
      waitByApproval = waiting && short === "request_approval";
      if (!ended) view.state = "working";
      const d = toolDetail(input);
      push({ kind: "tool", text: d ? `${toolName(name)}（${d}）` : toolName(name) });
    };
    if (type === "assistant") {
      // Claude Code：文と道具の呼び出し
      const content = obj(o.message)?.content;
      if (Array.isArray(content)) {
        for (const b0 of content) {
          const b = obj(b0);
          if (!b) continue;
          if (b.type === "text" && s(b.text).trim()) push({ kind: "text", text: oneLine(s(b.text)) });
          else if (b.type === "tool_use") noteTool(s(b.name), obj(b.input));
        }
      }
    } else if (type === "item.completed" || type === "item.started") {
      // Codex：文（agent_message）と道具
      const item = obj(o.item);
      const kind = s(item?.type);
      if (type === "item.completed" && kind === "agent_message" && s(item?.text).trim()) push({ kind: "text", text: oneLine(s(item?.text)) });
      else if (type === "item.started" && kind === "mcp_tool_call") noteTool(s(item?.server) === "run" ? `mcp__run__${s(item?.tool)}` : s(item?.tool), obj(item?.arguments));
      else if (type === "item.started" && (kind === "command_execution" || kind === "local_shell_call")) noteTool("Bash", { command: s(item?.command) });
    }
  }
  if (!marked && prev?.runId) {
    // 始まり・終わりの行が末尾に無い＝同じ依頼の途中。前の回の「どの依頼か・動いているか・終わり方」を引き継ぐ
    view.title = prev.title;
    view.runId = prev.runId;
    view.running = prev.running;
    view.reason = prev.reason;
    view.code = prev.code;
    view.target = prev.target;
    if (!prev.running) view.state = prev.state;
    else if (view.state === "idle") view.state = prev.state;
  }
  if (view.lines.length > RUN_VIEW_MAX_LINES) view.lines = view.lines.slice(-RUN_VIEW_MAX_LINES);
  view.approvals = [...pendingAp];
  return view;
}

/**
 * 記録の中で、いちばん新しい依頼が動いているか。始まり・終わりの行が無ければ null（判定できない）。
 * 「この仕事に入る」の直前に使う（オフィスの表示だけを頼りに、動いている会話に入らない）。
 */
export function latestRunOpen(text: string): boolean | null {
  let open: boolean | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{") || !line.includes('"run.')) continue;
    try {
      const t = obj(JSON.parse(line))?.type;
      if (t === "run.started") open = true;
      else if (t === "run.ended") open = false;
    } catch {
      // 読めない行は飛ばす
    }
  }
  return open;
}

// ── 受け箱（.run-control）

/** ファイルの番号（時刻＋乱数・ランナーの名前の決まり [A-Za-z0-9_-]{1,64} に合う形） */
export function newControlId(now = Date.now(), rand: () => number = Math.random): string {
  const r = Math.floor(rand() * 36 ** 6).toString(36).padStart(6, "0");
  return `u${now.toString(36)}_${r}`;
}

/**
 * 受け箱に置くファイルの場所。作業の置き場は、ゴールの作業フォルダ（AI が動く場所）の1つ上。
 * 番号・ゴールの番号の形が合わなければ null（ほかの場所に書かない）。
 */
export function controlPath(goalFolder: string, key: string, id: string): string | null {
  if (!GOAL_KEY.test(key) || !CONTROL_ID.test(id)) return null;
  const folder = goalFolder.replace(/[\\/]+$/, "");
  const m = /^(.*)[\\/]([^\\/]+)$/.exec(folder);
  if (!m || m[2] !== key || !m[1]) return null;
  return `${m[1]}/.run-control/${key}/${id}.json`;
}

/**
 * 書いている途中のファイル名（ランナーは「<番号>.json」しか読まない＝これは読まれない）。
 * 🚨 書き終えてから「<番号>.json」に名前を付け替える。書きかけをランナーが読むと「壊れたファイル」として
 *    読まずに消される（ランナー 0.8.4 の監査の直し）＝UNICREW には「消えた＝届いた」に見えてしまうため。
 */
export function controlTempName(id: string): string | null {
  return CONTROL_ID.test(id) ? `${id}.part` : null;
}

/**
 * 置いた指示がどうなったか。表示のたびに、いまの記録から決め直す（ファイルが消えたあとで pc.note の行が読めても直る）。
 * - pc.note があればそれに従う（false＝渡さなかった）
 * - 行が無いまま受け箱から消えた＝届いた（cf8c727 より前のランナー・止める合図）
 * - 消える前に依頼が終わった＝届けられなかった
 */
export function noteOutcome(id: string, gone: boolean, view: RunView | null): "waiting" | "missed" | NoteResult {
  const said = view?.notes[id];
  if (said) return said;
  if (gone) return "delivered";
  return view && !view.running ? "missed" : "waiting";
}

/** 受け箱に置く中身。空の指示・長すぎる指示は作らない（null） */
/** runId＝どの回あての指示か。付けると、ランナーは違う回にはこの指示を渡さない（回が入れ替わる瞬間に書いた指示を次の回に渡さない・監査 ptt-r2） */
export function controlBody(req: { stop: true } | { note: string; runId?: string | null }): string | null {
  if ("stop" in req) return JSON.stringify({ stop: true });
  const note = req.note.trim();
  if (!note || note.length > RUN_NOTE_MAX) return null;
  const body = JSON.stringify(req.runId ? { note, run_id: req.runId } : { note });
  return new TextEncoder().encode(body).length <= 8192 ? body : null;
}

// ── ターミナルに「この RUNner の仕事を映すペインを開いて」と頼む口（オフィスの見張り → ターミナル）

export interface RunPaneRequest {
  /** ゴールの番号8桁（ペインは1ゴールに1枚） */
  key: string;
  /** ゴールの作業フォルダ（一覧で取れた本当の場所） */
  folder: string;
  title: string;
  /** 始まりは見ていないが、返事待ちで止まっているのを見つけた（「始まりました」とは知らせない） */
  found?: boolean;
}

type RunPaneListener = (req: RunPaneRequest) => void;
const runPaneListeners = new Set<RunPaneListener>();
/** 受け取り手がまだいないうちに始まった仕事（見張りは同じ依頼を2回知らせないので、ここで預かる） */
let heldPanes: RunPaneRequest[] = [];
const HELD_PANES_MAX = 20;

export function onRunPane(fn: RunPaneListener): () => void {
  runPaneListeners.add(fn);
  const held = heldPanes;
  heldPanes = [];
  for (const req of held) fn(req);
  return () => {
    runPaneListeners.delete(fn);
  };
}

/** 受け取り手がいなければ false（預かって、受け取り手ができたら渡す）。ゴールの番号の形が合わなければ頼まない */
export function requestRunPane(req: RunPaneRequest): boolean {
  if (!GOAL_KEY.test(req.key) || !req.folder) return false;
  if (runPaneListeners.size === 0) {
    heldPanes = [...heldPanes.filter((x) => x.key !== req.key), req].slice(-HELD_PANES_MAX);
    return false;
  }
  for (const fn of [...runPaneListeners]) fn(req);
  return true;
}

/**
 * 見張りが「新しく始まった依頼」を見分ける（同じ依頼で何度もペインを開かない）。
 * 末尾に run.started があり、まだ run.ended が無い依頼だけを、1回だけ返す。
 */
export class RunStartSeen {
  private seen = new Set<string>();
  check(key: string, tail: string): RunView | null {
    const v = runLogView(tail);
    if (!v.running || !v.runId) return null;
    const id = `${key}:${v.runId}`;
    if (this.seen.has(id)) return null;
    this.seen.add(id);
    return v;
  }
}
