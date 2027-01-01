/**
 * スマホとの共有中だけ、会話を中継との線（src-tauri/src/remote_relay/）へ流し、
 * 端末からの命令を、既存の端末接続（owned_link）と同じ決まりで会話へ入れる。
 *
 * - 共有の選び方・見るだけ／操作の区別・許可の確かめは、既存のもの（owner-link.ts の共有・owner-view.ts の RemoteView）をそのまま使う。
 *   新しい決まりは作らない。端末ごとの見るだけ／操作は、PC 役（Rust）が登録のときの範囲で決める（見るだけの端末の命令は read_only）。
 * - 出すのは、既存の共有で端末へ渡している表示（RemoteView.snapshot）の一部だけ。1 枠（16KB）に収まるように、古い行から落とす。
 *   秘密の入力欄・AI のログイン情報・ファイルシステムは、もともと表示に入っていない（ここでも足さない）。
 * - 中身は PC で許可した本人のスマホだけが読める（端末どうしの暗号化）。ここで伏せるのは、鍵やパスワードの値に見える文だけ
 *   （shareable）。「パスワードの欄を直した」のような話まで伏せると、仕事の報告が読めなくなる。
 * - Rust がいまの共有に対して接続を用意した後だけ、差分を送る。
 * - 許可・確認の文を 1 枠に収めるために切ったときは、端末からは答えられないようにする（canAnswer: false・「PC で確かめて」の印）。
 * - 端末の命令は、会話へ入れる直前に札で Rust へ確かめる（`remote_relay_check`：その命令を出した接続がいまも生きていて、
 *   紐付けが渡したときと同じ世代か）。通らなければ入れない（端末が切れた・取り消された・共有が終わったあとの命令を入れない）。
 */
import { ownerAccess, ownerTarget, RemoteView, type DirectCommand, type OwnerContext, type Sharing } from "../office/owner-view";
import { shareable } from "../office/shareable";
import { remember, viewReply, type Sent, type Snapshot } from "../office/view-delta";
import { t } from "../i18n";

/** Rust から窓へ命令を渡す出来事の名前（owned_link の owner-link://request とは別） */
export const RELAY_EVENT = "remote-relay://request";
/** 1 つの出来事・まとめの JSON の上限（UTF-8 のバイト数）。枠の上限 16KB から、包みの分を残す */
export const VIEW_BUDGET = 12 * 1024;
/** 表示を確かめる間 */
export const RELAY_TICK_MS = 1000;
/** 収まらないときに残す許可・確認の文の長さ（字）。切ったら端末からは答えられない */
export const QUESTION_KEEP = 900;

type Limits = { remote: "off" | "view" | "control"; askOnly?: boolean; outside?: boolean };
export type RelayAct = Exclude<DirectCommand, { action: "view" }>;
export type RelayMessage = { ticket: string; scope: string; request: unknown };
/** RUNner の画面（全部の会話を見る側）からの頼み。1つの会話だけの共有では応えられない */
export type DeskKnock = { scope: string; conn: string; opened: number; device: string; msg: { t: string } };
type Shown = Snapshot & { question?: { id: string; text: string; canAnswer: boolean }; terminal?: string; diff?: string; tools?: unknown[] };

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
/** 文字（コードポイント）の単位で切る（サロゲートの片方だけを残さない） */
const head = (s: string, n: number) => Array.from(s).slice(0, n).join("");
const tail = (s: string, n: number) => Array.from(s).slice(-n).join("");

/** 組織の制限から、この共有を流してよいか・操作を許すか（既存の reviewGrant と同じ区別：off＝流さない、view＝見るだけ）。 */
export function relayAccess(limits: Limits | undefined) {
  const remote = limits?.remote;
  return { share: remote === "view" || remote === "control", control: remote === "control" };
}

/**
 * 段2の線へ流してよい表示か。既存の端末接続の receive の current() と同じ確かめ（同じ共有・同じ会話・実際に効く設定が同じ）から、
 * UNIHUB の許可の確かめだけを除いたもの。違えば undefined（流さない・命令も入れない）。
 */
export function relayContextFor(
  started: Sharing,
  current: Sharing | undefined,
  context: OwnerContext | undefined,
  accessOf: (office: OwnerContext["office"]) => string = ownerAccess,
): OwnerContext | undefined {
  return started === current && context && ownerTarget(context.office) === started.target &&
    !!started.access && started.access === accessOf(context.office) ? context : undefined;
}

/**
 * 表示を 1 枠に収める。古い行から落とし、それでも大きければターミナルは末尾・差分は先頭だけを残し、最後に文を短くする。
 * 印（stamp）・確認の番号・送れるか・動いているかは落とさない。
 * 許可・確認の文を切ったときは、切ったこと（「PC で確かめてください」）を書き、端末からは答えられないようにする
 * （全部を見せずに承認させない。ask-text.ts の「切ったときは切ったことを書く」と同じ考え）。
 */
export function fitView(view: Shown, budget = VIEW_BUDGET): Shown {
  const v = JSON.parse(JSON.stringify(view)) as Shown;
  const fits = () => bytes(v) <= budget;
  while (!fits() && v.lines.length > 1) v.lines.shift();
  if (!fits() && typeof v.terminal === "string") v.terminal = tail(v.terminal, 1500);
  if (!fits() && typeof v.diff === "string") v.diff = head(v.diff, 1500);
  if (!fits() && v.lines.length) v.lines = v.lines.map(l => ({ name: head(l.name, 90), text: head(l.text, 1000) }));
  if (!fits()) { delete v.terminal; delete v.diff; delete v.tools; }
  if (!fits() && v.question) {
    const cut = head(v.question.text, QUESTION_KEEP);
    if (cut !== v.question.text) v.question = { ...v.question, text: `${cut}…\n${t("devices.onPc")}`, canAnswer: false };
  }
  if (!fits()) v.lines = [];
  return v;
}

/** 共有中の仕事の番号：表示の印（送る・止める）と、答えられる確認の番号（承認・却下）。 */
export function relayJobs(view: Shown): string[] {
  const jobs = [view.stamp];
  if (view.question?.canAnswer && view.question.id) jobs.push(view.question.id);
  return jobs.filter(j => typeof j === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(j));
}

/** Rust が渡した命令を、既存の DirectCommand の形として読む（形が違えば undefined） */
export function relayCommand(raw: unknown): RelayAct | undefined {
  if (!raw || typeof raw !== "object") return;
  const r = raw as Record<string, unknown>;
  const keys = Object.keys(r).sort().join(",");
  if (r.action === "send" && keys === "action,stamp,text" && typeof r.text === "string" && typeof r.stamp === "string")
    return { action: "send", text: r.text, stamp: r.stamp };
  if (r.action === "stop" && keys === "action,stamp" && typeof r.stamp === "string") return { action: "stop", stamp: r.stamp };
  if (r.action === "answer" && keys === "action,allow,prompt" && typeof r.prompt === "string" && typeof r.allow === "boolean")
    return { action: "answer", prompt: r.prompt, allow: r.allow };
  return undefined;
}

/** 出来事の作り方：前に流した表示からの差分（view-delta の形）と、表示全体（まとめに使う）。変わっていなければ undefined。 */
export class RelayFeed {
  private last?: Sent;
  next(view: Shown): { data: object; full: object } | undefined {
    const now = remember(view);
    if (now.mark === this.last?.mark) return;
    const before = this.last;
    this.last = now;
    const full = { ...now.view, mark: now.mark };
    return { data: before ? viewReply(now, before, before.mark) : full, full };
  }
}

export interface RelayHost {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  /** いまも同じ共有か（owner-link.ts の確かめを通った会話）。違えば undefined */
  context: () => OwnerContext | undefined;
  limits: () => Limits | undefined;
}

/** 1 つの共有を、段2の線へ流す。共有が終わったら stop。 */
export class RelayShare {
  readonly view = new RemoteView(shareable);
  private feed = new RelayFeed();
  private bound = "";
  /** 最後に紐付けた、端末から答えられる確認の番号（文を切った確認・答えられない確認は入らない） */
  private answerable?: string;
  private busy = false;
  private stopped = false;
  constructor(private share: Sharing, private host: RelayHost) {}

  private async bind(jobs: string[] | undefined, control: boolean, answerable?: string) {
    const key = JSON.stringify([jobs, control]);
    this.answerable = jobs ? answerable : undefined;
    if (key === this.bound) return;
    this.bound = key;
    // 外すときは、この共有の紐付けだけを外す（あとから始まった共有の紐付けは消さない）
    if (jobs) await this.host.invoke("remote_relay_share", { shared: [{ conv: this.share.id, jobs, control }] });
    else await this.host.invoke("remote_relay_unshare", { conv: this.share.id });
  }

  /** 表示を確かめ、変わっていれば紐付けと出来事を渡す（紐付けを先に渡す：端末が新しい印を受けたときには使える） */
  async tick() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      const context = this.host.context();
      const access = relayAccess(this.host.limits());
      const shown = context && access.share ? await this.view.snapshot(context, this.share) : undefined;
      if (this.stopped) return;
      if (!shown?.ok) { await this.bind(undefined, false); return; }
      const fitted = fitView(shown as Shown);
      const q = fitted.question;
      await this.bind(relayJobs(fitted), access.control, q?.canAnswer ? q.id : undefined);
      const ev = this.feed.next(fitted);
      if (ev && !this.stopped) {
        try { await this.host.invoke("remote_relay_emit", { conv: this.share.id, data: ev.data, full: ev.full }) }
        // 紐付けが外された（本体の取り消しなど）：次の確かめで紐付けから渡し直す
        catch { this.bound = ""; this.feed = new RelayFeed() }
      }
    } finally { this.busy = false }
  }

  /** 端末からの命令。会話へ入れる直前に Rust へ確かめ、既存の RemoteView.act の決まりで会話へ入れ、入れたかどうかを返す */
  async receive(msg: RelayMessage | DeskKnock) {
    if ("msg" in msg) {
      // RUNner の画面は会話の一覧を待っている。黙っていると、つなぎ直しを繰り返すだけになるので、PC で選び直すことを伝える
      const { scope, conn, opened, device } = msg;
      if (!this.stopped && scope === this.share.id && msg.msg?.t === "watch")
        await this.host.invoke("remote_relay_desk_send", { scope, conn, opened, device, msg: { t: "access", state: "single" } });
      return;
    }
    let ok = false;
    try {
      const request = relayCommand(msg.request);
      const allowed = () => !this.stopped && !!request && msg.scope === this.share.id && relayAccess(this.host.limits()).control &&
        // 承認・却下は、端末から答えられるとして紐付けた確認にだけ（文を切った確認には答えさせない）
        (request.action !== "answer" || request.prompt === this.answerable);
      if (request && allowed() && this.host.context()) {
        // 入れる直前に確かめる：その命令を出した接続がいまも生きていて、紐付けが渡したときと同じ世代か（1 つの札で 1 回だけ）
        const live = await this.host.invoke<boolean>("remote_relay_check", { ticket: msg.ticket });
        const context = this.host.context();
        if (live === true && allowed() && context) ok = this.view.act(context, request);
      }
    } catch (error) { console.warn("端末からの操作を処理できませんでした", error instanceof Error ? error.name : "request") }
    try {
      // 会話へ入れたあとに共有が終わっても「入れた」と返す（断ったと返すと、同じ依頼をもう一度送らせてしまう）
      await this.host.invoke("remote_relay_reply", { ticket: msg.ticket, reply: { ok } });
    } catch { /* 待っている側が時間切れにする */ }
    if (ok) void this.tick();
  }

  async stop() {
    this.stopped = true;
    this.bound = "";
    this.answerable = undefined;
    // この共有の紐付けだけを外す（すぐあとに始まった新しい共有の紐付けを消さない）
    try { await this.host.invoke("remote_relay_unshare", { conv: this.share.id }) } catch { /* 門が閉じている */ }
  }
}
