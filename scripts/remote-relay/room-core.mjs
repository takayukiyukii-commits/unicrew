// 中継の決まりそのもの（通信の入れ物に依らない部分）。手元の中継（relay.mjs＝Node の ws）と、
// Workers＋Durable Objects の中継（workers/src/index.mjs）が、同じこのファイルを使う。
// 中継がすることは次だけ。中身（d）は暗号文のまま運び、読まない。
// - 札の確かめ（署名・行き先の中継・期限・失効の世代・知らない PC・取り消した端末）。端末の札は PC へも渡し、PC も自分で確かめる。
//   同じ接続のまま札を取り替えられる（{t:"ticket"}）
// - 本人の部屋の台帳（取り消し・組織の制限・端末の登録）を、番号つきで PC へ渡す（線が無い間の分は、つなぎ直したときに渡す）
// - 1台（PC）に8本まで・1通 16KB（暗号文で 16KB＋印 16 バイト）まで・枠そのもので 32KB まで（両向き）
// - 1本につき毎秒50通まで（端末→PC と PC→端末を別々に数える。3秒続けて超えたら、その1本を切る）
// - 取り消し（PC が世代を上げたら、捨てた端末の接続と古い世代の札の接続を閉じる）
// - 名乗る前の線（PC は register、端末は hello が通る前）は、決めた時間（HELLO_WAIT_MS）で閉じ、1台（PC）につき決めた数（MAX_WAITING）まで。
//   線を数えるのは入れ物の側（relay.mjs・workers/src/pc-room.mjs）。値はここに置いて、2つの中継でそろえる
// 線（ws）に求めるのは readyState（1＝開いている）・send(文字列)・close(番号, 理由) だけ。
import { peekPc, verifyTicket } from "./ticket.mjs";

/** 平文の上限（lib/remote/protocol.ts の MAX_FRAME_BYTES と同じ）と、ChaChaPoly の印 */
export const MAX_PLAIN = 16 * 1024;
export const TAG = 16;
/** 中身の見えない1通（d を base64url から戻した大きさ）の上限 */
export const MAX_SEALED = MAX_PLAIN + TAG;
/** 枠そのもの（JSON の文字列）の上限。base64url で 4/3 倍になる分と包みの分 */
export const MAX_RAW = 32 * 1024;
/** 名乗る前の線を待つ時間（実時間）。端末の側が握手を待つ時間（lib/remote/device/session.ts の OPEN_TIMEOUT_MS）と同じ */
export const HELLO_WAIT_MS = 10_000;
/** 名乗る前の線を、1台（PC）につき同時に持てる数（名乗った線＝PC の線・入った端末の線は数えない） */
export const MAX_WAITING = 16;
/** PC・端末の番号の形（道の名前にも使う） */
export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** PC が当てはめ済みと名乗った番号（安全な整数でなければ 0＝何も当てはめていない側に倒す） */
export const seqOf = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const FINAL = new Set(["revoked", "bad_ticket", "wrong_relay", "expired", "old_gen", "unknown_pc"]);
const CLOSE_RESULTS = new Set([...FINAL, "replaced", "too_fast", "failed", "ok", "too_many"]);

/**
 * @param {{
 *   relayId: string, perSec: number, maxPerPc: number, overSeconds: number,
 *   clock: { now: () => number },
 *   log: { write: (kind: string, f?: object) => void },
 *   trust: () => Map<string, unknown>,
 *   owner: { ack: (pc: string, applied: number) => void, pending: (pc: string, applied: number) => any[], revokesAfter: (pc: string, applied: number) => { device: string | null }[] },
 *   gate?: (pc: string) => string | null, registration?: (() => string | null) | null,
 *   rooms?: Map<string, any>, counts?: { forwarded: number, refused: number }, observed?: Map<string, any>,
 * }} d
 */
export function makeRoomCore(d) {
  const { relayId, perSec, maxPerPc, overSeconds, clock, log, owner } = d;
  // 運用の札は登録ごとの印にも結び付ける。退会・再登録の前に出した札は更新にも使えない。
  function checkTicket(ticket, options) {
    const v = verifyTicket(d.trust(), ticket, options);
    if (v.ok && d.registration && (!d.registration() || v.claims.registration !== d.registration()))
      return { ok: false, why: "bad_ticket" };
    return v;
  }
  /** PC ごとの部屋：PC の線・いまの世代・許した端末・つながっている端末 */
  const rooms = d.rooms ?? new Map();
  const counts = d.counts ?? { forwarded: 0, refused: 0 };
  /** PC が名乗り（seen）と一覧（listed）で渡した、当てはめ済みの番号（試験で見るだけ） */
  const observed = d.observed ?? new Map();
  const obsOf = (pc) => {
    if (!observed.has(pc)) observed.set(pc, { seen: null, listed: null });
    return observed.get(pc);
  };
  /** PC から届いた一覧に、PC がまだ当てはめていない本人の部屋の取り消しを重ねる（取り消した端末を一覧へ戻さない） */
  function withOwnerRevokes(pc, devices, applied) {
    const set = new Set(devices);
    for (const r of owner.revokesAfter(pc, applied)) {
      if (r.device) set.delete(r.device);
      else set.clear();
    }
    return set;
  }
  /** 本人の部屋の1件を、中継の側にも当てはめる（取り消した端末を、PC が当てはめるまでのあいだも通さない） */
  function applyOwner(room, m) {
    if (m.t !== "revoke") return;
    if (m.device) room.devices.delete(m.device);
    else room.devices.clear();
    for (const c of [...room.conns.values()]) if (!room.devices.has(c.claims.device)) closeConn(room, c, "revoked");
  }

  function toPc(room, m) {
    if (room.pc?.readyState === 1) room.pc.send(JSON.stringify(m));
  }

  function closeConn(room, conn, why, tellPc = true) {
    if (!conn.open) return;
    conn.open = false;
    room.conns.delete(conn.id);
    log.write("close", { id: conn.id, result: CLOSE_RESULTS.has(why) ? why : "failed" });
    if (tellPc) toPc(room, { t: "close", conn: conn.id });
    if (conn.ws.readyState === 1) conn.ws.close(4000, why);
  }

  /** 中身の見えない1通の大きさ。base64url でないものは -1 */
  function sealedSize(v) {
    if (typeof v !== "string" || !/^[A-Za-z0-9_-]*$/.test(v)) return -1;
    return Buffer.from(v, "base64url").length;
  }

  /**
   * 1本・1つの向きの通数を数える。返り値＝運んでよければ null、超えた分は "rate_limited"、3秒続けて超えたら "too_fast"。
   * @param {{ window: number, count: number, over: number }} st
   */
  function rate(st) {
    const sec = Math.floor(clock.now() / 1000);
    if (sec !== st.window) {
      if (st.window >= 0) st.over = st.count > perSec && sec === st.window + 1 ? st.over + 1 : 0;
      st.window = sec;
      st.count = 0;
    }
    st.count += 1;
    if (st.count <= perSec) return null;
    return st.over + 1 >= overSeconds ? "too_fast" : "rate_limited";
  }

  /** 札を確かめて部屋に入れる。返り値＝接続か、断る理由。`path`＝道の名前に書かれた PC の番号（あれば、札と同じでなければ断る） */
  function admit(ws, hello, path) {
    const pc = peekPc(hello.ticket) ?? "";
    if (path && pc !== path) {
      log.write("reject", { result: "bad_ticket" });
      return { why: "bad_ticket" };
    }
    const room = rooms.get(pc);
    // PC の札の期限が過ぎた部屋は、無いものとして扱う（PC が札を取り替えるまで、新しい接続を入れない）
    if (!room || room.pc?.readyState !== 1 || room.exp <= clock.now()) {
      log.write("reject", { result: "unknown_pc" });
      return { why: "unknown_pc" };
    }
    const v = checkTicket(hello.ticket, { now: clock.now(), relay: relayId, gen: room.gen });
    if (!v.ok) {
      log.write("reject", { result: v.why });
      return { why: v.why };
    }
    if (v.claims.role === "pc" || v.claims.pc !== room.id) {
      log.write("reject", { result: "bad_ticket" });
      return { why: "bad_ticket" };
    }
    if (!room.devices.has(v.claims.device)) {
      log.write("reject", { result: "revoked" });
      return { why: "revoked" };
    }
    // 入れ物の側が「いまは新しい接続を入れない PC」と答えた（Workers の形：登録が上限を超えていて、選んだ PC に入っていない＝choose_pcs）。
    // 札が通り、許した端末と分かったあとで見る（札が通らない相手には、選び直しのことを教えない）。つながっている線には掛けない
    const gated = d.gate?.(room.id) ?? null;
    if (gated) {
      log.write("reject", { result: gated });
      return { why: gated };
    }
    const old = room.conns.get(hello.connId);
    if (old) closeConn(room, old, "replaced");
    if (room.conns.size >= maxPerPc) {
      log.write("reject", { result: "too_many" });
      return { why: "too_many" };
    }
    const conn = {
      id: hello.connId,
      claims: v.claims,
      ws,
      open: true,
      up: { window: -1, count: 0, over: 0 },
      down: { window: -1, count: 0, over: 0 },
    };
    room.conns.set(conn.id, conn);
    log.write("connect", { id: conn.id, result: "ok", count: room.conns.size });
    // 端末の札を PC へも渡す（PC が署名・PC の番号・端末・世代・期限を自分で確かめる）
    toPc(room, { t: "open", conn: conn.id, device: v.claims.device, ticket: hello.ticket });
    return { room, conn };
  }

  /** 端末からの1通。大きさと速さだけ見て、暗号文のまま PC へ。返り値＝断った理由（運んだら null）。 */
  function fromDevice(room, conn, raw) {
    const rawSize = Buffer.byteLength(raw);
    if (conn.claims.exp <= clock.now()) {
      closeConn(room, conn, "expired");
      return { n: null, why: "expired" };
    }
    const r = rate(conn.up);
    if (r === "too_fast") {
      // 切る前に、送り元（端末）へ断った理由を返す
      log.write("rate", { result: "too_fast" });
      if (conn.ws.readyState === 1) conn.ws.send(JSON.stringify({ t: "refused", n: null, why: "too_fast" }));
      closeConn(room, conn, "too_fast");
      return { n: null, why: "too_fast" };
    }
    if (r) {
      log.write("rate", { result: "rate_limited" });
      return { n: null, why: "rate_limited" };
    }
    if (rawSize > MAX_RAW) {
      log.write("rate", { result: "too_big", size: rawSize });
      return { n: null, why: "too_big" };
    }
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return { n: null, why: "bad_message" };
    }
    const n = Number.isInteger(m?.n) ? m.n : null;
    if (m?.t === "ticket") return swapDeviceTicket(room, conn, m.ticket);
    if (m?.t !== "data") return { n, why: "bad_message" };
    const size = sealedSize(m.d);
    if (size < 0) return { n, why: "bad_message" };
    if (size > MAX_SEALED) {
      log.write("rate", { result: "too_big", size });
      return { n, why: "too_big" };
    }
    counts.forwarded += 1;
    toPc(room, { t: "data", conn: conn.id, d: m.d });
    return null;
  }

  /**
   * 同じ接続のまま札を取り替える。同じ PC・同じ端末・いまの世代以上・期限内の札だけを受ける。
   * 受けたら PC へも渡し（PC も確かめる）、端末へ結果を返す。断ったときは前の札のまま（期限で閉じる）。
   */
  function swapDeviceTicket(room, conn, ticket) {
    const v = checkTicket(ticket, { now: clock.now(), relay: relayId, gen: room.gen });
    const ok = v.ok && v.claims.role !== "pc" && v.claims.pc === room.id && v.claims.device === conn.claims.device;
    log.write("ticket", { id: conn.id, result: ok ? "ok" : v.ok ? "bad_ticket" : v.why });
    if (!ok) {
      if (conn.ws.readyState === 1) conn.ws.send(JSON.stringify({ t: "ticket", ok: false, why: v.ok ? "bad_ticket" : v.why }));
      return null;
    }
    conn.claims = v.claims;
    toPc(room, { t: "ticket", conn: conn.id, ticket });
    if (conn.ws.readyState === 1) conn.ws.send(JSON.stringify({ t: "ticket", ok: true }));
    return null;
  }

  /**
   * PC の線の1通。最初の1通で名乗る（PC 用の札）。`line`＝その線の状態（{ room: null, path?: 道の名前の PC の番号 }）。
   * @param {{ room: any, path?: string }} line
   */
  function pcMessage(line, ws, raw, isBinary) {
    if (isBinary) return ws.close(4002, "bad_message");
    let room = line.room;
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return ws.close(4002, "bad_message");
    }
    // 枠そのものの大きさは、PC からのどの種類にも掛ける（名乗り・端末の一覧・中身）。
    // いまある接続宛ての中身だけは、端末→PC と同じく速さを数えてから見る（下の data の分かれ道）
    const rawSize = Buffer.byteLength(raw);
    const toConn = room && m?.t === "data" && typeof m.conn === "string" && room.conns.has(m.conn);
    if (rawSize > MAX_RAW && !toConn) {
      counts.refused += 1;
      if (!room) {
        log.write("reject", { result: "too_big", size: rawSize });
        return ws.close(4002, "too_big");
      }
      log.write("rate", { result: "too_big", size: rawSize });
      // 当てはめなかったことを PC に返す（端末の一覧を黙って捨てると、PC は取り消したつもりになる）
      if (ws.readyState === 1) ws.send(JSON.stringify({ t: "refused", why: "too_big" }));
      return;
    }
    if (!room) {
      const pc = peekPc(m?.ticket);
      const v =
        m?.t === "register" && pc && (!line.path || line.path === pc)
          ? checkTicket(m.ticket, { now: clock.now(), relay: relayId, gen: 0 })
          : { ok: false, why: "bad_ticket" };
      if (!v.ok || v.claims.role !== "pc" || !Number.isInteger(m.gen) || !Array.isArray(m.devices)) {
        const why = v.ok ? "bad_ticket" : v.why;
        log.write("reject", { result: why });
        return ws.close(4001, why);
      }
      const old = rooms.get(pc);
      if (old) {
        for (const c of [...old.conns.values()]) closeConn(old, c, "failed", false);
        old.pc?.close(4000, "replaced");
      }
      room = {
        pc: ws,
        id: pc,
        exp: v.claims.exp,
        gen: m.gen,
        devices: new Set(m.devices.filter((x) => typeof x === "string")),
        conns: new Map(),
      };
      line.room = room;
      rooms.set(pc, room);
      log.write("register", { result: "ok" });
      ws.send(JSON.stringify({ t: "registered" }));
      // 線が無い間に本人の部屋で積んだ分を、PC が名乗った番号より新しいものだけ順に渡す（中継の側の一覧にも当てはめる）
      const seen = seqOf(m.owner_seq);
      obsOf(pc).seen = seen;
      owner.ack(pc, seen);
      for (const p of owner.pending(pc, seen)) {
        applyOwner(room, p);
        toPc(room, p);
      }
      return;
    }
    // PC の札の期限が過ぎた線は閉じる（PC は同じ線のまま {t:"ticket"} で取り替える。過ぎたら名乗り直す）
    if (room.exp <= clock.now()) {
      log.write("reject", { result: "expired" });
      return ws.close(4001, "expired");
    }
    if (m?.t === "ticket") {
      const v = checkTicket(m.ticket, { now: clock.now(), relay: relayId, gen: 0 });
      const ok = v.ok && v.claims.role === "pc" && v.claims.pc === room.id;
      log.write("ticket", { result: ok ? "ok" : v.ok ? "bad_ticket" : v.why });
      if (ok) room.exp = v.claims.exp;
      if (ws.readyState === 1) ws.send(JSON.stringify({ t: "ticket", ok, ...(ok ? {} : { why: v.ok ? "bad_ticket" : v.why }) }));
      return;
    }
    if (m?.t === "data" && typeof m.conn === "string") {
      const conn = room.conns.get(m.conn);
      if (!conn) return;
      // 札の期限が過ぎた端末へは渡さずに閉じる（端末が何も送らずに見ているだけでも、期限で止まる）
      if (conn.claims.exp <= clock.now()) return closeConn(room, conn, "expired");
      // 端末→PC と同じ順に見る：速さ → 枠そのものの大きさ → 中身の大きさ。断ったものは PC に知らせる
      const refuse = (why, size) => {
        counts.refused += 1;
        log.write("rate", size === undefined ? { result: why } : { result: why, size });
        toPc(room, { t: "refused", conn: conn.id, why });
      };
      const r = rate(conn.down);
      if (r === "too_fast") {
        // 切る前に、送り元（PC）へ断った理由を返す
        refuse(r);
        return closeConn(room, conn, "too_fast");
      }
      if (r) return refuse(r);
      if (rawSize > MAX_RAW) return refuse("too_big", rawSize);
      const size = sealedSize(m.d);
      if (size < 0) return;
      if (size > MAX_SEALED) return refuse("too_big", size);
      counts.forwarded += 1;
      if (conn.ws.readyState === 1) conn.ws.send(JSON.stringify({ t: "data", d: m.d }));
      return;
    }
    if (m?.t === "close" && typeof m.conn === "string") {
      const conn = room.conns.get(m.conn);
      if (conn) closeConn(room, conn, typeof m.why === "string" ? m.why : "failed", false);
      return;
    }
    if (m?.t === "devices" && Number.isInteger(m.gen) && Array.isArray(m.devices)) {
      // 取り消し：世代を上げ、許した端末だけにする。捨てた端末の接続・古い世代の札の接続を閉じる
      if (m.gen < room.gen) return;
      const raised = m.gen > room.gen;
      room.gen = m.gen;
      const listed = seqOf(m.owner_seq);
      obsOf(room.id).listed = listed;
      owner.ack(room.id, listed);
      room.devices = withOwnerRevokes(room.id, m.devices.filter((x) => typeof x === "string"), listed);
      log.write("revoke", { count: room.devices.size });
      for (const c of [...room.conns.values()]) {
        if (!room.devices.has(c.claims.device)) closeConn(room, c, "revoked");
        // 許可が残っている端末は、新しい札でつなぎ直せる。取り消しと同じ理由で閉じると、端末がそこで終わってしまう
        else if (raised && c.claims.gen < room.gen) closeConn(room, c, "old_gen");
      }
    }
  }

  /** PC の線が切れた：その PC の端末は全部切る（PC が戻れば、端末がつなぎ直す） */
  function pcClosed(line) {
    const room = line.room;
    if (!room || rooms.get(room.id) !== room) return;
    for (const c of [...room.conns.values()]) closeConn(room, c, "failed", false);
    rooms.delete(room.id);
  }

  /**
   * 端末の線の1通。最初の1通で名乗る（端末の札）。`line`＝その線の状態（{ at: null, path?: 道の名前の PC の番号 }）。
   * @param {{ at: any, path?: string }} line
   */
  function deviceMessage(line, ws, raw, isBinary) {
    if (isBinary) return ws.close(4002, "bad_message");
    if (!line.at) {
      let hello;
      try {
        hello = JSON.parse(raw);
      } catch {
        return ws.close(4001, "bad_ticket");
      }
      if (hello?.t !== "hello" || typeof hello.connId !== "string" || !ID_RE.test(hello.connId)) {
        return ws.close(4001, "bad_ticket");
      }
      const r = admit(ws, hello, line.path);
      if (r.why) {
        ws.send(JSON.stringify({ t: "hello", ok: false, why: r.why }));
        return ws.close(4001, r.why);
      }
      line.at = r;
      ws.send(JSON.stringify({ t: "hello", ok: true }));
      return;
    }
    if (!line.at.conn.open) return;
    const refused = fromDevice(line.at.room, line.at.conn, raw);
    if (refused) {
      counts.refused += 1;
      if (ws.readyState === 1) ws.send(JSON.stringify({ t: "refused", n: refused.n, why: refused.why }));
    }
  }

  function deviceClosed(line, why = "ok") {
    if (line.at?.conn.open) closeConn(line.at.room, line.at.conn, why);
  }

  return {
    rooms,
    counts,
    obsOf,
    pcMessage,
    pcClosed,
    deviceMessage,
    deviceClosed,
    /** 本人の部屋の1件を、その PC の部屋へ：中継の側にも当てはめ、PC へ渡す。返り値＝PC の線へ渡せたか */
    ownerEvent(pc, m) {
      const room = rooms.get(pc);
      if (!room) return false;
      applyOwner(room, m);
      toPc(room, m);
      return room.pc?.readyState === 1;
    },
    /** 形をそのまま PC へ渡す（試験だけ） */
    rawToPc(pc, m) {
      const room = rooms.get(pc);
      if (!room) return false;
      toPc(room, m);
      return true;
    },
  };
}
