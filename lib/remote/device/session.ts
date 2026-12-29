/**
 * 端末の側の接続の進め方：中継への名乗り → Noise の握手 → 能力の取り決め → 続きから → 出来事と命令。
 *
 * - 通信（WebSocket）・暗号（Noise）・札の取り寄せ・時計・乱数は、呼ぶ側が渡す（DeviceHost）。ここは順番と状態だけ。
 * - 切れたら、ゆらぎ付きで 1・2・4…秒（上限 10 秒）あけてつなぎ直し、最後に受けた番号から続きを頼む。
 * - 札は、同じ接続のまま、期限の 60 秒前に取り替える。
 * - 命令は、つながっているときだけ送る（切れているあいだの命令をためて、あとから実行させない）。
 *   送ったあとに切れた命令は、つなぎ直したときに結果だけを問い合わせる（もう一度は実行させない）。
 * - 取り消し・使う PC の選び直し・版の食い違いは、自動ではつなぎ直さない。
 * - 見るだけで登録した端末にも、PC は同じ能力の一覧を返す。操作できるかは、つながった直後に
 *   「存在しない命令の結果」を 1 回問い合わせて知る（read_only が返れば見るだけ）。分かるまでは操作させない。
 */
import {
  canCommand,
  decodeBase64Url,
  encodeBase64Url,
  encodeFrame,
  negotiate,
  ourHello,
  parseCommandId,
  parseConvId,
  parseFrame,
  parseJobId,
  MAX_FRAME_BYTES,
  type CommandId,
  type CommandKind,
  type CommandState,
  type ConvId,
  type ErrorCode,
  type Frame,
  type Negotiated,
} from "../protocol";
import { prologue, ticketExp, TAG_LEN, type NoiseSession, type NoiseStart } from "./noise";
import { emptyConv, onEvent, onSnapshot, type ConvState, type ConvStep } from "./view";

/** 画面に出す知らせ（文は lib/messages の devices.remote.*） */
export type Notice =
  | "connecting"
  | "reconnecting"
  | "pc_asleep"
  | "busy"
  | "share_off"
  | "share_changed"
  | "paused"
  | "account_check"
  | "history_lost"
  | "revoked"
  | "choose_devices"
  | "ticket"
  | "version";
/** 自動ではつなぎ直さない知らせ */
const FINAL: readonly Notice[] = ["revoked", "choose_devices", "ticket", "version", "share_changed", "paused", "account_check"];

/** 通信の失敗と区別して、一覧や共有の選び直しが必要な場合だけ再試行を止める。 */
export class TicketStopped extends Error {
  constructor(readonly notice: "revoked" | "choose_devices" | "share_changed" | "paused" | "ticket" | "account_check") {
    super(notice);
  }
}

class PcOffline extends Error {}

/** 管理が返す決まった理由だけを画面用に変換する。PC 不在と通信障害は再試行できる。 */
export function ticketError(error: unknown): Error {
  const reason = error && typeof error === "object" && "reason" in error ? error.reason : undefined;
  if (reason === "offline") return new PcOffline("offline");
  if (reason === "choose_pcs") return new TicketStopped("choose_devices");
  if (reason === "revoked") return new TicketStopped("revoked");
  if (reason === "not_sharing" || reason === "unavailable") return new TicketStopped("share_changed");
  // 受付を止めている（使用量の上限・点検）。PC の共有は続いているので、共有の終わりとは言わない
  if (reason === "disabled") return new TicketStopped("paused");
  if (reason === "pending") return new TicketStopped("ticket");
  if (typeof reason === "string" && ["mfa_required", "mfa_setup_required", "access_blocked", "terms", "passkey", "login", "signin", "changed"].includes(reason))
    return new TicketStopped("account_check");
  return new Error("retry");
}

export type Phase = "idle" | "opening" | "relay" | "noise" | "hello" | "live" | "waiting" | "ended";

export type DeviceConfig = {
  pc: string;
  /** PC の静的公開鍵（32 バイト）。登録のときに受け取ったもの */
  pcPublic: Uint8Array;
  /** 端末の番号（端末の静的公開鍵から作る）と、端末の静的秘密鍵 */
  device: string;
  privateKey: Uint8Array;
  conv: string;
};

export interface DeviceHost {
  noise: NoiseStart;
  /** 中継へ新しい線を開く。開いたら opened()、届いたら message()、閉じたら closed() を呼ぶ。前の線の出来事は渡さない */
  open(): void;
  send(text: string): void;
  /** いまの線を閉じる（closed() は呼んでも呼ばなくてもよい） */
  close(): void;
  /** 管理から新しい札を取り寄せる */
  ticket(): Promise<string>;
  now(): number;
  /** 0 以上 1 未満 */
  random(): number;
  uuid(): string;
  /** 状態が変わった（画面を描き直す） */
  changed(): void;
  /** 本人の机だけで有効。通常の端末には追加の枠を送らない。 */
  desk?(message: unknown): void;
}

export type CommandOutcome =
  | { ok: true; state: CommandState; duplicate: boolean }
  | { ok: false; why: ErrorCode | "not_connected" | "view_only" | "bad_request" };

type Pending = { resolve: (o: CommandOutcome) => void; sentAt: number; asked: boolean };

/** 握手が終わるまでの待ち（開いてから） */
export const OPEN_TIMEOUT_MS = 10_000;
/** 札を取り替え始める、期限までの残り */
export const SWAP_BEFORE_MS = 60_000;
/** 札の取り替えに失敗したあと、次に試すまで */
export const SWAP_RETRY_MS = 10_000;
/** 続きを頼み直す最短の間 */
export const RESUME_GAP_MS = 2_000;
/** 共有されていない会話を、もう一度確かめる間 */
export const SHARE_RETRY_MS = 5_000;
/** 返事の来ない命令の結果を問い合わせるまで */
export const QUERY_AFTER_MS = 20_000;
/** PC が命令の番号を覚えているのは 24 時間。その手前からは、「無い」という答えを「届いていない」と読まない（二重に頼ませない） */
export const KNOWN_MS = 23 * 60 * 60 * 1000;
/** つなぎ直しの上限。画面を見て待っている人がいるので、PC 側（30 秒）より短くする */
export const MAX_BACKOFF_MS = 10_000;
/** これだけ続いた接続のあとは、つなぎ直しの間を最初に戻す。移動中は短い切断が続くので、長くしない */
export const STABLE_MS = 10_000;
/** 札が続けて断られたら、自動のつなぎ直しをやめる回数 */
export const MAX_TICKET_FAILS = 3;
/** 中継から届く 1 通（base64url の文字数）の上限 */
const MAX_SEALED_TEXT = Math.ceil(((MAX_FRAME_BYTES + TAG_LEN) * 4) / 3);

const utf8 = new TextEncoder();

/** つなぎ直しまでの間：1・2・4…秒（上限 10 秒）の半分から全部までに揺らす */
export function backoffMs(attempt: number, random: number): number {
  const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(Math.max(attempt, 0), 10));
  return Math.floor(base / 2 + (base / 2) * Math.min(Math.max(random, 0), 1));
}

export class DeviceSession {
  phase: Phase = "idle";
  notice: Notice | null = null;
  /** PC との取り決め（つながっていないときは null） */
  negotiated: Negotiated | null = null;
  conv: ConvState = emptyConv();

  private readonly cfg: DeviceConfig;
  private readonly host: DeviceHost;
  private readonly convId: ConvId;
  private noise: NoiseSession | null = null;
  private n = 0;
  private connId = "";
  private ticket = "";
  private exp = 0;
  /** 線を開き直すたびに増やす（遅れて返った札を、古い線に使わない） */
  private round = 0;
  private attempt = 0;
  private retryAt = 0;
  private deadline = 0;
  private liveAt = 0;
  private ticketFails = 0;
  /** 中継が名乗りを断った理由（閉じる理由より先に届く） */
  private refusedWhy = "";
  private swapping = false;
  private swapTicket = "";
  private swapAt = 0;
  /** 続きを頼む予定（undefined＝無い。null＝最初から） */
  private wantResume: number | null | undefined = undefined;
  private resumeAt = 0;
  private shareAt = 0;
  private readonly pending = new Map<string, Pending>();
  /** PC がこの端末の操作を受けるか（つながるたびに確かめ直す） */
  private control: "unknown" | "yes" | "no" = "unknown";
  private probe = "";

  constructor(cfg: DeviceConfig, host: DeviceHost) {
    const conv = parseConvId(cfg.conv);
    if (!conv) throw new Error("conv");
    this.cfg = cfg;
    this.host = host;
    this.convId = conv;
  }

  /** いまつながっていて、PC がこの端末の操作を受けると分かっているか */
  get canControl(): boolean {
    return this.phase === "live" && canCommand(this.negotiated) && this.control === "yes";
  }

  /** PC がこの端末の操作を受けるかが、もう分かっているか（分かるまでは「見るだけです」とも出さない） */
  get controlKnown(): boolean {
    return this.phase === "live" && (!canCommand(this.negotiated) || this.control !== "unknown");
  }

  start(): void {
    if (this.phase !== "idle") return;
    void this.begin();
  }

  /** 利用者が止めた・画面を離れた */
  stop(): void {
    this.end(null);
  }

  /** 画面が表に戻った：待っているなら、すぐにつなぎ直す */
  wake(): void {
    if (this.phase === "waiting") this.retryAt = this.host.now();
    this.tick();
  }

  /** 自動のつなぎ直しをやめた知らせ（取り消し・選び直し・札・版）のあとで、利用者がもう一度試す */
  retry(): void {
    if (this.phase !== "ended" || !this.notice || !FINAL.includes(this.notice)) return;
    this.phase = "idle";
    this.attempt = 0;
    this.ticketFails = 0;
    this.notice = null;
    void this.begin();
  }

  // ───────────── 線から ─────────────

  opened(): void {
    if (this.phase !== "opening" || !this.ticket) return;
    this.phase = "relay";
    this.host.send(JSON.stringify({ t: "hello", ticket: this.ticket, connId: this.connId }));
  }

  message(text: string): void {
    if (this.phase === "idle" || this.phase === "ended" || this.phase === "waiting" || this.phase === "opening") return;
    let m: { t?: unknown; ok?: unknown; why?: unknown; d?: unknown } | null;
    try {
      m = JSON.parse(text);
    } catch {
      return this.drop();
    }
    if (!m || typeof m !== "object") return this.drop();
    if (m.t === "ticket") return this.swapped(m.ok === true);
    // 中継が、端末から PC への 1 通を運ばなかった：PC とこちらで暗号の番号がずれるので、つなぎ直す
    if (m.t === "refused") return this.drop();
    if (this.phase === "relay") {
      if (m.t !== "hello") return this.drop();
      if (m.ok !== true) {
        this.refusedWhy = typeof m.why === "string" ? m.why : "failed";
        return;
      }
      return this.handshake();
    }
    if (m.t !== "data" || typeof m.d !== "string" || m.d.length > MAX_SEALED_TEXT) return this.drop();
    const bytes = decodeBase64Url(m.d);
    if (!bytes || !this.noise) return this.drop();
    if (this.phase === "noise") {
      try {
        this.noise.finish(bytes);
      } catch {
        return this.drop();
      }
      this.phase = "hello";
      const hello=ourHello();
      if(this.host.desk) hello.caps.push("desk.v1");
      this.sendFrame({ t: "hello", ...hello });
      return;
    }
    let frame: Frame;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(this.noise.open(bytes));
      if(this.host.desk && this.phase==="live" && this.deskReady && text.includes('"desk"')) {
        const item=JSON.parse(text);
        if(item?.t==="desk") {
          if(item.conv!==this.convId || !item.msg) return this.drop();
          this.host.desk(item.msg);
          return;
        }
      }
      const parsed = parseFrame(text);
      if (!parsed.ok) return this.drop();
      frame = parsed.frame;
    } catch {
      return this.drop();
    }
    this.onFrame(frame);
  }

  closed(_code: number, reason: string): void {
    if (this.phase === "idle" || this.phase === "ended" || this.phase === "waiting") return;
    const why = this.refusedWhy || reason;
    this.lost(why);
  }

  /** 1 秒ごとに呼ぶ */
  tick(): void {
    const now = this.host.now();
    if (this.phase === "waiting" && now >= this.retryAt) {
      void this.begin();
      return;
    }
    if ((this.phase === "opening" || this.phase === "relay" || this.phase === "noise" || this.phase === "hello") && this.deadline && now >= this.deadline) {
      this.drop();
      return;
    }
    if (this.phase !== "live") return;
    if (!this.swapping && this.exp - now <= SWAP_BEFORE_MS && now >= this.swapAt) this.swap();
    if (this.notice === "share_off" && now - this.shareAt >= SHARE_RETRY_MS) this.wantResume = this.conv.head > 0 ? this.conv.head : null;
    if (this.wantResume !== undefined && now - this.resumeAt >= RESUME_GAP_MS) this.resume(this.wantResume);
    if (canCommand(this.negotiated)) {
      for (const [id, p] of this.pending) {
        if (!p.asked && now - p.sentAt >= QUERY_AFTER_MS) this.ask(id, p);
      }
    }
  }

  // ───────────── 命令 ─────────────

  /**
   * 命令を送る。`job`＝送る・止めるは表示の印（view.stamp）、承認・却下は確認の番号（view.question.id）。
   * つながっていない・見るだけのときは送らない。
   */
  private deskReady=false;
  deskWatch(msg: unknown) {
    if(this.phase!=="live" || !this.deskReady || !this.noise) return false;
    const text=JSON.stringify({t:"desk",conv:this.convId,msg});
    return utf8.encode(text).length<=MAX_FRAME_BYTES && this.sendText(text);
  }

  deskCheck(id:string):Promise<CommandOutcome>{
    const commandId=parseCommandId(id);
    if(!this.deskReady||!commandId||this.phase!=="live"||this.pending.has(commandId))
      return Promise.resolve({ok:false,why:"not_connected"});
    return new Promise(resolve=>{
      this.pending.set(commandId,{resolve,sentAt:this.host.now(),asked:true});
      this.sendFrame({t:"query",commandId});
    });
  }

  deskDo(id: string, call: Record<string,unknown>) {
    if(!this.deskReady || !parseCommandId(id)) return Promise.resolve<CommandOutcome>({ok:false,why:"bad_request"});
    return this.command("send","desk_v1","",{id,call});
  }

  command(kind: CommandKind, job: string, text?: string, desk?: {id:string;call:Record<string,unknown>}): Promise<CommandOutcome> {
    if (this.phase !== "live" || !this.noise) return Promise.resolve({ ok: false, why: "not_connected" });
    if (!canCommand(this.negotiated) || this.control !== "yes") return Promise.resolve({ ok: false, why: "view_only" });
    const commandId = parseCommandId(desk?.id ?? this.host.uuid());
    if(commandId && this.pending.has(commandId)) return Promise.resolve({ok:false,why:"bad_request"});
    const jobId = parseJobId(job);
    if (!commandId || !jobId || (kind === "send") !== (typeof text === "string")) return Promise.resolve({ ok: false, why: "bad_request" });
    const frame: Frame = { t: "command", commandId, conv: this.convId, job: jobId, kind, ...(typeof text === "string" ? { payload: { text, ...(desk ? {desk: desk.call as import("../protocol").JsonValue} : {}) } } : {}) };
    const encoded = encodeFrame(frame);
    if (!encoded.ok) return Promise.resolve({ ok: false, why: encoded.code });
    return new Promise<CommandOutcome>((resolve) => {
      this.pending.set(commandId, { resolve, sentAt: this.host.now(), asked: false });
      if (!this.sendText(encoded.text)) this.settle(commandId, { ok: false, why: "not_connected" });
    });
  }

  // ───────────── 中 ─────────────

  private async begin(): Promise<void> {
    const round = ++this.round;
    this.phase = "opening";
    this.discard();
    this.negotiated = null;
    this.control = "unknown";
    this.probe = "";
    this.n = 0;
    this.refusedWhy = "";
    this.swapping = false;
    this.ticket = "";
    this.deadline = 0;
    // つなぎ直しのあいだは、前の知らせ（再接続・PC の接続待ち）を出したままにする
    if (!this.notice) this.say("connecting");
    let ticket: string;
    try {
      ticket = await this.host.ticket();
    } catch (error) {
      if (round === this.round && this.phase === "opening") {
        if (error instanceof TicketStopped) this.end(error.notice);
        else this.wait(error instanceof PcOffline ? "pc_asleep" : "reconnecting");
      }
      return;
    }
    if (round !== this.round || this.phase !== "opening") return;
    this.ticket = ticket;
    this.exp = ticketExp(ticket) ?? 0;
    this.connId = this.host.uuid();
    this.deadline = this.host.now() + OPEN_TIMEOUT_MS;
    this.host.open();
  }

  private handshake(): void {
    try {
      this.noise = this.host.noise(this.cfg.privateKey, this.cfg.pcPublic, prologue(this.connId, this.cfg.device, this.cfg.pc));
      const first = this.noise.first();
      this.phase = "noise";
      this.n += 1;
      this.host.send(JSON.stringify({ t: "data", n: this.n, d: encodeBase64Url(first) }));
    } catch {
      this.drop();
    }
  }

  private sendText(text: string): boolean {
    if (!this.noise) return false;
    try {
      const sealed = this.noise.seal(utf8.encode(text));
      this.n += 1;
      this.host.send(JSON.stringify({ t: "data", n: this.n, d: encodeBase64Url(sealed) }));
      return true;
    } catch {
      this.drop();
      return false;
    }
  }

  private sendFrame(frame: Frame): boolean {
    const e = encodeFrame(frame);
    return e.ok && this.sendText(e.text);
  }

  private onFrame(frame: Frame): void {
    if (this.phase === "hello") {
      if (frame.t === "error" && frame.code === "choose_devices") return this.end("choose_devices");
      if (frame.t !== "hello") return this.drop();
      const negotiated = negotiate(ourHello(), frame);
      if (negotiated.mode === "none") return this.end("version");
      this.negotiated = negotiated;
      this.deskReady = !!this.host.desk && frame.caps.includes("desk.v1");
      this.phase = "live";
      this.deadline = 0;
      this.liveAt = this.host.now();
      this.ticketFails = 0;
      this.scheduleSwap();
      this.say(null);
      this.resume(this.conv.head > 0 ? this.conv.head : null);
      this.host.desk?.({t:this.deskReady?"ready":"old"});
      if (!canCommand(negotiated)) {
        this.control = "no";
        for (const id of [...this.pending.keys()]) this.settle(id, { ok: false, why: "view_only" });
        return;
      }
      // 操作を受けるかを確かめる（存在しない命令の結果を問い合わせる。見るだけの端末には read_only が返る）
      const probe = parseCommandId(this.host.uuid());
      this.probe = probe ?? "";
      if (probe) this.sendFrame({ t: "query", commandId: probe });
      // 送ったあとに切れた命令は、結果だけを問い合わせる（もう一度は実行させない）
      for (const [id, p] of this.pending) this.ask(id, p);
      return;
    }
    if (this.phase !== "live") return;
    switch (frame.t) {
      case "event":
        if (frame.conv === this.convId) this.step(onEvent(this.conv, frame.seq, frame.data));
        return;
      case "snapshot":
        if (frame.conv === this.convId) this.step(onSnapshot(this.conv, frame.seq, frame.snapshot));
        return;
      case "result": {
        if (frame.commandId === this.probe) return this.probed("yes");
        const p = this.pending.get(frame.commandId);
        const forgotten = frame.state === "none" && !!p && this.host.now() - p.sentAt >= KNOWN_MS;
        this.settle(frame.commandId, { ok: true, state: forgotten ? "unknown" : frame.state, duplicate: frame.duplicate === true });
        return;
      }
      case "error":
        return this.onError(frame.code, frame.commandId);
      default:
        // hello のやり直し・端末から PC へ向かう種類は、読み飛ばす
        return;
    }
  }

  private onError(code: ErrorCode, commandId?: CommandId): void {
    if (commandId && commandId === this.probe) return this.probed(code === "read_only" ? "no" : "unknown");
    if (commandId) {
      // この命令の答えを先に決める（下の probed が「見るだけになった」で上書きすると、断られたことが分からなくなる）
      this.settle(commandId, { ok: false, why: code });
      if (code === "read_only") this.probed("no");
      return;
    }
    if (code === "choose_devices") return this.end("choose_devices");
    if (code === "not_bound") {
      // この会話はいま共有されていない：表示を消し、間をあけて確かめ直す
      this.conv = emptyConv();
      this.shareAt = this.host.now();
      this.wantResume = undefined;
      return this.say("share_off");
    }
    if (code === "history_lost") {
      this.conv = emptyConv();
      this.wantResume = null;
      return this.say("history_lost");
    }
    if (code === "unsupported") return this.end("version");
    // 形の違う枠・大きすぎる枠を送ったと言われた：この接続はやめて、つなぎ直す
    this.drop();
  }

  private step(s: ConvStep): void {
    this.conv = s.state;
    if (s.need === "resume") this.wantResume = s.state.head;
    else if (s.need === "restart") this.wantResume = null;
    else if (s.changed) {
      this.wantResume = undefined;
      if (this.notice === "share_off" || this.notice === "history_lost") this.notice = null;
    }
    if (s.changed || s.need !== "none") this.host.changed();
    if (this.wantResume !== undefined && this.host.now() - this.resumeAt >= RESUME_GAP_MS) this.resume(this.wantResume);
  }

  private resume(last: number | null): void {
    this.wantResume = undefined;
    this.resumeAt = this.host.now();
    this.shareAt = this.resumeAt;
    this.sendFrame({ t: "resume", conv: this.convId, lastSeq: last });
  }

  private ask(id: string, p: Pending): void {
    const commandId = parseCommandId(id);
    if (!commandId) return;
    p.asked = true;
    this.sendFrame({ t: "query", commandId });
  }

  private probed(control: "unknown" | "yes" | "no"): void {
    this.probe = "";
    if (this.control === control) return;
    this.control = control;
    if (control === "no") for (const id of [...this.pending.keys()]) this.settle(id, { ok: false, why: "view_only" });
    this.host.changed();
  }

  private settle(id: string, outcome: CommandOutcome): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    p.resolve(outcome);
  }

  private swap(): void {
    const round = this.round;
    this.swapping = true;
    this.host.ticket().then(
      (ticket) => {
        if (round !== this.round || this.phase !== "live") return;
        this.swapTicket = ticket;
        this.host.send(JSON.stringify({ t: "ticket", ticket }));
      },
      (error) => {
        if (round !== this.round) return;
        if (error instanceof TicketStopped) return this.end(error.notice);
        this.swapping = false;
        this.swapAt = this.host.now() + SWAP_RETRY_MS;
      },
    );
  }

  // 60 秒以下の札を、受け取った直後から毎秒更新しない。長い札は従来どおり期限の 60 秒前。
  private scheduleSwap(): void {
    const now = this.host.now();
    this.swapAt = Math.max(this.exp - SWAP_BEFORE_MS, now + Math.floor((this.exp - now) / 2));
  }

  private swapped(ok: boolean): void {
    if (!this.swapping) return;
    this.swapping = false;
    const exp = ok ? ticketExp(this.swapTicket) : null;
    if (exp) {
      this.ticket = this.swapTicket;
      this.exp = exp;
      this.scheduleSwap();
    } else this.swapAt = this.host.now() + SWAP_RETRY_MS;
    this.swapTicket = "";
  }

  /** この線をやめて、つなぎ直す */
  private drop(): void {
    if (this.phase === "idle" || this.phase === "ended" || this.phase === "waiting") return;
    const why = this.refusedWhy || "failed";
    this.host.close();
    this.lost(why);
  }

  private lost(why: string): void {
    const now = this.host.now();
    if (this.phase === "live" && now - this.liveAt >= STABLE_MS) this.attempt = 0;
    this.discard();
    this.negotiated = null;
    this.round += 1;
    if (why === "revoked") return this.end("revoked");
    // 中継が「この PC は、いま使う PC に入っていない」と断った（無料の台数を超えていて、選ばれていない）。
    // つなぎ直しても同じなので、やめて「使う PC を選び直す必要があります」を出す（PC の登録は消えていない）
    if (why === "choose_pcs") return this.end("choose_devices");
    if (why === "bad_ticket" || why === "wrong_relay" || why === "old_gen" || why === "expired") {
      this.ticketFails += 1;
      if (this.ticketFails >= MAX_TICKET_FAILS) return this.end("ticket");
    }
    this.wait(why === "unknown_pc" ? "pc_asleep" : why === "too_many" ? "busy" : "reconnecting");
  }

  private wait(notice: Notice): void {
    this.phase = "waiting";
    this.retryAt = this.host.now() + backoffMs(this.attempt, this.host.random());
    this.attempt += 1;
    this.say(notice);
  }

  private end(notice: Notice | null): void {
    const was = this.phase;
    this.phase = "ended";
    this.round += 1;
    this.discard();
    this.negotiated = null;
    if (was !== "idle" && was !== "ended" && was !== "waiting") this.host.close();
    // 線が閉じても、送信済みの指示は PC で実行された可能性がある。
    for (const id of [...this.pending.keys()]) this.settle(id, { ok: true, state: "unknown", duplicate: false });
    // 取り消されたら、それまでに受けた会話も画面から消す（もう見てよい端末ではない）
    if (notice === "revoked") this.conv = emptyConv();
    this.say(notice);
  }

  /** 握手と暗号化の状態を捨てる（鍵の置き場を返す） */
  private discard(): void {
    const noise = this.noise;
    this.noise = null;
    try {
      noise?.free?.();
    } catch {
      // すでに返してある
    }
  }

  private say(notice: Notice | null): void {
    this.notice = notice;
    this.host.changed();
  }
}
