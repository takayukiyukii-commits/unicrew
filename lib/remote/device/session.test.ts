// @vitest-environment node
import { describe, expect, it } from "vitest";
import { decodeBase64Url, encodeBase64Url, encodeFrame, ourHello, parseFrame, CAP_EVENTS, CAP_RESUME, CAP_SNAPSHOT, type Frame } from "../protocol";
import { deviceIdFor, prologue, ticketExp, type NoiseSession } from "./noise";
import { notApplied } from "./notice";
import {
  backoffMs,
  DeviceSession,
  TicketStopped,
  ticketError,
  MAX_TICKET_FAILS,
  OPEN_TIMEOUT_MS,
  KNOWN_MS,
  QUERY_AFTER_MS,
  RESUME_GAP_MS,
  SHARE_RETRY_MS,
  SWAP_BEFORE_MS,
  SWAP_RETRY_MS,
  type CommandOutcome,
  type DeviceHost,
} from "./session";

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (b: number[] | Uint8Array) => encodeBase64Url(Uint8Array.from(b));
const ticketFor = (exp: number) => `h.${encodeBase64Url(enc.encode(JSON.stringify({ exp, pc: "pc-1" })))}.s`;
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const MARK = (c: string) => c.repeat(32);
const full = (mark: string, text: string) => ({ ok: true, stamp: "stamp-1", mark: MARK(mark), lines: [{ name: "AI", text }] });

/** 偽の暗号：先頭に 0xAA を付けるだけ（握手は 1 通目＝[1]、返事＝[2]）。順番と失敗の扱いだけを確かめる */
function fakeNoise(log: string[]): NoiseSession {
  let ready = false;
  return {
    first: () => Uint8Array.from([1]),
    finish: (r) => { if (r.length !== 1 || r[0] !== 2) throw new Error("handshake"); ready = true; },
    seal: (p) => { if (!ready) throw new Error("state"); return Uint8Array.from([0xaa, ...p]); },
    open: (c) => { if (!ready || c[0] !== 0xaa) { log.push("open-failed"); throw new Error("open"); } return c.slice(1); },
  };
}

function rig(o: { ttl?: number; ticket?: () => Promise<string> } = {}) {
  const sent: { t: string; n?: number; d?: string; ticket?: string; connId?: string }[] = [];
  const log: string[] = [];
  const noiseArgs: Uint8Array[][] = [];
  const t = { now: 1_000_000, opens: 0, closes: 0, changed: 0, uuid: 0, tickets: 0, random: 0 };
  const host: DeviceHost = {
    noise: (...a) => { noiseArgs.push(a); return fakeNoise(log); },
    open: () => { t.opens += 1; },
    send: (text) => { sent.push(JSON.parse(text)); },
    close: () => { t.closes += 1; },
    ticket: o.ticket ?? (async () => { t.tickets += 1; return ticketFor(t.now + (o.ttl ?? 600_000)); }),
    now: () => t.now,
    random: () => t.random,
    uuid: () => `00000000-0000-4000-8000-${String(++t.uuid).padStart(12, "0")}`,
    changed: () => { t.changed += 1; },
  };
  const s = new DeviceSession({ pc: "pc-1", pcPublic: new Uint8Array(32).fill(7), device: "dev-1", privateKey: new Uint8Array(32).fill(9), conv: "share-1" }, host);
  /** 端末が PC へ送った枠（暗号の中） */
  const frames = (): Frame[] => sent.filter((m) => m.t === "data" && m.d && decodeBase64Url(m.d)?.[0] === 0xaa).map((m) => {
    const p = parseFrame(dec.decode(decodeBase64Url(m.d as string)!.slice(1)));
    if (!p.ok) throw new Error("端末が形の違う枠を送った");
    return p.frame;
  });
  const pc = (f: Frame) => {
    const e = encodeFrame(f);
    if (!e.ok) throw new Error("試験の枠");
    s.message(JSON.stringify({ t: "data", d: b64([0xaa, ...enc.encode(e.text)]) }));
  };
  const relay = (m: object) => s.message(JSON.stringify(m));
  /** つながるまで（PC は操作できる端末として答える） */
  const up = async (o2: { caps?: string[]; control?: boolean } = {}) => {
    await flush();
    s.opened();
    relay({ t: "hello", ok: true });
    relay({ t: "data", d: b64([2]) });
    pc({ t: "hello", ...ourHello(), ...(o2.caps ? { caps: o2.caps } : {}) });
    // 確かめの問い合わせは、続きを頼んだすぐあとの 1 通（切れる前に送った命令の問い合わせは、そのあとに並ぶ）
    const all = frames();
    const probe = all.slice(all.map((f) => f.t).lastIndexOf("resume") + 1).find((f) => f.t === "query");
    if (probe?.t === "query" && o2.caps === undefined) {
      if (o2.control === false) pc({ t: "error", code: "read_only", commandId: probe.commandId });
      else pc({ t: "result", commandId: probe.commandId, state: "none" });
    }
  };
  const after = (ms: number) => { t.now += ms; s.tick(); };
  return { s, t, sent, log, noiseArgs, frames, pc, relay, up, after, host };
}

describe("端末の側の接続の進め方", () => {
  it("送信済みの返答待ちで切断された場合、未送信とは判定しない",async()=>{
    const r=rig();
    r.host.desk=()=>{};
    r.s.start();await r.up({caps:[...ourHello().caps,"desk.v1"]});
    const probe=r.frames().find(f=>f.t==="query");
    if(probe?.t!=="query")throw Error();
    r.pc({t:"result",commandId:probe.commandId,state:"none"});
    const id="00000000-0000-4000-8000-100000000000";
    const pending=r.s.deskDo(id,{op:"chat.start",args:{text:"新しい指示"}});
    expect(r.frames().at(-1)).toMatchObject({t:"command",commandId:id});
    r.s.stop();
    expect(await pending).toMatchObject({ok:true,state:"unknown"});
    expect(await r.s.deskDo(id,{})).toMatchObject({ok:false,why:"not_connected"});
  });
  it("両端でRUNnerに対応するときだけ、確かめた端末の番号で命令と照会を分けて送る",async()=>{
    const r=rig(),events:unknown[]=[];
    r.host.desk=m=>events.push(m);
    r.s.start();await r.up({caps:[...ourHello().caps,"desk.v1"]});
    const probe=r.frames().find(f=>f.t==="query");
    if(probe?.t!=="query")throw Error();
    r.pc({t:"result",commandId:probe.commandId,state:"none"});
    expect(events).toEqual([{t:"ready"}]);
    const id="00000000-0000-4000-8000-100000000000";
    const pending=r.s.deskDo(id,{op:"chat.start",args:{text:"新しい指示"}});
    expect(r.frames().at(-1)).toMatchObject({t:"command",job:"desk_v1",commandId:id,payload:{desk:{op:"chat.start"}}});
    r.pc({t:"result",commandId:id as typeof probe.commandId,state:"done"});
    expect(await pending).toMatchObject({ok:true,state:"done"});
    const check=r.s.deskCheck(id);
    expect(r.frames().at(-1)).toMatchObject({t:"query",commandId:id});
    r.pc({t:"result",commandId:id as typeof probe.commandId,state:"done"});
    expect(await check).toMatchObject({state:"done"});
    expect(r.s.deskWatch({t:"watch",on:[]})).toBe(true);
    r.relay({t:"data",d:b64([0xaa,...enc.encode(JSON.stringify({t:"desk",conv:"share-1",msg:{t:"beat"}}))])});
    expect(events.at(-1)).toEqual({t:"beat"});
    const old=rig();old.host.desk=m=>events.push(m);old.s.start();await old.up();
    expect(events.at(-1)).toEqual({t:"old"});
    expect(old.s.deskWatch({t:"watch",on:[]})).toBe(false);
  });
  it("PC 不在は自動復帰を待ち、PC の未許可と本人確認は案内して止める", async () => {
    for (const reason of ["offline", "pending", "mfa_required", "mfa_setup_required", "access_blocked"]) {
      const r = rig({ ticket: async () => { throw ticketError({ reason }); } });
      r.s.start();
      await flush();
      expect([r.s.phase, r.s.notice]).toEqual(reason === "offline" ? ["waiting", "pc_asleep"] :
        ["ended", reason === "pending" ? "ticket" : "account_check"]);
    }
  });
  it("受付停止は、共有の終わりと分けて伝えて止める", async () => {
    for (const [reason, notice] of [["disabled", "paused"], ["not_sharing", "share_changed"], ["unavailable", "share_changed"]]) {
      const r = rig({ ticket: async () => { throw ticketError({ reason }); } });
      r.s.start();
      await flush();
      expect([r.s.phase, r.s.notice]).toEqual(["ended", notice]);
    }
  });
  for (const reason of ["revoked", "choose_devices", "share_changed", "paused"] as const) {
    it(`札の確認が ${reason} の場合、接続中でも再接続時でも再試行しない`, async () => {
      for (const connected of [true, false]) {
        const r = rig({ ttl: 60_000 });
        if (connected) { r.s.start(); await r.up(); }
        r.host.ticket = async () => { throw new TicketStopped(reason); };
        if (connected) r.after(30_001);
        else r.s.start();
        await flush();
        r.after(120_000);
        expect([r.s.phase, r.s.notice]).toEqual(["ended", reason]);
        expect(r.t.opens).toBe(connected ? 1 : 0);
      }
    });
  }
  it("札を取得中の一時障害は再試行できる", async () => {
    const r = rig({ ticket: async () => { throw new Error("retry"); } });
    r.s.start();
    await flush();
    expect(r.s.phase).toBe("waiting");
    r.host.ticket = async () => ticketFor(r.t.now + 60_000);
    r.s.wake();
    r.after(1);
    await flush();
    expect(r.t.opens).toBe(1);
  });
  it("名乗り → 握手 → 能力の取り決め → 続きから、の順に進む", async () => {
    const r = rig();
    r.s.start();
    expect(r.s.phase).toBe("opening");
    expect(r.s.notice).toBe("connecting");
    await flush();
    expect(r.t.opens).toBe(1);
    expect(r.sent).toEqual([]);
    r.s.opened();
    expect(r.sent[0]).toEqual({ t: "hello", ticket: ticketFor(1_600_000), connId: "00000000-0000-4000-8000-000000000001" });
    r.relay({ t: "hello", ok: true });
    // 握手：端末の秘密鍵・PC の公開鍵・接続と端末と PC の番号を結んだ前置き
    expect(r.noiseArgs[0][0]).toEqual(new Uint8Array(32).fill(9));
    expect(r.noiseArgs[0][1]).toEqual(new Uint8Array(32).fill(7));
    expect(r.noiseArgs[0][2]).toEqual(prologue("00000000-0000-4000-8000-000000000001", "dev-1", "pc-1"));
    expect(r.sent[1]).toEqual({ t: "data", n: 1, d: b64([1]) });
    expect(r.s.phase).toBe("noise");
    r.relay({ t: "data", d: b64([2]) });
    expect(r.s.phase).toBe("hello");
    expect(r.frames()).toEqual([{ t: "hello", ...ourHello() }]);
    expect(r.sent[2].n).toBe(2);
    r.pc({ t: "hello", ...ourHello() });
    expect(r.s.phase).toBe("live");
    expect(r.s.notice).toBeNull();
    const [, resume, probe] = r.frames();
    expect(resume).toEqual({ t: "resume", conv: "share-1", lastSeq: null });
    expect(probe.t).toBe("query");
    // 操作を受けるかが分かるまでは、操作させない
    expect(r.s.canControl).toBe(false);
    if (probe.t === "query") r.pc({ t: "result", commandId: probe.commandId, state: "none" });
    expect(r.s.canControl).toBe(true);
  });

  it("出来事を当てはめ、間が欠けたら続きを、食い違ったら最初からを頼む", async () => {
    const r = rig();
    r.s.start();
    await r.up();
    r.pc({ t: "event", conv: "share-1" as never, seq: 1, data: full("a", "1 行目") });
    expect(r.s.conv.head).toBe(1);
    expect(r.s.conv.view?.lines).toEqual([{ name: "AI", text: "1 行目" }]);
    // ほかの会話の出来事は当てはめない
    r.pc({ t: "event", conv: "share-2" as never, seq: 2, data: full("b", "別の会話") });
    expect(r.s.conv.head).toBe(1);
    // 間が欠けた（3 が先に来た）：続きを頼む。続けて欠けても、頼み直しは間をあける
    const before = r.frames().length;
    r.t.now += RESUME_GAP_MS;
    r.pc({ t: "event", conv: "share-1" as never, seq: 3, data: full("c", "3") });
    r.pc({ t: "event", conv: "share-1" as never, seq: 4, data: full("d", "4") });
    expect(r.frames().slice(before)).toEqual([{ t: "resume", conv: "share-1", lastSeq: 1 }]);
    expect(r.s.conv.head).toBe(1);
    // PC が続きを送り直す
    r.pc({ t: "event", conv: "share-1" as never, seq: 2, data: full("b", "2") });
    r.pc({ t: "event", conv: "share-1" as never, seq: 3, data: full("c", "3") });
    expect(r.s.conv.head).toBe(3);
    // 食い違い（前の印と合わない差分）：表示を消して、最初から
    r.t.now += RESUME_GAP_MS;
    const n = r.frames().length;
    r.pc({ t: "event", conv: "share-1" as never, seq: 4, data: { ok: true, stamp: "stamp-1", mark: MARK("e"), since: MARK("0"), skip: 0, keep: 0, same: [], lines: [] } });
    expect(r.s.conv).toEqual({ head: 0, view: null });
    expect(r.frames().slice(n)).toEqual([{ t: "resume", conv: "share-1", lastSeq: null }]);
    r.pc({ t: "snapshot", conv: "share-1" as never, seq: 4, snapshot: full("e", "まとめ") });
    expect(r.s.conv.head).toBe(4);
  });

  it("切れたら、間をあけてつなぎ直し、最後に受けた番号から続きを頼む", async () => {
    const r = rig();
    r.s.start();
    await r.up();
    r.pc({ t: "event", conv: "share-1" as never, seq: 1, data: full("a", "1") });
    r.s.closed(4000, "failed");
    expect(r.s.phase).toBe("waiting");
    expect(r.s.notice).toBe("reconnecting");
    expect(r.s.canControl).toBe(false);
    // 表示は消さない（つなぎ直すあいだも、前の表示を出しておける）
    expect(r.s.conv.head).toBe(1);
    r.after(499);
    expect(r.t.opens).toBe(1);
    r.after(1);
    await r.up();
    expect(r.t.opens).toBe(2);
    expect(r.s.phase).toBe("live");
    expect(r.sent.filter((m) => m.t === "hello").map((m) => m.connId)).toHaveLength(2);
    expect(new Set(r.sent.filter((m) => m.t === "hello").map((m) => m.connId)).size).toBe(2);
    expect(r.frames().filter((f) => f.t === "resume").at(-1)).toEqual({ t: "resume", conv: "share-1", lastSeq: 1 });
  });

  it("つなぎ直しの間は 1・2・4…秒で上限 10 秒、半分から全部までに揺らす", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map((a) => backoffMs(a, 1))).toEqual([1000, 2000, 4000, 8000, 10000, 10000, 10000, 10000]);
    expect([0, 1, 5].map((a) => backoffMs(a, 0))).toEqual([500, 1000, 5000]);
    expect(backoffMs(2, 0.5)).toBe(3000);
    expect(backoffMs(-1, 2)).toBe(1000);
  });

  it("続けて切れると間が延び、長くつながったあとは最初の間に戻る", async () => {
    const r = rig();
    r.s.start();
    await flush();
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      r.s.opened();
      r.s.closed(1006, "");
      let w = 0;
      while (r.t.opens === i + 1) { r.after(100); w += 100; await flush(); }
      waits.push(w);
    }
    expect(waits).toEqual([500, 1000, 2000, 4000]);
    await r.up();
    r.t.now += 10_000;
    r.s.closed(4000, "failed");
    const opens = r.t.opens;
    r.after(500);
    await flush();
    expect(r.t.opens).toBe(opens + 1);
  });

  it("PC が不在なら接続を待ち、取り消しは自動ではつなぎ直さない", async () => {
    const r = rig();
    r.s.start();
    await flush();
    r.s.opened();
    r.relay({ t: "hello", ok: false, why: "unknown_pc" });
    r.s.closed(4001, "unknown_pc");
    expect(r.s.phase).toBe("waiting");
    expect(r.s.notice).toBe("pc_asleep");
    r.after(500);
    await flush();
    expect(r.s.notice).toBe("pc_asleep");
    r.s.opened();
    r.relay({ t: "hello", ok: false, why: "too_many" });
    r.s.closed(4001, "too_many");
    expect(r.s.notice).toBe("busy");
    r.after(1000);
    await r.up();
    expect(r.s.notice).toBeNull();
    r.pc({ t: "snapshot", conv: "share-1" as never, seq: 3, snapshot: full("a", "見えていた行") });
    expect(r.s.conv.view?.lines.length).toBe(1);
    // 取り消し：つながっている線を中継が閉じる。それまでに受けた会話も消す
    r.s.closed(4000, "revoked");
    expect(r.s.phase).toBe("ended");
    expect(r.s.notice).toBe("revoked");
    expect(r.s.conv).toEqual({ head: 0, view: null });
    const opens = r.t.opens;
    r.after(60_000);
    await flush();
    expect(r.t.opens).toBe(opens);
  });

  it("札が続けて断られたら、やめて知らせる。そのあとは利用者がもう一度試せる", async () => {
    const r = rig();
    r.s.start();
    for (let i = 0; i < MAX_TICKET_FAILS; i++) {
      await flush();
      expect(r.s.phase).toBe("opening");
      r.s.opened();
      r.relay({ t: "hello", ok: false, why: i % 2 ? "expired" : "bad_ticket" });
      r.s.closed(4001, "x");
      r.after(30_000);
    }
    expect(r.s.phase).toBe("ended");
    expect(r.s.notice).toBe("ticket");
    expect(r.t.tickets).toBe(MAX_TICKET_FAILS);
    r.s.retry();
    await r.up();
    expect(r.s.phase).toBe("live");
  });

  it("60 秒の札は 30 秒後に初めて更新し、次も 30 秒待つ", async () => {
    const r = rig({ ttl: 60_000 });
    r.s.start();
    await r.up();
    for (const n of [0, 1]) {
      r.after(29_999);
      await flush();
      expect(r.sent.filter((m) => m.t === "ticket")).toHaveLength(n);
      r.after(1);
      await flush();
      expect(r.sent.filter((m) => m.t === "ticket")).toHaveLength(n + 1);
      r.relay({ t: "ticket", ok: true });
    }
  });

  it("札は、同じ接続のまま、期限の 60 秒前に取り替える。断られたら間をあけてやり直す", async () => {
    const r = rig({ ttl: 300_000 });
    r.s.start();
    await r.up();
    r.after(300_000 - SWAP_BEFORE_MS - 1000);
    await flush();
    expect(r.sent.filter((m) => m.t === "ticket")).toEqual([]);
    r.after(1000);
    await flush();
    const first = r.sent.filter((m) => m.t === "ticket");
    expect(first).toEqual([{ t: "ticket", ticket: ticketFor(r.t.now + 300_000) }]);
    // 返事が来るまで、もう 1 枚は取りに行かない
    r.after(1000);
    await flush();
    expect(r.sent.filter((m) => m.t === "ticket")).toHaveLength(1);
    r.relay({ t: "ticket", ok: false, why: "bad_ticket" });
    r.after(SWAP_RETRY_MS - 1);
    await flush();
    expect(r.sent.filter((m) => m.t === "ticket")).toHaveLength(1);
    r.after(1);
    await flush();
    expect(r.sent.filter((m) => m.t === "ticket")).toHaveLength(2);
    r.relay({ t: "ticket", ok: true });
    // 新しい札の期限になった：次の取り替えは、その 60 秒前
    r.after(300_000 - SWAP_BEFORE_MS - 1000);
    await flush();
    expect(r.sent.filter((m) => m.t === "ticket")).toHaveLength(2);
    r.after(1000);
    await flush();
    expect(r.sent.filter((m) => m.t === "ticket")).toHaveLength(3);
    expect(r.s.phase).toBe("live");
    expect(r.t.opens).toBe(1);
  });

  it("命令：つながっているときだけ送り、返事で結果が分かる", async () => {
    const r = rig();
    const idle = await r.s.command("stop", "stamp-1");
    expect(idle).toEqual({ ok: false, why: "not_connected" });
    r.s.start();
    await r.up();
    const send = r.s.command("send", "stamp-1", "続きを");
    const f = r.frames().at(-1) as Extract<Frame, { t: "command" }>;
    expect(f).toEqual({ t: "command", commandId: f.commandId, conv: "share-1", job: "stamp-1", kind: "send", payload: { text: "続きを" } });
    r.pc({ t: "result", commandId: f.commandId, state: "done" });
    expect(await send).toEqual({ ok: true, state: "done", duplicate: false });
    const stop = r.s.command("stop", "stamp-1");
    const g = r.frames().at(-1) as Extract<Frame, { t: "command" }>;
    expect(g.payload).toBeUndefined();
    r.pc({ t: "error", code: "not_bound", commandId: g.commandId });
    expect(await stop).toEqual({ ok: false, why: "not_bound" });
    // 形の違う頼み方は送らない
    const n = r.frames().length;
    expect(await r.s.command("send", "stamp-1")).toEqual({ ok: false, why: "bad_request" });
    expect(await r.s.command("stop", "stamp-1", "文")).toEqual({ ok: false, why: "bad_request" });
    expect(await r.s.command("approve", "だめな番号")).toEqual({ ok: false, why: "bad_request" });
    expect(await r.s.command("send", "stamp-1", "あ".repeat(6000))).toEqual({ ok: false, why: "too_big" });
    expect(r.frames()).toHaveLength(n);
  });

  it("命令を送ったあとに切れたら、つなぎ直して結果だけを問い合わせる（もう一度は実行させない）", async () => {
    const r = rig();
    r.s.start();
    await r.up();
    let outcome: CommandOutcome | undefined;
    void r.s.command("send", "stamp-1", "続きを").then((o) => { outcome = o; });
    const sentId = (r.frames().at(-1) as Extract<Frame, { t: "command" }>).commandId;
    r.s.closed(4000, "failed");
    // 切れているあいだの命令は、ためない
    expect(await r.s.command("stop", "stamp-1")).toEqual({ ok: false, why: "not_connected" });
    r.after(500);
    const before = r.frames().length;
    await r.up();
    const again = r.frames().slice(before);
    expect(again.filter((f) => f.t === "command")).toEqual([]);
    expect(again.filter((f) => f.t === "query").map((f) => (f.t === "query" ? f.commandId : ""))).toContain(sentId);
    await flush();
    expect(outcome).toBeUndefined();
    r.pc({ t: "result", commandId: sentId, state: "none" });
    await flush();
    expect(outcome).toEqual({ ok: true, state: "none", duplicate: false });
  });

  it("PC が番号を忘れる 24 時間の手前からは、「無い」を「届いていない」と言わない（二重に頼ませない）", async () => {
    // PC の控えは 24 時間（src-tauri の dedupe_ttl_ms）。それより手前で切り替わること
    expect(KNOWN_MS).toBeLessThan(24 * 60 * 60 * 1000);
    for (const [asleep, state] of [[KNOWN_MS - 60_000, "none"], [KNOWN_MS, "unknown"], [25 * 60 * 60 * 1000, "unknown"]] as const) {
      const r = rig();
      r.s.start();
      await r.up();
      let outcome: CommandOutcome | undefined;
      void r.s.command("send", "stamp-1", "続きを").then((o) => { outcome = o; });
      const commandId = (r.frames().at(-1) as Extract<Frame, { t: "command" }>).commandId;
      r.s.closed(4000, "failed");
      r.after(asleep);
      await r.up();
      r.pc({ t: "result", commandId, state: "none" });
      await flush();
      expect(outcome).toEqual({ ok: true, state, duplicate: false });
    }
  });

  it("返事の来ない命令は、しばらくして結果を 1 回だけ問い合わせる", async () => {
    const r = rig();
    r.s.start();
    await r.up();
    void r.s.command("stop", "stamp-1");
    const id = (r.frames().at(-1) as Extract<Frame, { t: "command" }>).commandId;
    const asks = () => r.frames().filter((f) => f.t === "query" && f.commandId === id).length;
    r.after(QUERY_AFTER_MS - 1);
    expect(asks()).toBe(0);
    r.after(1);
    expect(asks()).toBe(1);
    r.after(QUERY_AFTER_MS);
    expect(asks()).toBe(1);
  });

  it("見るだけの端末は、命令を送らない", async () => {
    // PC が read_only と答えた（見るだけで登録した端末）
    const r = rig();
    r.s.start();
    await r.up({ control: false });
    expect(r.s.phase).toBe("live");
    expect(r.s.canControl).toBe(false);
    const n = r.frames().length;
    expect(await r.s.command("stop", "stamp-1")).toEqual({ ok: false, why: "view_only" });
    expect(r.frames()).toHaveLength(n);
    // 能力の取り決めが「見るだけ」（相手が命令の能力を持たない）：確かめの問い合わせも送らない
    const v = rig();
    v.s.start();
    await v.up({ caps: [CAP_EVENTS, CAP_RESUME, CAP_SNAPSHOT] });
    expect(v.s.phase).toBe("live");
    expect(v.frames().filter((f) => f.t === "query")).toEqual([]);
    expect(await v.s.command("stop", "stamp-1")).toEqual({ ok: false, why: "view_only" });
  });

  it("PC が見るだけと断った命令は、断られたと分かる（送ったまま切れた命令と混ぜない）", async () => {
    const r = rig();
    r.s.start();
    await r.up();
    const sent = r.s.command("stop", "stamp-1");
    const id = (r.frames().at(-1) as Extract<Frame, { t: "command" }>).commandId;
    r.pc({ t: "error", code: "read_only", commandId: id });
    const outcome = await sent;
    expect(outcome).toEqual({ ok: false, why: "read_only" });
    expect(notApplied(outcome)).toBe(true);
    expect(r.s.canControl).toBe(false);
  });

  it("版が合わない・使う PC の選び直しは、やめて知らせる", async () => {
    const r = rig();
    r.s.start();
    await r.up({ caps: [] });
    expect(r.s.phase).toBe("ended");
    expect(r.s.notice).toBe("version");
    const c = rig();
    c.s.start();
    await flush();
    c.s.opened();
    c.relay({ t: "hello", ok: true });
    c.relay({ t: "data", d: b64([2]) });
    c.pc({ t: "error", code: "choose_devices" });
    expect(c.s.phase).toBe("ended");
    expect(c.s.notice).toBe("choose_devices");
    c.s.closed(4000, "failed");
    c.after(60_000);
    await flush();
    expect(c.t.opens).toBe(1);
  });

  it("中継に「使う PC に入っていない」と断られたら、選び直しを知らせてやめる（自動ではつなぎ直さない）。利用者はもう一度試せる", async () => {
    const r = rig();
    r.s.start();
    await flush();
    r.s.opened();
    r.relay({ t: "hello", ok: false, why: "choose_pcs" });
    r.s.closed(4001, "choose_pcs");
    expect(r.s.phase).toBe("ended");
    expect(r.s.notice).toBe("choose_devices");
    const opens = r.t.opens;
    r.after(60_000);
    await flush();
    expect(r.t.opens).toBe(opens);
    // 選び直したあと：「もう一度試す」でつなぎ直せる
    r.s.retry();
    await flush();
    expect(r.t.opens).toBe(opens + 1);
  });

  it("共有されていない会話は、表示を消して知らせ、間をあけて確かめ直す", async () => {
    const r = rig();
    r.s.start();
    await r.up();
    r.pc({ t: "event", conv: "share-1" as never, seq: 1, data: full("a", "1") });
    r.pc({ t: "error", code: "not_bound" });
    expect(r.s.notice).toBe("share_off");
    expect(r.s.conv).toEqual({ head: 0, view: null });
    const n = r.frames().filter((f) => f.t === "resume").length;
    r.after(SHARE_RETRY_MS - 1);
    expect(r.frames().filter((f) => f.t === "resume")).toHaveLength(n);
    r.after(1);
    expect(r.frames().filter((f) => f.t === "resume").at(-1)).toEqual({ t: "resume", conv: "share-1", lastSeq: null });
    r.pc({ t: "snapshot", conv: "share-1" as never, seq: 5, snapshot: full("b", "戻った") });
    expect(r.s.notice).toBeNull();
    // 途中が欠けて戻れない：知らせて、最初から
    r.pc({ t: "error", code: "history_lost", conv: "share-1" as never });
    expect(r.s.notice).toBe("history_lost");
    expect(r.s.conv.view).toBeNull();
  });

  it("開けない 1 通・形の違う 1 通・中継が運ばなかった知らせは、その線をやめてつなぎ直す", async () => {
    for (const bad of [
      JSON.stringify({ t: "data", d: b64([0xbb, 1, 2]) }),
      JSON.stringify({ t: "data", d: "だめ" }),
      JSON.stringify({ t: "data", d: b64([0xaa, ...enc.encode("{")]) }),
      JSON.stringify({ t: "data" }),
      JSON.stringify({ t: "refused", n: 3, why: "rate_limited" }),
      JSON.stringify({ t: "data", d: "A".repeat(30_000) }),
      "{",
      "null",
    ]) {
      const r = rig();
      r.s.start();
      await r.up();
      r.s.message(bad);
      expect(r.s.phase, bad.slice(0, 30)).toBe("waiting");
      expect(r.t.closes).toBe(1);
      expect(r.s.notice).toBe("reconnecting");
    }
    // 握手の返事が違う
    const h = rig();
    h.s.start();
    await flush();
    h.s.opened();
    h.relay({ t: "hello", ok: true });
    h.relay({ t: "data", d: b64([3]) });
    expect(h.s.phase).toBe("waiting");
  });

  it("握手が終わらないまま時間が過ぎたら、やめてつなぎ直す。止めたあとは何もしない", async () => {
    const r = rig();
    r.s.start();
    await flush();
    r.s.opened();
    r.after(OPEN_TIMEOUT_MS - 1);
    expect(r.s.phase).toBe("relay");
    r.after(1);
    expect(r.s.phase).toBe("waiting");
    expect(r.t.closes).toBe(1);
    r.s.stop();
    expect(r.s.phase).toBe("ended");
    expect(r.s.notice).toBeNull();
    r.after(60_000);
    await flush();
    expect(r.t.opens).toBe(1);
    r.s.retry();
    expect(r.s.phase).toBe("ended");
  });

  it("札が取れないときは、間をあけてやり直す", async () => {
    let fail = true;
    const r = rig({ ticket: async () => { if (fail) throw new Error("offline"); return ticketFor(9_999_999); } });
    r.s.start();
    await flush();
    expect(r.s.phase).toBe("waiting");
    expect(r.t.opens).toBe(0);
    fail = false;
    r.after(500);
    await r.up();
    expect(r.s.phase).toBe("live");
  });

  it("画面が表に戻ったら、待たずにつなぎ直す", async () => {
    const r = rig();
    r.s.start();
    await r.up();
    r.s.closed(1006, "");
    r.s.closed(1006, "");
    expect(r.t.opens).toBe(1);
    r.s.wake();
    await flush();
    expect(r.t.opens).toBe(2);
  });
});

describe("端末の側の小さな部品", () => {
  it("前置きは PC 側と同じ並び（印・接続・端末・PC を 0 で区切る）", () => {
    expect(dec.decode(prologue("c", "d", "p"))).toBe("uc-remote-noise-v1\0c\0d\0p");
  });
  it("端末の番号は公開鍵の SHA-256 の base64url。長さが違う鍵には作らない", () => {
    // SHA-256(32 バイトの 0) = 66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925
    expect(deviceIdFor(new Uint8Array(32))).toBe("Zmh6rfhivXdsj8GLjp-OIAiXFIVu4jOzkCpZHQ1fKSU");
    expect(deviceIdFor(new Uint8Array(31))).toBeNull();
  });
  it("札の期限を読む（読めない札は null）", () => {
    expect(ticketExp(ticketFor(123456))).toBe(123456);
    for (const bad of ["", "a.b", "a.b.c.d", "a.!!.c", `a.${encodeBase64Url(enc.encode("[]"))}.c`, `a.${encodeBase64Url(enc.encode('{"exp":"1"}'))}.c`, `a.${encodeBase64Url(enc.encode('{"exp":-1}'))}.c`])
      expect(ticketExp(bad), bad).toBeNull();
  });
});

it("共有の終了は再試行しない。圏外なら読み直さずに同じ会話へ戻る",async()=>{
  const closed=rig({ticket:async()=>{throw ticketError({reason:"not_sharing"})}});
  closed.s.start();
  await flush();
  expect([closed.s.phase,closed.s.notice]).toEqual(["ended","share_changed"]);
  const back=rig();
  const ticket=back.host.ticket;
  back.host.ticket=async()=>{throw ticketError({reason:"offline"})};
  back.s.start();
  await flush();
  expect([back.s.phase,back.s.notice]).toEqual(["waiting","pc_asleep"]);
  back.host.ticket=ticket;
  back.after(60000);
  await back.up();
  expect(back.s.phase).toBe("live");
});
