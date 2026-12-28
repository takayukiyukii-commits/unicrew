// 中継の試験。同じ試験を、2つの中継に掛ける（どちらも 127.0.0.1 だけ・費用 0・値はすべて合成）。
//   node --test scripts/remote-relay/relay.test.mjs
//     … 手元の中継（relay.mjs）と偽の UNIHUB（hub.mjs）
//   UC_RELAY_BACKEND=workers UC_WRANGLER=<wrangler の bin/wrangler.js の道> node --test scripts/remote-relay/relay.test.mjs
//     … Workers＋Durable Objects の形の中継（workers/。手元の wrangler dev で起こす）
// PC 役と端末役は、中身の見えない d を運ぶだけの WebSocket の模擬（testkit.mjs）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKEND, startBackend as start } from "./backend.mjs";
import { createHub } from "./hub.mjs";
import { CLOCK_SLACK_MS, makeKit, sealed, spawnServer } from "./testkit.mjs";
import { OWNER_TYP, trustFrom, verifyJws, verifyTicket } from "./ticket.mjs";
import { vectors } from "./ticket-vectors.mjs";
import { startRelay } from "./relay.mjs";
import { MAX_RAW, MAX_SEALED } from "./room-core.mjs";

const NODE = BACKEND === "node";
/** 手元の中継（Node）だけにある物の試験（台帳のファイル）と、中継に依らない試験 */
const nodeOnly = NODE ? {} : { skip: "手元の中継（Node）の回で確かめる" };
// Workers の形は別のプロセスなので、待つ時間を長めに取る
const { open, pcOf, deviceOf, ownerMsg, settle } = makeKit({ slow: NODE ? 1 : 5 });

/**
 * この PC で待っている口（番地・番号・持ち主のプロセス）と、プロセスの親子。Windows だけ（ほかの OS では null＝判定不能）。
 * Workers の形は別のプロセス（wrangler と workerd）が待つので、OS に聞く。
 */
function listening() {
  if (process.platform !== "win32") return null;
  const script =
    "$l = @(Get-NetTCPConnection -State Listen | ForEach-Object { @{ a = [string]$_.LocalAddress; p = [int]$_.LocalPort; o = [int]$_.OwningProcess } });" +
    "$p = @(Get-CimInstance Win32_Process | ForEach-Object { @{ id = [int]$_.ProcessId; pp = [int]$_.ParentProcessId } });" +
    "@{ l = $l; p = $p } | ConvertTo-Json -Depth 4 -Compress";
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) return null;
  try {
    const v = JSON.parse(r.stdout);
    return { listeners: v.l ?? [], procs: v.p ?? [] };
  } catch {
    return null;
  }
}

/** プロセスと、その子・孫… */
function family(procs, root) {
  const out = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of procs) {
      if (out.has(p.pp) && !out.has(p.id)) {
        out.add(p.id);
        grew = true;
      }
    }
  }
  return out;
}

test("127.0.0.1 だけで待つ", async (t) => {
  const relay = await start();
  try {
    if (NODE) return assert.equal(relay.address().address, "127.0.0.1");
    // Workers の形：wrangler と、その子（workerd）が開いた口を OS に聞く。127.0.0.1（と ::1）の外で待つ口が1つも無いこと
    const os = listening();
    if (!os) return t.skip("判定不能：待っている口の番地を、この OS では聞けない");
    // 毒味：どの番地でも待つ口（OS が開いているものなど）が、この聞き方で見えること。見えなければ、この聞き方を信じない
    if (!os.listeners.some((l) => l.a === "0.0.0.0" || l.a === "::")) return t.skip("判定不能：どの番地でも待つ口が1つも見えない（聞き方を確かめられない）");
    const mine = family(os.procs, relay.pid);
    const ours = os.listeners.filter((l) => mine.has(l.o));
    assert.ok(ours.some((l) => l.p === relay.port && l.a === "127.0.0.1"), "中継の口が見つからない");
    assert.deepEqual(ours.filter((l) => l.a !== "127.0.0.1" && l.a !== "::1"), [], "127.0.0.1 の外で待つ口がある");
  } finally {
    await relay.close();
  }
});

test("道の名前に PC の番号が無い・形が違う・その先に何か付いている線は受けない", async () => {
  const relay = await start();
  try {
    for (const path of ["/ws", "/pc", "/ws/", "/pc/", "/ws/a%20b", "/pc/a.b", "/ws/pc-1/x", "/pc/pc-1/x", `/ws/${"a".repeat(65)}`, "/other/pc-1", "/"]) {
      await assert.rejects(open(relay.port, path), undefined, path);
    }
    // 形の合う道は受ける（名乗るまでは何も起きない）
    const ok = await open(relay.port, "/ws/pc-1");
    ok.ws.close();
  } finally {
    await relay.close();
  }
});

test("札：偽物・形が違う・別の中継・期限切れ・古い世代・知らない PC はつながない。取り消した端末・PC 用の札も断る", async () => {
  const relay = await start();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    // 許していない端末・PC 用の札
    const { hello: other } = await deviceOf(relay, "c-other", await relay.deviceTicket({ pc: "pc-1", device: "dev-z" }));
    assert.equal(other.why, "revoked");
    const { hello: pcT } = await deviceOf(relay, "c-pct", await relay.pcTicket({ pc: "pc-1" }));
    assert.equal(pcT.why, "bad_ticket");
    // 世代を 1 に上げる（古い世代の札を作るため）
    pc.send({ t: "devices", gen: 1, devices: ["dev-a", "dev-b"] });
    await settle();
    const cases = {
      bad_ticket: await relay.forgedTicket({ pc: "pc-1", device: "dev-a" }),
      wrong_relay: await relay.deviceTicket({ pc: "pc-1", device: "dev-a", relay: "relay-9" }),
      expired: await relay.deviceTicket({ pc: "pc-1", device: "dev-a", ttl: -1 }),
      old_gen: await relay.deviceTicket({ pc: "pc-1", device: "dev-a", gen: 0 }),
    };
    for (const [want, ticket] of Object.entries(cases)) {
      const { d, hello } = await deviceOf(relay, `c-${want}`, ticket);
      assert.deepEqual(hello, { t: "hello", ok: false, why: want }, want);
      const c = await d.whenClosed();
      assert.equal(c.why, want);
    }
    // 知らない PC（だれも名乗っていない PC の道）
    const unknown = await deviceOf(relay, "c-unknown", await relay.deviceTicket({ pc: "pc-x", device: "dev-a" }), "pc-x");
    assert.deepEqual(unknown.hello, { t: "hello", ok: false, why: "unknown_pc" });
    assert.equal((await unknown.d.whenClosed()).why, "unknown_pc");
    // 別の PC の道へ持ち込んだ札・形が違う札：道の名前の PC の札でなければ断る
    const good = await relay.deviceTicket({ pc: "pc-1", device: "dev-a" });
    assert.equal((await deviceOf(relay, "c-moved", good, "pc-x")).hello.why, "bad_ticket");
    assert.equal((await deviceOf(relay, "c-broken", "abc")).hello.why, "bad_ticket");
    // 署名の無い札・alg のすり替え（none・HS256）・知らない kid・別の型：PC は見つかっても、署名で断る
    const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    // 本物の札と中身が1文字でも違うこと（期限を本物と違う値にする）
    const body = b64({ pc: "pc-1", relay: "relay-0", device: "dev-a", gen: 1, exp: Date.now() + 59_123 });
    const kid = await relay.hub.rotate.currentKid();
    const real = good.split(".")[2];
    const forged = {
      nosig: `${b64({ alg: "EdDSA", kid, typ: "uc-ticket" })}.${body}.AAAA`,
      none: `${b64({ alg: "none", kid, typ: "uc-ticket" })}.${body}.${real}`,
      hs256: `${b64({ alg: "HS256", kid, typ: "uc-ticket" })}.${body}.${real}`,
      kid: `${b64({ alg: "EdDSA", kid: "nobody", typ: "uc-ticket" })}.${body}.${real}`,
      typ: `${b64({ alg: "EdDSA", kid, typ: "JWT" })}.${body}.${real}`,
      // 本物の署名を別の中身に付け替える
      swapped: `${b64({ alg: "EdDSA", kid, typ: "uc-ticket" })}.${body}.${real}`,
    };
    for (const [name, t] of Object.entries(forged)) {
      const { hello } = await deviceOf(relay, `c-f-${name}`, t);
      assert.equal(hello.why, "bad_ticket", name);
    }
    assert.equal(await relay.conns("pc-1"), 0);
    assert.equal(pc.inbox.filter((m) => m.t === "open").length, 0, "断った接続は PC に知らせない");
    // 本物の札は通る（ここまでの「断る」が、何でも断っているのではないこと）
    assert.equal((await deviceOf(relay, "c-good", good)).hello.ok, true);
    // PC の口も札を確かめる：偽物・別の PC の道へ持ち込んだ本物
    const fakePc = await open(relay.port, "/pc/pc-2");
    fakePc.send({ t: "register", ticket: await relay.forgedTicket({ pc: "pc-2", device: "-" }), gen: 0, devices: [] });
    assert.equal((await fakePc.whenClosed()).why, "bad_ticket");
    const movedPc = await open(relay.port, "/pc/pc-2");
    movedPc.send({ t: "register", ticket: await relay.pcTicket({ pc: "pc-1" }), gen: 0, devices: [] });
    assert.equal((await movedPc.whenClosed()).why, "bad_ticket");
  } finally {
    await relay.close();
  }
});

test("中身の見えない d をそのまま運ぶ（両向き）", async () => {
  const relay = await start();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d, hello } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    assert.equal(hello.ok, true);
    const opened = await pc.next((m) => m.t === "open");
    assert.deepEqual({ ...opened, ticket: typeof opened.ticket }, { t: "open", conn: "c-1", device: "dev-a", ticket: "string" }, "端末の札も PC へ渡す");
    const up = sealed(200);
    d.send({ t: "data", d: up });
    assert.deepEqual(await pc.next((m) => m.t === "data"), { t: "data", conn: "c-1", d: up });
    const down = sealed(300);
    pc.send({ t: "data", conn: "c-1", d: down });
    assert.deepEqual(await d.next((m) => m.t === "data"), { t: "data", d: down });
    // 端末が閉じたら PC へ伝える
    d.ws.close();
    assert.deepEqual(await pc.next((m) => m.t === "close"), { t: "close", conn: "c-1" });
  } finally {
    await relay.close();
  }
});

test("見ているだけの端末も、札の期限が過ぎたら PC からの中身を渡さずに閉じる（r47 高2）", async () => {
  const relay = await start({ now: Date.now() });
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d, hello } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a", ttl: 10_000 }));
    assert.equal(hello.ok, true);
    await pc.next((m) => m.t === "open");
    const before = sealed(100);
    pc.send({ t: "data", conn: "c-1", d: before });
    assert.deepEqual(await d.next((m) => m.t === "data"), { t: "data", d: before });
    await relay.advance(10_000);
    pc.send({ t: "data", conn: "c-1", d: sealed(100) });
    assert.deepEqual(await pc.next((m) => m.t === "close"), { t: "close", conn: "c-1" }, "期限の過ぎた端末を閉じない");
    assert.equal((await d.whenClosed()).why, "expired");
    assert.ok(!d.inbox.some((m) => m.t === "data"), "期限のあとの中身を端末へ渡した");
  } finally {
    await relay.close();
  }
});

test("1台に8本まで。9本目は断る", async () => {
  const relay = await start();
  try {
    await pcOf(relay, "pc-1", ["dev-a"]);
    const got = [];
    for (let i = 0; i < 9; i++) {
      const { hello } = await deviceOf(relay, `c-${i}`, await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
      got.push(hello.ok ? "ok" : hello.why);
    }
    assert.deepEqual(got, [...Array(8).fill("ok"), "too_many"]);
    assert.equal(await relay.conns("pc-1"), 8);
  } finally {
    await relay.close();
  }
});

test("つないだまま名乗らない線は、決めた時間で閉じる（端末の口も PC の口も）。名乗った線は続く", async () => {
  const relay = await start({ helloWaitMs: 1_500 });
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d, hello } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    assert.equal(hello.ok, true);
    await pc.next((m) => m.t === "open");
    const began = Date.now();
    // 閉じる知らせ（4001 timeout）を受けたら、こちらからも 0.5 秒で通信を閉じる。
    // 手元の wrangler dev は、1通も送っていない線では、閉じる知らせを送ったあと通信そのものを閉じるのが遅い
    // （部屋がメモリから降りるとき＝約 10 秒あと。docs/remote-relay.md の「分かっている残り」）。知らせそのものは、決めた時間に届く
    const mine = { closeTimeout: 500 };
    const quiet = [await open(relay.port, "/ws/pc-1", mine), await open(relay.port, "/pc/pc-1", mine)];
    for (const q of quiet) assert.deepEqual(await q.whenClosed(), { code: 4001, why: "timeout" });
    const took = Date.now() - began;
    assert.ok(took >= 1_200, "決めた時間より前に閉じた");
    assert.ok(took < 6_000, `閉じる知らせが、決めた時間に届いていない（${took}ms）`);
    // 名乗った線（PC の線・入った端末の線）は、決めた時間が過ぎても続く（中身も運ぶ）
    assert.equal(pc.closed(), null);
    assert.equal(d.closed(), null);
    const up = sealed(40);
    d.send({ t: "data", d: up });
    assert.deepEqual(await pc.next((m) => m.t === "data"), { t: "data", conn: "c-1", d: up });
    // 記録に残る（種類と結果だけ）
    const timeouts = (await relay.logLines()).map((l) => JSON.parse(l)).filter((r) => r.kind === "reject" && r.result === "timeout");
    assert.equal(timeouts.length, 2);
  } finally {
    await relay.close();
  }
});

test("名乗る前の線は、PC 1台につき決めた本数まで。超えた分は線として受けない（429）。名乗った線は数えず、空けば次を受ける", async () => {
  const relay = await start({ maxWaiting: 3, helloWaitMs: 60_000 });
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    assert.equal((await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.ok, true);
    // 名乗った線（PC の線・入った端末の線）は数えない：名乗る前の線を、端末の口と PC の口を合わせて 3 本まで受ける
    const quiet = [await open(relay.port, "/ws/pc-1"), await open(relay.port, "/ws/pc-1"), await open(relay.port, "/pc/pc-1")];
    await assert.rejects(open(relay.port, "/ws/pc-1"), /429/);
    await assert.rejects(open(relay.port, "/pc/pc-1"), /429/);
    // ほかの PC の分は、別に数える
    const other = await open(relay.port, "/ws/pc-2");
    // 1本が名乗れば、その分が空く
    quiet[0].send({ t: "hello", connId: "c-2", ticket: await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }) });
    assert.equal((await quiet[0].next((m) => m.t === "hello")).ok, true);
    quiet.push(await open(relay.port, "/ws/pc-1"));
    await assert.rejects(open(relay.port, "/ws/pc-1"), /429/);
    // 1本が閉じても、その分が空く
    quiet[1].ws.close();
    await quiet[1].whenClosed();
    await settle();
    quiet.push(await open(relay.port, "/ws/pc-1"));
    await assert.rejects(open(relay.port, "/ws/pc-1"), /429/);
    // 受けた線は、そのまま待たせている（時間はまだ過ぎていない）。名乗った線も続いている
    for (const q of [quiet[0], quiet[2], quiet[3], quiet[4], other, pc]) assert.equal(q.closed(), null);
    const refused = (await relay.logLines()).map((l) => JSON.parse(l)).filter((r) => r.kind === "reject" && r.result === "too_many");
    assert.equal(refused.length, 4);
  } finally {
    await relay.close();
  }
});

test("1通 16KB（暗号文で印の分を足した大きさ）を超えたら運ばない。接続は続く", async () => {
  const relay = await start();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    const fits = sealed(MAX_SEALED);
    d.send({ t: "data", n: 1, d: fits });
    assert.equal((await pc.next((m) => m.t === "data")).d, fits);
    d.send({ t: "data", n: 2, d: sealed(MAX_SEALED + 1) });
    assert.deepEqual(await d.next((m) => m.t === "refused"), { t: "refused", n: 2, why: "too_big" });
    d.send(JSON.stringify({ t: "data", n: 3, d: "", pad: "x".repeat(MAX_RAW) }));
    assert.equal((await d.next((m) => m.t === "refused")).why, "too_big");
    // PC からの大きすぎる1通も運ばない
    pc.send({ t: "data", conn: "c-1", d: sealed(MAX_SEALED + 1) });
    const ok = sealed(10);
    pc.send({ t: "data", conn: "c-1", d: ok });
    assert.equal((await d.next((m) => m.t === "data")).d, ok);
    assert.equal(pc.inbox.filter((m) => m.t === "data").length, 0);
    assert.equal(await relay.conns("pc-1"), 1);
  } finally {
    await relay.close();
  }
});

test("1本につき毎秒50通まで。超えた分は断り、3秒続けて超えたら切る", async () => {
  const relay = await start({ now: 5_000_000 });
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    const up = sealed(16);
    for (let i = 0; i < 60; i++) d.send({ t: "data", d: up });
    await pc.count((m) => m.t === "data", 50);
    await d.count((m) => m.t === "refused", 10);
    await settle();
    assert.equal(pc.inbox.filter((m) => m.t === "data").length, 50);
    assert.ok(d.inbox.filter((m) => m.t === "refused").every((m) => m.why === "rate_limited"));
    assert.equal(d.closed(), null);
    // 次の1秒も超える：まだ切らない
    await relay.advance(1000);
    for (let i = 0; i < 51; i++) d.send({ t: "data", d: up });
    await d.count((m) => m.t === "refused", 11);
    assert.equal(d.closed(), null);
    // 3秒目も超える：切る
    await relay.advance(1000);
    for (let i = 0; i < 51; i++) d.send({ t: "data", d: up });
    assert.equal((await d.whenClosed()).why, "too_fast");
    assert.equal(await relay.conns("pc-1"), 0);
    // 1秒あたり50通以内なら、ずっと続けても切らない
    const { d: calm } = await deviceOf(relay, "c-2", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    const base = pc.inbox.filter((m) => m.t === "data").length;
    for (let s = 0; s < 5; s++) {
      await relay.advance(1000);
      for (let i = 0; i < 50; i++) calm.send({ t: "data", d: up });
      await pc.count((m) => m.t === "data", base + 50 * (s + 1));
    }
    await settle();
    assert.equal(calm.closed(), null);
    assert.equal(calm.inbox.filter((m) => m.t === "refused").length, 0);
  } finally {
    await relay.close();
  }
});

test("取り消し：捨てた端末の接続と古い世代の札の接続を閉じ、同じ札ではつながらない", async () => {
  const relay = await start();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    const ta = await relay.deviceTicket({ pc: "pc-1", device: "dev-a" });
    const { d: a } = await deviceOf(relay, "c-a", ta);
    const { d: b } = await deviceOf(relay, "c-b", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }));
    assert.equal(await relay.conns("pc-1"), 2);
    // 世代を上げて dev-a を捨てる
    pc.send({ t: "devices", gen: 1, devices: ["dev-b"] });
    assert.equal((await a.whenClosed()).why, "revoked");
    // 世代が上がったので、古い世代の札の dev-b の接続も閉じる。許可は残っているので、取り消しとは伝えない（新しい札でつなぎ直す）
    assert.equal((await b.whenClosed()).why, "old_gen");
    assert.equal(await relay.conns("pc-1"), 0);
    const closes = pc.inbox.filter((m) => m.t === "close").map((m) => m.conn).sort();
    assert.deepEqual(closes, ["c-a", "c-b"]);
    // 同じ札・新しい札とも dev-a は断る
    assert.equal((await deviceOf(relay, "c-a2", ta)).hello.why, "old_gen");
    assert.equal((await deviceOf(relay, "c-a3", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.why, "revoked");
    // dev-b は新しい世代の札でつながる
    assert.equal((await deviceOf(relay, "c-b2", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.ok, true);
    // 古い世代の取り消しを流し直されても戻らない
    pc.send({ t: "devices", gen: 0, devices: ["dev-a", "dev-b"] });
    await settle();
    assert.equal((await deviceOf(relay, "c-a4", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.why, "revoked");
  } finally {
    await relay.close();
  }
});

test("本人の部屋からの取り消し：PC へ番号つきで渡す。線が無い間の分は、名乗りの番号より新しいものだけをつなぎ直したときに渡す", async () => {
  const relay = await start();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    const { d: a } = await deviceOf(relay, "c-a", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1", device: "dev-a" }), { seq: 1, delivered: true });
    assert.equal((await a.whenClosed()).why, "revoked");
    assert.deepEqual(await ownerMsg(relay, "pc-1", await pc.next((m) => m.t === "revoke")), { t: "revoke", seq: 1, device: "dev-a" });
    // 中継の側でも、取り消した端末は新しい札でもつながらない
    assert.equal((await deviceOf(relay, "c-a2", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.why, "revoked");

    // PC の線が無い間の取り消し（全部）
    pc.ws.close();
    await pc.whenClosed();
    await settle(50);
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1" }), { seq: 2, delivered: false });
    // つなぎ直し：名乗りで渡した番号（1）より新しい分（2）だけを渡す。PC が渡した一覧に dev-b があっても、中継は通さない
    const p2 = await open(relay.port, "/pc/pc-1");
    p2.send({ t: "register", ticket: await relay.pcTicket({ pc: "pc-1" }), gen: 1, owner_seq: 1, devices: ["dev-b"] });
    await p2.next((m) => m.t === "registered");
    assert.deepEqual(await ownerMsg(relay, "pc-1", await p2.next((m) => m.t === "revoke")), { t: "revoke", seq: 2, device: null });
    await settle(50);
    assert.equal(p2.inbox.filter((m) => m.t === "revoke").length, 0);
    assert.equal((await deviceOf(relay, "c-b2", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.why, "revoked");

    // 名乗りの番号が新しければ、何も渡し直さない
    p2.ws.close();
    await p2.whenClosed();
    await settle(50);
    const p3 = await open(relay.port, "/pc/pc-1");
    p3.send({ t: "register", ticket: await relay.pcTicket({ pc: "pc-1" }), gen: 2, owner_seq: 2, devices: [] });
    await p3.next((m) => m.t === "registered");
    await settle(100);
    assert.equal(p3.inbox.filter((m) => m.t === "revoke").length, 0);
    // 番号は前の続き（中継が数え直さない）
    assert.equal((await relay.ownerRevoke({ pc: "pc-1", device: "dev-b" })).seq, 3);
    assert.deepEqual(await ownerMsg(relay, "pc-1", await p3.next((m) => m.t === "revoke")), { t: "revoke", seq: 3, device: "dev-b" });
    const st = await relay.ownerState({ pc: "pc-1" });
    assert.deepEqual([st.seq, st.seen], [3, 2]);
  } finally {
    await relay.close();
  }
});

test("PC が本人の部屋の取り消しを当てはめる前に渡した一覧でも、取り消した端末を一覧へ戻さない（r45）", async () => {
  const relay = await start();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    await relay.ownerRevoke({ pc: "pc-1", device: "dev-a" });
    await pc.next((m) => m.t === "revoke");
    // PC の前の取り消し（別の端末）で、本人の部屋の取り消しより前の状態の一覧が届いた（owner_seq は 0＝まだ当てはめていない）
    pc.send({ t: "devices", gen: 1, owner_seq: 0, devices: ["dev-a"] });
    await settle();
    assert.equal((await deviceOf(relay, "c-a", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.why, "revoked");
    // 当てはめ済みの番号が来たあとの一覧は、そのまま使う（取り消したあとに PC が登録し直した端末も、当てはめ済みの取り消しで消さない）
    pc.send({ t: "devices", gen: 2, owner_seq: 1, devices: ["dev-a", "dev-b"] });
    await settle();
    assert.equal((await deviceOf(relay, "c-b", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.ok, true);
    assert.equal((await deviceOf(relay, "c-a2", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.ok, true);
    // 番号の無い一覧は、全部の取り消しを重ねる側（何も当てはめていない）に倒す
    await relay.ownerRevoke({ pc: "pc-1" });
    await pc.next((m) => m.t === "revoke");
    pc.send({ t: "devices", gen: 3, devices: ["dev-b"] });
    await settle();
    assert.equal((await deviceOf(relay, "c-b2", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.why, "revoked");
    // 端末の番号が、1通の種類の名前と同じ文字でも、取り消しを重ねる（1通の種類は文字の一部でなく t で見分ける）
    pc.send({ t: "devices", gen: 4, owner_seq: 1, devices: ["ticket", "devices", "dev-b"] });
    await settle();
    assert.equal((await deviceOf(relay, "c-b3", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.why, "revoked");
  } finally {
    await relay.close();
  }
});

test("記録に札・中身・端末の番号の生の値が出ない", async () => {
  const relay = await start();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-secret-a"]);
    const ticket = await relay.deviceTicket({ pc: "pc-1", device: "dev-secret-a" });
    const { d } = await deviceOf(relay, "conn-secret-1", ticket);
    const up = sealed(64);
    d.send({ t: "data", d: up });
    await pc.next((m) => m.t === "data");
    d.send({ t: "data", d: sealed(MAX_SEALED + 1) });
    await d.next((m) => m.t === "refused");
    await deviceOf(relay, "c-x", await relay.forgedTicket({ pc: "pc-1", device: "dev-secret-a" }));
    pc.send({ t: "devices", gen: 1, devices: [] });
    await d.whenClosed();
    const lines = await relay.logLines();
    assert.ok(lines.length >= 5, "記録が無い（何も書いていない記録を、きれいだと数えない）");
    const all = lines.join("\n");
    for (const m of [ticket, ticket.split(".")[1], up, "dev-secret-a", "conn-secret-1", "pc-1"]) {
      assert.ok(!all.includes(m), `記録に ${m.slice(0, 20)} が出た`);
    }
    for (const line of lines) {
      for (const k of Object.keys(JSON.parse(line))) assert.ok(["at", "kind", "id", "result", "size", "count"].includes(k), k);
    }
    if (relay.output) {
      // Workers の形：wrangler と workerd が画面に出した文字にも、札・中身・端末と接続の番号が無いこと。
      // PC の番号は、手元の wrangler が道の名前（/pc/<PC の番号>）として出す（docs/remote-relay.md の「分かっている残り」）
      const shown = relay.output();
      assert.ok(shown.includes("/ws/pc-1"), "画面の文字を取れていない（何も取れていないものを、きれいだと数えない）");
      for (const m of [ticket, ticket.split(".")[1], ticket.split(".")[2], up, "dev-secret-a", "conn-secret-1"]) {
        assert.ok(!shown.includes(m), `画面に ${m.slice(0, 20)} が出た`);
      }
    }
  } finally {
    await relay.close();
  }
});

// ───────────── 見直しの指摘（2026-12-23・Codex の仕様照合）の回帰試験 ─────────────

test("PC から端末へも1本につき毎秒50通まで。超えた分は運ばず、3秒続けて超えたら切る", async () => {
  const relay = await start({ now: 7_000_000 });
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    await pc.next((m) => m.t === "open");
    const down = sealed(16);
    for (let i = 0; i < 60; i++) pc.send({ t: "data", conn: "c-1", d: down });
    await d.count((m) => m.t === "data", 50);
    await pc.count((m) => m.t === "refused", 10);
    await settle(80);
    assert.equal(d.inbox.filter((m) => m.t === "data").length, 50, "PC からの51通目以降を運んだ");
    assert.ok((await relay.logLines()).some((l) => JSON.parse(l).result === "rate_limited"));
    assert.equal(d.closed(), null);
    await relay.advance(1000);
    for (let i = 0; i < 51; i++) pc.send({ t: "data", conn: "c-1", d: down });
    await pc.count((m) => m.t === "refused", 11);
    await settle(80);
    assert.equal(d.closed(), null);
    await relay.advance(1000);
    for (let i = 0; i < 51; i++) pc.send({ t: "data", conn: "c-1", d: down });
    assert.equal((await d.whenClosed()).why, "too_fast");
    assert.equal(await relay.conns("pc-1"), 0);
    // 端末から PC への数とは別に数える（片方の向きの通数で、もう片方を断らない）
    const { d: e } = await deviceOf(relay, "c-2", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    await relay.advance(1000);
    for (let i = 0; i < 50; i++) e.send({ t: "data", d: down });
    for (let i = 0; i < 50; i++) pc.send({ t: "data", conn: "c-2", d: down });
    await e.count((m) => m.t === "data", 50);
    await settle(80);
    assert.equal(e.inbox.filter((m) => m.t === "refused").length, 0);
  } finally {
    await relay.close();
  }
});

test("PC からの枠も、枠そのもので32KBまで", async () => {
  const relay = await start();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    await pc.next((m) => m.t === "open");
    pc.send(JSON.stringify({ t: "data", conn: "c-1", d: sealed(10), pad: "x".repeat(MAX_RAW) }));
    const ok = sealed(12);
    pc.send({ t: "data", conn: "c-1", d: ok });
    assert.equal((await d.next((m) => m.t === "data")).d, ok, "32KB を超える PC の枠を運んだ");
    await settle();
    assert.equal(d.inbox.filter((m) => m.t === "data").length, 0);
    assert.ok((await relay.logLines()).some((l) => JSON.parse(l).result === "too_big"));
    assert.equal(await relay.conns("pc-1"), 1);
  } finally {
    await relay.close();
  }
});

// ───────────── 2回目の見直し（5677958b の照合・Codex）の回帰試験 ─────────────

test("PC の枠は、名乗り（register）と端末の一覧（devices）も 32KB まで", async () => {
  const relay = await start();
  try {
    // 名乗りが 32KB を超える：つながない
    const big = await open(relay.port, "/pc/pc-big");
    big.send(JSON.stringify({ t: "register", ticket: await relay.pcTicket({ pc: "pc-big" }), gen: 0, devices: ["dev-a"], pad: "x".repeat(MAX_RAW) }));
    assert.equal((await big.whenClosed()).why, "too_big");
    // 端末の一覧が 32KB を超える：当てはめず、PC に断ったことを返す
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    pc.send(JSON.stringify({ t: "devices", gen: 1, devices: [], pad: "x".repeat(MAX_RAW) }));
    assert.deepEqual(await pc.next((m) => m.t === "refused"), { t: "refused", why: "too_big" });
    await settle();
    assert.equal(d.closed(), null, "大きすぎる一覧を当てはめた");
    assert.equal(await relay.conns("pc-1"), 1);
  } finally {
    await relay.close();
  }
});

test("3秒続けて超えて切るときも、送り元に refused（too_fast）を返してから切る", async () => {
  const relay = await start({ now: 9_000_000 });
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    const x = sealed(16);
    for (let s = 0; s < 3; s++) {
      for (let i = 0; i < 51; i++) d.send({ t: "data", d: x });
      if (s < 2) {
        await d.count((m) => m.t === "refused", s + 1);
        await relay.advance(1000);
      }
    }
    await d.whenClosed();
    assert.ok(d.inbox.some((m) => m.t === "refused" && m.why === "too_fast"), "端末に too_fast が届かない");
    // PC から端末へ
    const { d: e } = await deviceOf(relay, "c-2", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    await pc.next((m) => m.t === "open" && m.conn === "c-2");
    for (let s = 0; s < 3; s++) {
      await relay.advance(1000);
      for (let i = 0; i < 51; i++) pc.send({ t: "data", conn: "c-2", d: x });
      if (s < 2) await pc.count((m) => m.t === "refused" && m.conn === "c-2", s + 1);
    }
    await e.whenClosed();
    assert.ok(pc.inbox.some((m) => m.t === "refused" && m.conn === "c-2" && m.why === "too_fast"), "PC に too_fast が届かない");
  } finally {
    await relay.close();
  }
});

// ───────────── 3回目の見直し（78d9edef の照合・Codex） ─────────────

test("とても大きな枠でも、中継は止まらず、当てはめない・運ばない", async () => {
  const relay = await start();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    await pc.next((m) => m.t === "open");
    // 2MB の端末の一覧（空の一覧＝当てはめたら dev-a が切れる）
    pc.send(JSON.stringify({ t: "devices", gen: 1, devices: [], pad: "x".repeat(2 * 1024 * 1024) }));
    if (NODE) {
      // 手元の中継：ライブラリの受信上限（PC の線 1MB）を超える枠は、ライブラリが線を閉じる。一覧を当てはめたつもりの線を残さない
      assert.equal((await pc.whenClosed()).code, 1009);
      await d.whenClosed();
    } else {
      // Workers の形：枠は届くが、32KB を超えるので当てはめず、PC に断ったことを返す（線は続く）
      assert.deepEqual(await pc.next((m) => m.t === "refused"), { t: "refused", why: "too_big" });
      await settle();
      assert.equal(d.closed(), null, "大きすぎる一覧を当てはめた");
      assert.equal(await relay.conns("pc-1"), 1);
    }
    assert.ok((await relay.logLines()).some((l) => JSON.parse(l).result === "too_big"));
    // 端末の線の 128KB の枠
    const pc2 = await pcOf(relay, "pc-2", ["dev-b"]);
    const { d: e } = await deviceOf(relay, "c-2", await relay.deviceTicket({ pc: "pc-2", device: "dev-b" }), "pc-2");
    await pc2.next((m) => m.t === "open");
    e.send(JSON.stringify({ t: "data", d: sealed(16), pad: "x".repeat(128 * 1024) }));
    if (NODE) {
      // 手元の中継：ライブラリの上限（端末の線 64KB）を超えるので、線を閉じる
      assert.equal((await e.whenClosed()).code, 1009);
      assert.deepEqual(await pc2.next((m) => m.t === "close"), { t: "close", conn: "c-2" });
    } else {
      assert.equal((await e.next((m) => m.t === "refused")).why, "too_big");
    }
    await settle();
    assert.equal(pc2.inbox.filter((m) => m.t === "data").length, 0, "大きすぎる枠を運んだ");
    // 中継は動いている
    const pc3 = await pcOf(relay, "pc-3", ["dev-c"]);
    await deviceOf(relay, "c-3", await relay.deviceTicket({ pc: "pc-3", device: "dev-c" }), "pc-3");
    await pc3.next((m) => m.t === "open");
  } finally {
    await relay.close();
  }
});

test("32KB を超える中身も、両向きとも速さを数えてから断る（同じ順）", async () => {
  const relay = await start({ now: 9_000_000 });
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    const { d } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    await pc.next((m) => m.t === "open");
    const pad = "x".repeat(MAX_RAW);
    const ok = sealed(12);
    // 端末→PC：大きすぎる 50 通も数える。51 通目は小さくても、この秒は運ばない
    for (let i = 0; i < 50; i++) d.send(JSON.stringify({ t: "data", d: sealed(10), pad }));
    d.send({ t: "data", d: ok });
    await d.count((m) => m.t === "refused", 51);
    assert.deepEqual(
      d.inbox.filter((m) => m.t === "refused").map((m) => m.why),
      [...Array(50).fill("too_big"), "rate_limited"],
    );
    assert.equal(pc.inbox.filter((m) => m.t === "data").length, 0);
    // PC→端末：同じ順
    for (let i = 0; i < 50; i++) pc.send(JSON.stringify({ t: "data", conn: "c-1", d: sealed(10), pad }));
    pc.send({ t: "data", conn: "c-1", d: ok });
    await pc.count((m) => m.t === "refused", 51);
    assert.deepEqual(
      pc.inbox.filter((m) => m.t === "refused").map((m) => m.why),
      [...Array(50).fill("too_big"), "rate_limited"],
    );
    await settle();
    assert.equal(d.inbox.filter((m) => m.t === "data").length, 0, "PC→端末だけ、大きすぎる中身を数えていない");
    assert.ok(pc.inbox.filter((m) => m.t === "refused").every((m) => m.conn === "c-1"));
  } finally {
    await relay.close();
  }
});

// ---- 段2の本番の部品の手元版：署名つきの札・鍵の取り替え・同じ接続のままの取り替え・台帳の保存・制限・登録（費用0） ----

test("鍵の取り替え：次の鍵は先に一覧へ載り、取り替えたあとも前の鍵の札は期限の約束までは通る。外したら通らない", async () => {
  const relay = await start({ now: Date.now(), maxTtlMs: 60_000 });
  const hub = relay.hub;
  try {
    await pcOf(relay, "pc-1", ["dev-a"]);
    const old = await relay.deviceTicket({ pc: "pc-1", device: "dev-a", ttl: 50_000 });
    const before = await hub.rotate.currentKid();
    const next = await hub.rotate.prepare();
    // 載せただけ：署名はまだ前の鍵。一覧には両方ある
    assert.equal(await hub.rotate.currentKid(), before);
    const listed = (await hub.jwks()).keys;
    assert.deepEqual(listed.map((k) => k.kid).sort(), [before, next].sort());
    assert.ok(listed.every((k) => k.kty === "OKP" && k.crv === "Ed25519" && !("d" in k)), "公開鍵だけ");
    assert.equal(await hub.rotate.promote(), next);
    const fresh = await relay.deviceTicket({ pc: "pc-1", device: "dev-a" });
    assert.equal(JSON.parse(Buffer.from(fresh.split(".")[0], "base64url")).kid, next);
    assert.equal((await deviceOf(relay, "c-old", old)).hello.ok, true, "取り替えた直後も前の鍵の札は通る");
    assert.equal((await deviceOf(relay, "c-new", fresh)).hello.ok, true);
    // 期限の約束（最長の期限＋ずれ）より前は外さない
    await relay.advance(30_000);
    assert.equal(await hub.rotate.prune(), 2);
    await relay.advance(61_000);
    assert.equal(await hub.rotate.prune(), 1);
    // PC の札も最長の期限で切れているので、PC は名乗り直す（新しい鍵の札で）
    await pcOf(relay, "pc-1", ["dev-a"]);
    const late = await relay.deviceTicket({ pc: "pc-1", device: "dev-a" });
    assert.equal((await deviceOf(relay, "c-late", late)).hello.ok, true);
    // 前の鍵で署名した札は、期限より先に「知らない鍵」で断る（expired ではなく bad_ticket。kid を先に見るため）
    assert.equal((await deviceOf(relay, "c-old2", old)).hello.why, "bad_ticket");
    // 札の期限は最長の期限で切り詰める
    const long = await relay.deviceTicket({ pc: "pc-1", device: "dev-a", ttl: 10 * 60_000 });
    assert.equal(JSON.parse(Buffer.from(long.split(".")[1], "base64url")).exp, relay.now() + 60_000);
    await assert.rejects(() => hub.rotate.promote(), /prepare/);
  } finally {
    await relay.close();
  }
});

test("同じ接続のまま札を取り替える：通った札は PC にも渡り、期限を延ばす。別の端末・PC 用・期限切れの札では取り替えない", async () => {
  const relay = await start({ now: Date.now() });
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    const { d } = await deviceOf(relay, "c-a", await relay.deviceTicket({ pc: "pc-1", device: "dev-a", ttl: 1_000 }));
    await pc.next((m) => m.t === "open");
    const bad = {
      other: await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }),
      pc: await relay.pcTicket({ pc: "pc-1" }),
      expired: await relay.deviceTicket({ pc: "pc-1", device: "dev-a", ttl: -1 }),
      forged: await relay.forgedTicket({ pc: "pc-1", device: "dev-a" }),
    };
    for (const [name, ticket] of Object.entries(bad)) {
      d.send({ t: "ticket", ticket });
      const r = await d.next((m) => m.t === "ticket");
      assert.equal(r.ok, false, name);
    }
    assert.equal(pc.inbox.filter((m) => m.t === "ticket").length, 0, "断った札は PC に渡さない");
    d.send({ t: "ticket", ticket: await relay.deviceTicket({ pc: "pc-1", device: "dev-a", ttl: 60_000 }) });
    assert.equal((await d.next((m) => m.t === "ticket")).ok, true);
    const swapped = await pc.next((m) => m.t === "ticket");
    assert.equal(swapped.conn, "c-a");
    assert.equal(typeof swapped.ticket, "string");
    // 前の札の期限を過ぎても、取り替えた札で運ぶ
    await relay.advance(5_000);
    d.send({ t: "data", n: 1, d: sealed(8) });
    await pc.next((m) => m.t === "data");
    // 取り替えなかった接続は、前の札の期限で閉じる
    const { d: e } = await deviceOf(relay, "c-b", await relay.deviceTicket({ pc: "pc-1", device: "dev-b", ttl: 1_000 }));
    await relay.advance(2_000);
    e.send({ t: "data", n: 1, d: sealed(8) });
    assert.equal((await e.whenClosed()).why, "expired");
  } finally {
    await relay.close();
  }
});

test("PC の札にも期限がある：同じ線のまま取り替えれば続き、過ぎた線は閉じる。期限の過ぎた部屋には端末を入れない", async () => {
  const relay = await start({ now: Date.now() });
  try {
    const p = await open(relay.port, "/pc/pc-1");
    p.send({ t: "register", ticket: await relay.pcTicket({ pc: "pc-1", ttl: 1_000 }), gen: 0, devices: ["dev-a"] });
    await p.next((m) => m.t === "registered");
    p.send({ t: "ticket", ticket: await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }) });
    assert.equal((await p.next((m) => m.t === "ticket")).ok, false, "端末の札では取り替えない");
    p.send({ t: "ticket", ticket: await relay.pcTicket({ pc: "pc-2", ttl: 60_000 }) });
    assert.equal((await p.next((m) => m.t === "ticket")).ok, false, "別の PC の札では取り替えない");
    p.send({ t: "ticket", ticket: await relay.pcTicket({ pc: "pc-1", ttl: 60_000 }) });
    assert.equal((await p.next((m) => m.t === "ticket")).ok, true);
    await relay.advance(5_000);
    assert.equal((await deviceOf(relay, "c-a", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.ok, true);
    await relay.advance(60_000);
    assert.equal((await deviceOf(relay, "c-a2", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.why, "unknown_pc");
    p.send({ t: "devices", gen: 0, devices: ["dev-a"] });
    assert.equal((await p.whenClosed()).why, "expired");
  } finally {
    await relay.close();
  }
});

test("本人の部屋の台帳はファイルに残る：偽の UNIHUB と中継を起動し直しても、線が無い間の取り消しと番号を PC へ渡す", nodeOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), "uc-hub-"));
  const storePath = join(dir, "owner.json");
  try {
    const hub1 = createHub({ storePath });
    const r1 = await startRelay({ hub: hub1 });
    const p1 = await pcOf(r1, "pc-1", ["dev-a", "dev-b"]);
    r1.ownerRevoke({ pc: "pc-1", device: "dev-a" });
    await p1.next((m) => m.t === "revoke");
    p1.send({ t: "devices", gen: 1, owner_seq: 1, devices: ["dev-b"] });
    await settle();
    await r1.close();
    // PC が居ない間の取り消し（中継は止まっている＝台帳にだけ積む）
    assert.deepEqual(hub1.revoke({ pc: "pc-1", device: "dev-b" }), { seq: 2, delivered: false });
    const saved = readFileSync(storePath, "utf8");
    assert.ok(!saved.includes("eyJ"), "台帳に札を入れない");
    // 起動し直す（鍵は作り直す。台帳は読み直す）
    const hub2 = createHub({ storePath });
    assert.deepEqual(hub2.state("pc-1"), { seq: 2, applied: 1, kept: 2 });
    const r2 = await startRelay({ hub: hub2 });
    try {
      const p2 = await open(r2.port, "/pc/pc-1");
      p2.send({ t: "register", ticket: r2.pcTicket({ pc: "pc-1" }), gen: 1, owner_seq: 1, devices: ["dev-b"] });
      await p2.next((m) => m.t === "registered");
      assert.deepEqual(await ownerMsg(r2, "pc-1", await p2.next((m) => m.t === "revoke")), { t: "revoke", seq: 2, device: "dev-b" });
      assert.equal((await deviceOf(r2, "c-b", r2.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.why, "revoked");
      // 前の起動の鍵で署名した札は通らない（鍵は保存しない）
      assert.equal(r2.ownerRevoke({ pc: "pc-1" }).seq, 3, "番号は前の続き");
    } finally {
      await r2.close();
    }
    // 読めない台帳は名前を変えて残し、空から始める
    writeFileSync(storePath, "{broken");
    const hub3 = createHub({ storePath });
    assert.equal(hub3.state("pc-1").seq, 0);
    assert.ok(readdirSync(dir).some((f) => f.startsWith("owner.json.broken-")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("組織の制限と端末の登録も番号つきで PC へ渡り、線が無い間の分はつなぎ直したときに順に渡る", async () => {
  const relay = await start();
  try {
    const pub = randomBytes(32).toString("base64url");
    assert.deepEqual(await relay.hub.enroll({ pc: "pc-1", public: "short" }), { ok: false, why: "bad_key" });
    // PC が居ない間に積む
    assert.equal((await relay.hub.setLimits({ pc: "pc-1", remote: true, control: false })).seq, 1);
    assert.equal((await relay.hub.enroll({ pc: "pc-1", public: pub, access: "view" })).seq, 2);
    const p = await pcOf(relay, "pc-1", []);
    // 届いた順に読む（種類で探して読むと、逆の順に届いても通ってしまう）
    assert.deepEqual(await ownerMsg(relay, "pc-1", await p.next((m) => m.seq !== undefined)), { t: "limits", seq: 1, remote: true, control: false });
    assert.deepEqual(await ownerMsg(relay, "pc-1", await p.next((m) => m.seq !== undefined)), { t: "enroll", seq: 2, public: pub, access: "view" });
    // 線がある間はその場で渡る。remote を止めると control も止まる
    assert.deepEqual(await relay.hub.setLimits({ pc: "pc-1", remote: false, control: true }), { seq: 3, delivered: true });
    assert.deepEqual(await ownerMsg(relay, "pc-1", await p.next((m) => m.t === "limits")), { t: "limits", seq: 3, remote: false, control: false });
    // 当てはめた番号を名乗ってつなぎ直すと、それより新しい分だけ
    p.ws.close();
    await p.whenClosed();
    await settle();
    await relay.hub.setLimits({ pc: "pc-1", remote: true, control: true });
    const p2 = await open(relay.port, "/pc/pc-1");
    p2.send({ t: "register", ticket: await relay.pcTicket({ pc: "pc-1" }), gen: 0, owner_seq: 3, devices: [] });
    await p2.next((m) => m.t === "registered");
    await settle();
    const got = [];
    for (const m of p2.inbox.filter((m) => m.seq !== undefined)) got.push(await ownerMsg(relay, "pc-1", m));
    assert.deepEqual(got, [{ t: "limits", seq: 4, remote: true, control: true }]);
  } finally {
    await relay.close();
  }
});

test("端末の登録は1日の上限まで。台帳から外した分より前しか当てはめていない PC には、全部の取り消しを先に渡す", async () => {
  const relay = await start({ perDay: 2, keep: 2 });
  const hub = relay.hub;
  try {
    const k = () => randomBytes(32).toString("base64url");
    assert.equal((await hub.enroll({ pc: "pc-1", public: k() })).ok, true);
    assert.equal((await hub.enroll({ pc: "pc-1", public: k() })).ok, true);
    assert.deepEqual(await hub.enroll({ pc: "pc-1", public: k() }), { ok: false, why: "too_many_today" });
    await hub.revoke({ pc: "pc-1", device: "dev-a" });
    // 台帳は2件だけ（seq 2・3）。seq 1 を当てはめていない PC は、1 の代わりに全部の取り消しを受ける
    const p = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    assert.deepEqual(await ownerMsg(relay, "pc-1", await p.next((m) => m.seq !== undefined)), { t: "revoke", seq: 1, device: null });
    assert.equal((await deviceOf(relay, "c-b", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.why, "revoked");
    // PC が台帳より新しい番号を名乗ったら（台帳を無くして起動し直した形）、その先から数える
    const r2 = await start();
    try {
      const q = await open(r2.port, "/pc/pc-1");
      q.send({ t: "register", ticket: await r2.pcTicket({ pc: "pc-1" }), gen: 0, owner_seq: 7, devices: ["dev-a"] });
      await q.next((m) => m.t === "registered");
      assert.equal((await r2.ownerRevoke({ pc: "pc-1", device: "dev-a" })).seq, 8);
      assert.deepEqual(await ownerMsg(r2, "pc-1", await q.next((m) => m.t === "revoke")), { t: "revoke", seq: 8, device: "dev-a" });
    } finally {
      await r2.close();
    }
  } finally {
    await relay.close();
  }
});

test("偽の管理の HTTP の口：開いたときだけ、信頼の一覧と PC の札を返す。札は合い言葉が合うときだけ", async () => {
  const get = async (port, path, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers, redirect: "manual" });
    return { status: r.status, body: r.status === 200 ? await r.json() : null };
  };
  // 既定では開かない
  const closed = await start();
  try {
    assert.equal((await get(closed.port, "/hub/jwks")).status, 404);
    assert.equal((await get(closed.port, "/hub/pc-ticket?pc=pc-1")).status, 404);
  } finally {
    await closed.close();
  }
  const relay = await start({ hubHttp: true, hubToken: "synthetic-token" });
  try {
    const jwks = await get(relay.port, "/hub/jwks");
    assert.equal(jwks.status, 200);
    assert.deepEqual(jwks.body, await relay.hub.jwks());
    assert.equal(jwks.body.keys.length, 1);
    assert.ok(!JSON.stringify(jwks.body).includes('"d"'), "秘密鍵の欄を出さない");
    const auth = { authorization: "Bearer synthetic-token" };
    if (!NODE) {
      // Workers の形：だれも登録していない PC の札は、合い言葉が合っても出さない
      assert.equal((await get(relay.port, "/hub/pc-ticket?pc=pc-1", auth)).status, 403);
      await relay.registerPc("pc-1");
    }
    // 札：合い言葉が無い・違うと出さない
    assert.equal((await get(relay.port, "/hub/pc-ticket?pc=pc-1")).status, 401);
    assert.equal((await get(relay.port, "/hub/pc-ticket?pc=pc-1", { authorization: "Bearer wrong" })).status, 401);
    const ok = await get(relay.port, "/hub/pc-ticket?pc=pc-1", auth);
    assert.equal(ok.status, 200);
    const v = verifyTicket(trustFrom(await relay.hub.jwks()), ok.body.ticket, { now: Date.now(), relay: relay.relayId, gen: 0 });
    assert.equal(v.ok, true);
    assert.deepEqual([v.claims.role, v.claims.pc], ["pc", "pc-1"]);
    // 形の違う番号・ほかの道・GET でないもの
    assert.equal((await get(relay.port, "/hub/pc-ticket?pc=a%20b", auth)).status, 400);
    assert.equal((await get(relay.port, "/hub/pc-ticket", auth)).status, 400);
    assert.equal((await get(relay.port, "/hub/other")).status, 404);
    const post = await fetch(`http://127.0.0.1:${relay.port}/hub/jwks`, { method: "POST" });
    assert.equal(post.status, 405);
  } finally {
    await relay.close();
  }
});

test("偽の管理の HTTP の口：端末の札も、合い言葉が合うときだけ。札は中継がそのまま通す形", async () => {
  const relay = await start({ hubHttp: true, hubToken: "synthetic-token" });
  const get = (path, headers = {}) => fetch(`http://127.0.0.1:${relay.port}${path}`, { headers, redirect: "manual" });
  try {
    await relay.registerPc("pc-1");
    assert.equal((await get("/hub/device-ticket?pc=pc-1&device=dev-1")).status, 401);
    assert.equal((await get("/hub/device-ticket?pc=pc-1&device=dev-1", { authorization: "Bearer wrong" })).status, 401);
    const auth = { authorization: "Bearer synthetic-token" };
    assert.equal((await get("/hub/device-ticket?pc=pc-1", auth)).status, 400);
    assert.equal((await get("/hub/device-ticket?pc=pc-1&device=a%20b", auth)).status, 400);
    assert.equal((await get("/hub/device-ticket?device=dev-1", auth)).status, 400);
    if (!NODE) assert.equal((await get("/hub/device-ticket?pc=pc-9&device=dev-1", auth)).status, 403, "だれも登録していない PC の端末の札を出した");
    const ok = await get("/hub/device-ticket?pc=pc-1&device=dev-1", auth);
    assert.equal(ok.status, 200);
    const ticket = (await ok.json()).ticket;
    const v = verifyTicket(trustFrom(await relay.hub.jwks()), ticket, { now: Date.now(), relay: relay.relayId, gen: 0 });
    assert.equal(v.ok, true);
    assert.deepEqual([v.claims.role ?? "device", v.claims.pc, v.claims.device], ["device", "pc-1", "dev-1"]);
    assert.ok(v.claims.exp - Date.now() <= 60_000 + CLOCK_SLACK_MS, `端末の札は既定で 60 秒まで（いまから ${v.claims.exp - Date.now()} ms）`);
    // 取った札で、そのままつながる
    const pc = await pcOf(relay, "pc-1", ["dev-1"]);
    assert.equal((await deviceOf(relay, "c-1", ticket)).hello.ok, true);
    await pc.next((m) => m.t === "open");
  } finally {
    await relay.close();
  }
});

test("端末のページを配る口：フォルダを指定したときだけ開き、決めた名前と種類だけを返す", async () => {
  const dir = mkdtempSync(join(tmpdir(), "uc-device-page-"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>t</title>");
  writeFileSync(join(dir, "page.js"), "1");
  writeFileSync(join(dir, "noise_bg.wasm"), Buffer.from([0, 97, 115, 109]));
  writeFileSync(join(dir, "secret.txt"), "x");
  // 実在するが、返してはいけないもの：下のフォルダの中・点で始まる名前
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "inner.js"), "2");
  writeFileSync(join(dir, ".hidden.js"), "3");
  const closed = await start();
  const relay = await start({ pageDir: dir });
  const get = (r, path, init = {}) => fetch(`http://127.0.0.1:${r.port}${path}`, { redirect: "manual", ...init });
  try {
    // 既定では開かない
    assert.equal((await get(closed, "/device/")).status, 404);
    const index = await get(relay, "/device/");
    assert.equal(index.status, 200);
    assert.equal(index.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(index.headers.get("cache-control"), "no-store");
    assert.equal(index.headers.get("x-content-type-options"), "nosniff");
    const csp = index.headers.get("content-security-policy") ?? "";
    assert.ok(csp.includes("default-src 'none'") && csp.includes(`connect-src 'self' ws://127.0.0.1:${relay.port};`) && csp.includes("frame-ancestors 'none'"), csp);
    assert.equal((await index.text()).includes("<title>t</title>"), true);
    assert.equal((await get(relay, "/device/page.js")).headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.equal((await get(relay, "/device/noise_bg.wasm")).headers.get("content-type"), "application/wasm");
    // 決めていない種類・無い名前・フォルダの外・GET でないもの・ページの口でない道
    for (const path of ["/device/secret.txt", "/device/none.js", "/device/..%2Frelay.mjs", "/device/%2e%2e/relay.mjs", "/device/a/index.html", "/device/sub/inner.js", "/device/sub%2Finner.js", "/device/.hidden.js", "/device/.js", "/device"])
      assert.equal((await get(relay, path)).status, 404, path);
    assert.equal((await get(relay, "/device/", { method: "POST" })).status, 404);
    // 管理の口は、ページを開いただけでは開かない
    assert.equal((await get(relay, "/hub/jwks")).status, 404);
  } finally {
    await closed.close();
    await relay.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("中継サーバー：PC の札のファイルを書き直せないときは、誤りの種類を1回だけ知らせてやり直し、書けるようになったら続ける（札の値は出さない）", nodeOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), "uc-relay-ticket-"));
  const file = join(dir, "ticket.json");
  // 札の期限 2 秒＝1 秒ごとに書き直す
  const s = spawnServer({ env: { UC_RELAY_BACKEND: "node", UC_PC_TICKET_FILE: file, UC_PC_TICKET_TTL_MS: "2000" } });
  const fails = () => s.err().split("書き直せなかった").length - 1;
  try {
    await s.next((m) => m.ready === true);
    const first = JSON.parse(readFileSync(file, "utf8")).ticket;
    // 書き直せなくする：同じ名前のフォルダに替える（一時ファイルからの名前の付け替えが失敗する）
    rmSync(file);
    mkdirSync(file);
    await s.errHas("書き直せなかった", 8_000);
    // そのあと 1 秒ごとにやり直す。同じ誤りが続くあいだ、知らせは1回だけ
    await new Promise((r) => setTimeout(r, 2_500));
    assert.equal(fails(), 1, "同じ誤りを何度も知らせた");
    // 書けるようにすると、次のやり直しで続きに戻る
    rmSync(file, { recursive: true });
    await s.errHas("書き直せるようになった", 8_000);
    const again = JSON.parse(readFileSync(file, "utf8")).ticket;
    assert.notEqual(again, first, "札が新しくなっていない");
    for (const t of [first, again]) for (const part of t.split(".")) assert.ok(!s.err().includes(part), "標準エラーに札が出た");
    assert.equal(fails(), 1);
  } finally {
    await s.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
  }
});

test("札の共通の試験ベクトル：ファイルは作り直しても同じで、Node の確かめが期待どおりに通す・断る（Rust も同じファイルを読む）", nodeOnly, () => {
  const v = vectors();
  assert.deepEqual(JSON.parse(readFileSync(new URL("./ticket-vectors.json", import.meta.url), "utf8")), v, "node scripts/remote-relay/ticket-vectors.mjs --write で作り直す");
  const trust = trustFrom(v.jwks);
  for (const c of v.cases) {
    const r = verifyTicket(trust, c.ticket, { now: v.now, relay: v.relay, gen: v.gen });
    assert.equal(r.ok ? "ok" : r.why, c.want, c.name);
    if (r.ok) assert.equal(r.claims.role, c.role, c.name);
  }
  for (const c of v.owner) {
    const r = verifyJws(trust, c.jws, OWNER_TYP);
    assert.equal(r.ok ? "ok" : "bad", c.want, c.name);
  }
  // 形の違う鍵・同じ kid が2つの一覧は使わない
  const k = v.jwks.keys[0];
  assert.equal(trustFrom({ keys: [{ ...k, crv: "X25519" }] }).size, 0);
  assert.equal(trustFrom({ keys: [{ ...k, alg: "ES256" }] }).size, 0);
  assert.equal(trustFrom({ keys: [k, { ...k }] }).size, 0);
  assert.equal(trustFrom({ keys: [k] }).size, 1);
});
