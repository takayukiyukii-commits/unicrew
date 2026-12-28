// PC の部屋（PC 1台に1つ）＝中継。決まりの本体は room-core.mjs（手元の Node の中継と同じファイル）。
// ここがするのは、Durable Objects の入れ物につなぐことだけ：
// - 線は「休止できる WebSocket」で受ける（だれも話していない間は、部屋をメモリから降ろせる）。
//   降りる前の状態（PC の札の期限・世代・許した端末・線ごとの札の中身）は、部屋の保存場所と、線に付けた控えに残し、起きたときに組み立て直す
// - 札を確かめる鍵の一覧は、鍵の部屋から、札の付いた1通（名乗り・札の取り替え）のたびに取る
// - 本人の部屋の台帳は、PC の名乗り・端末の一覧の1通のたびに先に取りに行き、決まりの本体へは取った分をそのまま見せる
//   （取りに行ったときに、PC が当てはめたと名乗った番号を本人の部屋が覚える）
// - だれも登録していない PC は、札が通っても名乗らせない（PC を外したあとも、前の札は期限まで通るため）
// - 1通ずつ順に扱う（部屋をまたぐ待ちのあいだに、次の1通が先に入らないように）
// - 名乗る前の線は、この部屋に決めた数まで（超えたら 429 で受けない）。決めた時間のうちに名乗らなければ、部屋の中の時計（setTimeout）で閉じる。
//   時計が動いているあいだは部屋がメモリに残る（長くても、名乗るまで待つ時間のあいだ）。名乗る前の線が無くなったら時計を止める。
//   部屋が起きたとき（restore）に名乗る前の線が残っていたら、時計を仕掛け直す。
//   目覚まし（alarm）にしない理由：線を1本受けるたびに保存場所へ書くことになる（仕掛ける・外すで2回）。時計なら書かない
// - 端末の新しい接続を入れる前に、本人の部屋に「この PC は、いま使える PC か」を聞く（登録が上限を超えていて、選んだ PC に入っていなければ choose_pcs）
// 中身（d）は暗号文のまま運び、読まない。記録は log.mjs の型だけ（札・中身・鍵・番号の生の値が入る道が無い）。
import { DurableObject } from "cloudflare:workers";
import { makeLog } from "../../log.mjs";
import { HELLO_WAIT_MS, MAX_RAW, MAX_WAITING, makeRoomCore, seqOf } from "../../room-core.mjs";
import { peekPc, trustFrom, verifyTicket } from "../../ticket.mjs";
import { clockOf, devMode, num, stubs } from "./env.mjs";
import { production } from "../production/intake.mjs";

const freshRate = () => ({ window: -1, count: 0, over: 0 });
/** 札の取り替えの1通の大きさの目安（札は 2048 文字まで）。これより大きい1通では、鍵の一覧を取り直さない */
const TICKET_MESSAGE_MAX = 4096;
/** 札は通るが、だれも登録していない PC の名乗り */
const NO_OWNER = Symbol("no_owner");
/** その線は、もう名乗ったか（PC の線＝名乗りが通った。端末の線＝部屋に入った） */
const named = (l) => (l.kind === "pc" ? !!l.state.room : !!l.state.at);
/** 先に取りに行くものを決めるために、1通を読む（読めなければ null。断るのは決まりの本体） */
const parse = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

export class PcRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.clock = clockOf(env);
    // 運用では部屋の件数だけを使う。試験用の接続記録はメモリにも蓄積しない。
    this.log = makeLog(this.clock, production(env) ? { keep: 0 } : undefined);
    this.relayId = env.RELAY_ID ?? "relay-0";
    /** 札を確かめる鍵の表（鍵の部屋から取ったもの） */
    this.trust = new Map();
    /** 本人の部屋から先に取った分（その1通を扱うあいだだけ） */
    this.view = null;
    /** 線 → その線の状態（決まりの本体に渡す形） */
    this.lines = new Map();
    this.queue = Promise.resolve();
    this.pcId = null;
    this.owner = null;
    this.registration = null;
    this.nextExpiry = null;
    this.observed = new Map();
    this.savedRoom = "null";
    this.roomWrites = 0;
    this.woke = Date.now();
    /** 名乗る前の線：待つ時間（実時間）と、この部屋が同時に持てる数 */
    this.helloWaitMs = num(env.HELLO_WAIT_MS, HELLO_WAIT_MS);
    this.maxWaiting = num(env.MAX_WAITING, MAX_WAITING);
    /** 名乗る前の線の時間切れを見る時計（仕掛けていなければ null） */
    this.timer = null;
    /** 端末の新しい接続を断る理由（その1通を扱うあいだだけ。本人の部屋に聞いた結果） */
    this.gateWhy = null;
    this.core = makeRoomCore({
      relayId: this.relayId,
      perSec: num(env.PER_SEC, 50),
      maxPerPc: num(env.MAX_PER_PC, 8),
      overSeconds: 3,
      clock: this.clock,
      log: this.log,
      trust: () => this.trust,
      registration: production(env) ? () => this.registration : null,
      observed: this.observed,
      owner: {
        // PC が当てはめた番号は、先に取りに行ったとき（sync）に本人の部屋が覚えている
        ack: () => {},
        pending: () => this.view?.pending ?? [],
        revokesAfter: () => this.view?.revokes ?? [],
      },
      gate: () => this.gateWhy,
    });
    ctx.blockConcurrencyWhile(() => this.restore());
  }

  /** 1つずつ順に */
  run(fn) {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  /** 起きたとき：保存場所と、線に付けた控えから、部屋を組み立て直す */
  async restore() {
    this.owner = (await this.ctx.storage.get("owner")) ?? null;
    if (production(this.env)) {
      this.registration = (await this.ctx.storage.get("registration")) ?? null;
      this.nextExpiry = await this.ctx.storage.getAlarm();
    }
    const meta = (await this.ctx.storage.get("room")) ?? null;
    const socks = this.ctx.getWebSockets().map((ws) => ({ ws, a: ws.deserializeAttachment() ?? {} }));
    let room = null;
    if (meta) {
      const mine = socks.find((s) => s.a.k === "pc" && s.a.reg === meta.reg && s.ws.readyState === 1);
      // 既存の部屋は保存行に期限がある。新しい部屋では同じ登録の PC の線にだけ期限を残す。
      const exp = mine && (Object.hasOwn(mine.a, "exp") ? mine.a.exp : meta.exp);
      if (mine && Number.isSafeInteger(exp) && exp > 0) {
        room = { pc: mine.ws, id: meta.id, exp, gen: meta.gen, devices: new Set(meta.devices), conns: new Map(), reg: meta.reg, sent: meta.sent ?? 0 };
        this.core.rooms.set(meta.id, room);
        this.pcId = meta.id;
        this.savedRoom = JSON.stringify(meta);
      }
    }
    for (const { ws, a } of socks) {
      if (ws.readyState !== 1) continue;
      this.pcId ??= a.p ?? null;
      if (a.k === "pc") {
        if (room && room.pc === ws) this.lines.set(ws, { kind: "pc", state: { room, path: a.p }, saved: JSON.stringify(a) });
        else if (a.reg) this.shut(ws, 4000, "failed"); // 名乗り済みなのに部屋が残っていない：PC につなぎ直してもらう
        else this.lines.set(ws, { kind: "pc", state: { room: null, path: a.p }, saved: JSON.stringify(a), t: a.t ?? 0 });
      } else if (a.conn) {
        if (room && a.reg === room.reg) {
          const conn = { id: a.conn, claims: a.claims, ws, open: true, up: freshRate(), down: freshRate() };
          room.conns.set(conn.id, conn);
          this.lines.set(ws, { kind: "dev", state: { at: { room, conn }, path: a.p }, saved: JSON.stringify(a) });
        } else this.shut(ws, 4000, "failed"); // PC の線が無くなった端末の線
      } else this.lines.set(ws, { kind: "dev", state: { at: null, path: a.p }, saved: JSON.stringify(a), t: a.t ?? 0 });
    }
    if (!room && meta) await this.ctx.storage.delete("room");
    // 名乗る前の線が残っていたら、時間切れを見る時計を仕掛け直す（控えに残した「受けた時刻」から数える）
    this.arm();
    await this.scheduleExpiry(room);
  }

  // 休眠中も期限で閉じる。更新で期限が延びた場合は前の目覚ましで見直し、通信ごとの書き込みを避ける。
  async scheduleExpiry(room) {
    if (!production(this.env)) return;
    if (!room) {
      if (this.nextExpiry !== null) await this.ctx.storage.deleteAlarm();
      this.nextExpiry = null;
      return;
    }
    let next = room.exp;
    for (const conn of room.conns.values()) if (conn.open) next = Math.min(next, conn.claims.exp);
    if (this.nextExpiry !== null && this.nextExpiry <= next) return;
    await this.ctx.storage.setAlarm(next);
    this.nextExpiry = next;
  }

  alarm() {
    return this.run(async () => {
      this.nextExpiry = null;
      const now = this.clock.now();
      const room = this.core.rooms.get(this.pcId);
      if (!room) return;
      for (const conn of [...room.conns.values()]) {
        if (conn.claims.exp <= now) this.core.deviceClosed({ at: { room, conn } }, "expired");
      }
      if (room.exp <= now) {
        this.core.pcClosed({ room });
        this.shut(room.pc, 4001, "expired");
      }
      await this.after();
    });
  }

  shut(ws, code, why) {
    try {
      ws.close(code, why);
    } catch {
      // もう閉じている
    }
  }

  lineOf(ws) {
    let l = this.lines.get(ws);
    if (!l) {
      const a = ws.deserializeAttachment() ?? {};
      l = { kind: a.k === "pc" ? "pc" : "dev", state: a.k === "pc" ? { room: null, path: a.p } : { at: null, path: a.p }, saved: "", t: a.t ?? 0 };
      this.lines.set(ws, l);
    }
    return l;
  }

  /** 線を受ける（管理の Worker が /pc/<PC の番号>・/ws/<PC の番号> をここへ回す） */
  async fetch(req) {
    const [, kind, pc] = new URL(req.url).pathname.split("/");
    // 名乗る前の線は、この部屋に決めた数まで（名乗った線＝PC の線・入った端末の線は数えない）。超えた分は線として受けない
    if (this.waiting() >= this.maxWaiting) {
      this.core.counts.refused += 1;
      this.log.write("reject", { result: "too_many" });
      return new Response(null, { status: 429, headers: { "retry-after": "10" } });
    }
    const t = production(this.env) ? Number(req.headers.get("x-uc-admitted")) : Date.now();
    if (!Number.isSafeInteger(t) || t + this.helloWaitMs <= Date.now()) return new Response(null, { status: 429, headers: { "retry-after": "10" } });
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    this.pcId ??= pc;
    // t＝線を受けた時刻（実時間）。名乗るまでのあいだ、線に付けた控えに残す（部屋がメモリから降りても、待った時間を忘れない）
    const a = { k: kind === "pc" ? "pc" : "dev", p: pc, t };
    server.serializeAttachment(a);
    this.lines.set(server, { kind: a.k, state: a.k === "pc" ? { room: null, path: pc } : { at: null, path: pc }, saved: JSON.stringify(a), t });
    // 名乗らないままの線を、決めた時間で閉じるための時計（もう仕掛けてあれば、そのまま。先に受けた線の時刻で鳴る）
    this.arm();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** 名乗る前の線の数（開いている線だけ） */
  waiting() {
    let n = 0;
    for (const [ws, l] of this.lines) if (ws.readyState === 1 && !named(l)) n += 1;
    return n;
  }

  /** 名乗る前の線のうち、いちばん早い時間切れの時刻に時計を仕掛ける（もう仕掛けてあれば、そのまま。待っている線が無ければ、何もしない） */
  arm() {
    if (this.timer !== null) return;
    let next = null;
    for (const [ws, l] of this.lines) {
      if (ws.readyState !== 1 || named(l)) continue;
      const due = (l.t ?? 0) + this.helloWaitMs;
      next = next === null ? due : Math.min(next, due);
    }
    if (next === null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run(() => this.sweep()).catch(() => {});
    }, Math.max(0, next - Date.now()));
  }

  /** 決めた時間のうちに名乗らなかった線を閉じる。まだ待っている線があれば、その時刻に時計を仕掛け直す */
  sweep() {
    const now = Date.now();
    for (const [ws, l] of [...this.lines]) {
      if (ws.readyState !== 1 || named(l)) continue;
      if ((l.t ?? 0) + this.helloWaitMs > now) continue;
      this.core.counts.refused += 1;
      this.log.write("reject", { result: "timeout" });
      this.lines.delete(ws);
      this.shut(ws, 4001, "timeout");
    }
    this.arm();
  }

  webSocketMessage(ws, message) {
    return this.run(() => this.onMessage(ws, message));
  }

  webSocketClose(ws, code, reason) {
    return this.run(() => this.onClose(ws, code, reason));
  }

  webSocketError(ws) {
    return this.run(() => this.onClose(ws, 1011, "failed"));
  }

  async loadTrust() {
    this.trust = trustFrom(await stubs(this.env).keys().jwks());
  }

  /**
   * PC の名乗りの前に：札が通る名乗りなら、本人の部屋から「まだ当てはめていない分」を取っておく。
   * 返り値＝PC が名乗った番号。札が通らない名乗りは null（断るのは決まりの本体）。札は通るが、だれも登録していない PC は NO_OWNER
   */
  async viewForRegister(st, m) {
    if (m?.t !== "register") return null;
    const pc = peekPc(m.ticket);
    if (!pc || pc !== st.path) return null;
    const v = verifyTicket(this.trust, m.ticket, { now: this.clock.now(), relay: this.relayId, gen: 0 });
    if (!v.ok || v.claims.role !== "pc") return null;
    if (!this.owner || (production(this.env) && (!this.registration || v.claims.registration !== this.registration))) return NO_OWNER;
    const applied = seqOf(m.owner_seq);
    this.view = await stubs(this.env).owner(this.owner).sync({ pc, applied });
    return applied;
  }

  /**
   * 端末の名乗りの前に：札が通り、許した端末の名乗りなら、本人の部屋に「この PC は、いま使える PC か」を聞いておく。
   * 使えない（登録が上限を超えていて、選んだ PC に入っていない）なら、決まりの本体が choose_pcs で断る（つながっている線には掛けない）。
   * 札が通らない名乗りでは聞かない（札より先に、選び直しのことを教えない。断るのは決まりの本体）
   */
  async gateForHello(raw) {
    this.gateWhy = null;
    const room = this.pcId ? this.core.rooms.get(this.pcId) : null;
    if (!this.owner || !room || room.exp <= this.clock.now() || raw.length > MAX_RAW) return;
    const m = parse(raw);
    if (m?.t !== "hello") return;
    const v = verifyTicket(this.trust, m.ticket, { now: this.clock.now(), relay: this.relayId, gen: room.gen });
    if (!v.ok || (production(this.env) && v.claims.registration !== this.registration) ||
        v.claims.role === "pc" || v.claims.pc !== room.id || !room.devices.has(v.claims.device)) return;
    try {
      const g = await stubs(this.env).owner(this.owner).gate({ pc: room.id });
      this.gateWhy = g.ok ? null : g.why === "choose_pcs" ? "choose_pcs" : "unknown_pc";
    } catch {
      // 本人の部屋を呼べなかった：入れずに断る（端末がつなぎ直す）
      this.gateWhy = "failed";
    }
  }

  /** 端末の一覧の前に：一覧に重ねる取り消しを、本人の部屋から取っておく */
  async viewForDevices(m) {
    if (!this.owner) return;
    this.view = await stubs(this.env).owner(this.owner).sync({ pc: this.pcId, applied: seqOf(m.owner_seq) });
  }

  async onMessage(ws, message) {
    if (ws.readyState !== 1) return;
    const l = this.lineOf(ws);
    const binary = typeof message !== "string";
    const raw = binary ? "" : message;
    const st = l.state;
    this.view = null;
    this.gateWhy = null;
    if (l.kind === "pc") {
      const had = st.room;
      let applied = null;
      // 先に取りに行くものは、1通の種類（JSON の t）で決める。文字の一部が似ているだけの1通で取り違えない
      const m = !binary && raw.length <= MAX_RAW ? parse(raw) : null;
      try {
        if (m && !st.room) {
          await this.loadTrust();
          applied = await this.viewForRegister(st, m);
          if (applied === NO_OWNER) {
            // PC を外したあとも、前の札は期限まで通る。だれも登録していない PC は、札が通っても名乗らせない
            this.log.write("reject", { result: "unknown_pc" });
            this.lines.delete(ws);
            this.shut(ws, 4001, "unknown_pc");
            return this.after();
          }
        } else if (m?.t === "ticket") await this.loadTrust();
        else if (m?.t === "devices") await this.viewForDevices(m);
      } catch {
        // 鍵の部屋・本人の部屋を呼べなかった：取り消しを見落とした一覧で進めない。線を閉じて、PC につなぎ直してもらう
        this.log.write("reject", { result: "failed" });
        if (st.room) this.core.pcClosed(st);
        this.lines.delete(ws);
        this.shut(ws, 4000, "failed");
        return this.after();
      }
      this.core.pcMessage(st, ws, raw, binary);
      // PC の前で断った・外した端末。本人の部屋を、この1通の順番待ちの中では待たない（互いに待ち合って止まるため）
      if (had && st.room && m?.t === "devices" && typeof m.drop === "string" && Array.isArray(m.devices) && !m.devices.includes(m.drop)) {
        this.ctx.waitUntil(stubs(this.env).owner(this.owner).dropDevice({ pc: st.room.id, device: m.drop })
          .catch(() => this.log.write("reject", { result: "failed" })));
      }
      if (!had && st.room) {
        // 名乗りが通った：この名乗りの印と、本人の部屋の知らせをどの番号まで渡したか
        st.room.reg = crypto.randomUUID();
        st.room.sent = Math.max(applied ?? 0, ...(this.view?.pending ?? []).map((m) => seqOf(m.seq)));
      }
    } else {
      if (!binary && (!st.at || (raw.length <= TICKET_MESSAGE_MAX && parse(raw)?.t === "ticket"))) {
        try {
          await this.loadTrust();
        } catch {
          // 運用時に再取得できなければ、外された可能性のある旧一覧で付け直さない。
          if (production(this.env)) this.trust = new Map();
        }
      }
      if (!binary && !st.at) await this.gateForHello(raw);
      this.core.deviceMessage(st, ws, raw, binary);
    }
    this.view = null;
    this.gateWhy = null;
    return this.after();
  }

  async onClose(ws, code, reason) {
    const l = this.lines.get(ws);
    this.lines.delete(ws);
    if (l) {
      if (l.kind === "pc") this.core.pcClosed(l.state);
      else this.core.deviceClosed(l.state);
    }
    this.shut(ws, code >= 3000 && code <= 4999 ? code : 1000, typeof reason === "string" ? reason : "");
    return this.after();
  }

  /** 1通を扱ったあと：変わった状態を残す。名乗る前の線が無くなったら、時計を止める（だれも話していない間に、部屋をメモリから降ろせるように） */
  async after() {
    await this.persist();
    if (this.timer !== null && this.waiting() === 0) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** 部屋の状態と、線ごとの控えを残す（変わったときだけ書く）。札そのもの・中身は残さない（札の中身のうち、番号と期限だけ） */
  async persist() {
    const room = this.pcId ? this.core.rooms.get(this.pcId) : null;
    // 期限は線の寿命にだけ関係する。札が替わるたびに部屋の保存行を書き直さない。
    const meta = room && room.pc?.readyState === 1 ? { id: room.id, gen: room.gen, devices: [...room.devices], reg: room.reg, sent: room.sent ?? 0 } : null;
    await this.scheduleExpiry(meta ? room : null);
    const s = JSON.stringify(meta);
    if (s !== this.savedRoom) {
      if (meta) {
        await this.ctx.storage.put("room", meta);
        this.roomWrites++;
      } else await this.ctx.storage.delete("room");
      this.savedRoom = s;
    }
    for (const [ws, l] of this.lines) {
      if (ws.readyState !== 1) continue;
      const st = l.state;
      const a =
        l.kind === "pc"
          ? { k: "pc", p: st.path, ...(st.room ? { reg: st.room.reg, exp: st.room.exp } : { t: l.t ?? 0 }) }
          : { k: "dev", p: st.path, ...(st.at?.conn.open ? { conn: st.at.conn.id, claims: st.at.conn.claims, reg: st.at.room.reg } : st.at ? {} : { t: l.t ?? 0 }) };
      const as = JSON.stringify(a);
      if (as !== l.saved) {
        ws.serializeAttachment(a);
        l.saved = as;
      }
    }
  }

  // ───────────── 本人の部屋・管理の Worker から呼ぶ口 ─────────────

  /** この PC を登録した本人 */
  async ownerOf() {
    return this.owner;
  }

  setOwner({ pc, owner }) {
    return this.run(async () => {
      if (this.owner && this.owner !== owner) return { ok: false };
      this.pcId ??= pc;
      if (production(this.env)) this.registration ??= crypto.randomUUID();
      const stamp = this.registration ? { registration: this.registration } : {};
      await this.ctx.storage.put({ owner, ...stamp });
      this.owner = owner;
      return { ok: true, ...stamp };
    });
  }

  // 退会した人の登録だけを空にする。名乗る前の線と、目覚まし・再開用の控えも残さない。
  forget({ owner }) {
    return this.run(async () => {
      if (this.owner !== owner) return { ok: true };
      if (this.timer !== null) clearTimeout(this.timer);
      this.timer = null;
      for (const ws of this.ctx.getWebSockets()) this.shut(ws, 4001, "revoked");
      this.lines.clear();
      this.core.rooms.clear();
      this.observed.clear();
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.nextExpiry = null;
      this.savedRoom = "null";
      this.owner = this.registration = this.pcId = null;
      return { ok: true };
    });
  }

  /** PC を外した：本人との結び付きを消し、PC の線を閉じる（その PC の端末の線も閉じる） */
  clearOwner({ pc, owner }) {
    return this.run(async () => {
      if (this.owner !== owner) return { ok: false };
      this.owner = null;
      this.registration = null;
      await this.ctx.storage.delete(["owner", "registration"]);
      const room = this.core.rooms.get(pc);
      if (room) {
        const ws = room.pc;
        const l = this.lines.get(ws);
        if (l) this.core.pcClosed(l.state);
        this.lines.delete(ws);
        this.shut(ws, 4001, "revoked");
      }
      await this.persist();
      return { ok: true };
    });
  }

  /** いまの世代（端末の札に入れる）。PC の線が無ければ 0 */
  async gen({ pc }) {
    return this.core.rooms.get(pc)?.gen ?? 0;
  }

  /** 予算で新規受付を止めた間、同じ本人の生きている PC の更新だけを続ける。 */
  async connected({ pc, owner }) {
    const room = this.core.rooms.get(pc);
    return this.owner === owner && room?.pc?.readyState === 1 && room.exp > this.clock.now();
  }

  /** PC で許可した一覧に載っている端末にだけ、端末の札を発行する。 */
  async permitted({ pc, device, owner, renewing }) {
    const room = this.core.rooms.get(pc);
    if (this.owner !== owner) return null;
    // PC より先に端末が復帰した場合は、未許可の端末とは分けて待たせる。
    if (!room || !(await this.connected({ pc, owner }))) return "offline";
    if (!room.devices.has(device)) return null;
    if (renewing && ![...room.conns.values()].some((c) =>
      c.open && c.claims.device === device && c.claims.exp > this.clock.now())) return null;
    return { gen: room.gen, registration: this.registration ?? undefined };
  }

  /**
   * 本人の部屋の知らせ（署名つき・番号の順）を受ける：1件ずつ、中継の側にも当てはめ、PC へ渡す。返り値＝最後の1件を PC の線へ渡せたか。
   * 名乗りのときに渡し済みの番号・前に渡した番号は、もう一度は渡さない。渡せなかった1件の先は渡さない（後の番号を先に渡さない）。
   */
  ownerPush({ pc, list }) {
    return this.run(async () => {
      this.pcId ??= pc;
      const room = this.core.rooms.get(pc);
      if (!room || !Array.isArray(list)) return { delivered: false };
      let delivered = false;
      for (const m of list) {
        if (Number.isSafeInteger(m?.seq) && m.seq <= (room.sent ?? 0)) {
          delivered = true;
          continue;
        }
        delivered = this.core.ownerEvent(pc, m);
        if (!delivered) break;
        if (Number.isSafeInteger(m?.seq)) room.sent = m.seq;
      }
      await this.persist();
      return { delivered };
    });
  }

  // ───────────── 操作の口から呼ぶもの ─────────────

  /** 部屋の中の数と記録。操作の口が開いているとき（試験の操作・管理の代わりの操作）だけ答える */
  async devInfo({ pc }) {
    if (!devMode(this.env)) return null;
    return {
      conns: this.core.rooms.get(pc)?.conns.size ?? 0,
      log: this.log.lines,
      counts: this.core.counts,
      obs: this.core.obsOf(pc),
      sockets: this.ctx.getWebSockets().length,
      lines: this.lines.size,
      waiting: this.waiting(),
      timer: this.timer !== null,
      woke: this.woke,
      roomWrites: this.roomWrites,
      now: this.clock.now(),
    };
  }

  /** 形をそのまま PC へ渡す（流し直し・番号の無いもの・形の違う番号を試す）。試験の操作（DEV_CONTROL=1）のときだけ */
  devRaw({ pc, message }) {
    return this.run(async () => (this.env.DEV_CONTROL === "1" ? this.core.rawToPc(pc, message) : false));
  }
}
