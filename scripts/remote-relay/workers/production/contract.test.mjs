// 本番の HTTP 入口・署名役・SQLite の部屋を使う。時計と保存件数の確認はローカルの RPC だけ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { fresh } from "./fixture.mjs";
import { exchange, fingerprint, localRelay } from "./local-fixture.mjs";
import { sourceKey } from "./source.mjs";
import { manage } from "../src/management.mjs";

// 間違って成功した場合にも、差分に札・識別子・接続元を表示しない。
const matches = (value, expected, label = "応答の形が違います") =>
  assert.ok(isDeepStrictEqual(value, expected), label);
const bytes = readFileSync(new URL("./relay-contract.json", import.meta.url));
const contract = JSON.parse(bytes).hubToRelay;
const need = process.env.UC_WRANGLER ? { timeout: 45_000 } : { skip: "判定不能：手元のwrangler未指定" };
async function assertEmpty(room) {
  const saved = await room.saved();
  assert.equal(saved.rows, 0);
  assert.equal(saved.alarm, null);
}
const entry = (publicKey = fresh()) => ({ pc: fingerprint(publicKey), publicKey, binding: fresh() });

// 外から見た受付：返事の番号と、開け閉めの印
async function gate(relay) {
  const res = await relay.open("/pc/" + fresh());
  return [res.status, res.headers.get("x-uc-intake")];
}

async function connect(relay, path, ip) {
  const res = await relay.open(path, ip);
  assert.equal(res.status, 101);
  res.webSocket.accept();
  return res.webSocket;
}

function end(line) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("線が閉じません")), 5000);
    line.addEventListener("close", ({ reason }) => {
      clearTimeout(timer);
      resolve(reason);
    }, { once: true });
  });
}

async function active(relay, args = entry(), publicKey = fresh()) {
  const { pc } = args;
  const mobile = { pc, publicKey, access: "control" };
  const first = await relay.call("relayPc", args);
  assert.equal(first.ok, true);
  const registered = await relay.call("relayEnroll", mobile);
  assert.equal(registered.ok, true);
  const pcLine = await connect(relay, "/pc/" + pc);
  const register = { t: "register", ticket: first.ticket, gen: 1, owner_seq: 2, devices: [registered.device] };
  await exchange(pcLine, register, "registered");
  const issued = await relay.call("relayDevice", mobile);
  assert.equal(issued.ok, true);
  const deviceLine = await connect(relay, "/ws/" + pc);
  const hello = { t: "hello", connId: "mobile", ticket: issued.ticket };
  assert.equal((await exchange(deviceLine, hello, "hello")).ok, true);
  return { pc, args, mobile, pcLine, deviceLine, register, hello };
}

test("3者共通の通信見本をバイト単位で照合", () => {
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "f932b4d0677a85a1a0a29b1da3c2372a8c2e23ae28dcb18daf673758fc37b6a0");
});

test("見本の全9例を /manage で照合。受付の部屋を起こし直しても配信確認を保つ", need, async () => {
  const r = await localRelay(40, { inspect: true, budget: 1_000_000 });
  try {
    const checked = [];
    async function check(name, body = contract[name].request) {
      const sample = contract[name];
      const res = await r.post(body);
      assert.equal(res.status, sample.status ?? 200, name);
      const data = await res.json();
      assert.ok(r.clean(JSON.stringify(data)));
      matches(sample.responseItem ? data.list[0] : data, sample.responseItem ?? sample.response, name);
      checked.push(name);
    }
    const meter = () => r.room("ADMISSION", "intake");
    const at = 1798416000000;
    await (await meter()).setTime(at);
    await check("usage");
    await (await meter()).setTime(at + 3 * 3600_000);
    await check("usageUnread");
    await (await meter()).setTime(null);
    await r.usage(0);
    // 見本は識別子の例のみで、対応する公開鍵は無い。部屋の API で同じ登録を用意する。
    const { pc, devices } = contract.list.responseItem;
    const owner = await r.room("OWNER_ROOM", r.owner);
    assert.ok((await owner.addPc({ pc, owner: r.owner, binding: fresh() })).ok);
    assert.ok((await owner.enroll({ pc, public: fresh(), device: devices[0].id, access: devices[0].access })).ok);
    const line = await connect(r, "/pc/" + pc);
    const list = { action: "relayList", owner: r.owner, runner: false, remote: "control" };
    assert.equal((await (await r.post(list)).json()).list[0].online, false);
    await exchange(line, { t: "register", ticket: await r.sampleTicket(pc), gen: 1, owner_seq: 1,
      devices: [devices[0].id] }, "registered");
    await check("list", list);
    const closed = end(line);
    line.close();
    await closed;
    assert.equal((await r.call("relayList")).list[0].online, false);
    await (await meter()).setTime(at + 4 * 3600_000);
    await check("usageWarn");
    await check("noticed");
    const before = await (await meter()).instance();
    await assert.rejects(async () => (await meter()).restart());
    assert.notEqual(await (await meter()).instance(), before);
    await (await meter()).setTime(at + 4 * 3600_000);
    matches(await r.usage(null), { ok: true, level: "warn", notice: null });
    await check("usageStop");
    await check("usageHalt");
    await check("forget");
    await check("wrongShape", { ...contract.usage.request, owner: fresh() });
    matches(checked.sort(), Object.keys(contract).sort());
  } finally { await r.dispose(); }
});

test("閉鎖中も計測、確認、退会は扱う。余分な欄、型違い、範囲外、不正 JSON は 403 で値を返さない", need, async () => {
  const r = await localRelay(40, { closed: true });
  try {
    const { usage, noticed, forget } = contract;
    assert.equal((await r.post(usage.request, false)).status, 401);
    assert.equal((await r.usage(null)).level, "blind");
    assert.equal((await r.usage(0)).level, "ok");
    assert.equal((await r.post({ action: "relayState" }, false)).status, 401);
    const { at, ...state } = await (await r.post({ action: "relayState" })).json();
    matches(state, { ok: true, intake: "closed", limit: 1000, build: null, level: "ok", month: new Date().toISOString().slice(0, 7), spent: 0 });
    assert.ok(Math.abs(Date.now() - at) < 60_000);
    matches(await gate(r), [503, "closed"]);
    for (const item of [noticed, forget]) assert.equal((await r.post(item.request)).status, 200);
    const marker = fresh();
    for (const body of [
      "{", {}, { action: "relayUsage" }, { ...usage.request, ticket: marker },
      ...[[], false, { ...usage.request.reading, at: 0 }, { month: "2026-13", spent: 1 }, { month: [], spent: 1 },
        ...[-1, 0.1, 2 ** 53, "1", null].map((spent) => ({ month: "2026-12", spent }))].map((reading) => ({ action: "relayUsage", reading })),
      { action: "relayState", reading: null }, { action: "relayState", owner: fresh() },
      { ...noticed.request, extra: true }, ...[0, "2026-13/warn/1", "2026-12/ok/1", "2026-12/warn", "2026-12/warn/0", "2026-12/warn/01",
        "2026-12/warn/1/1", "late/0/0", "blind/0/-1", "blind/0/9007199254740992", marker].map((event) => ({ action: "relayNoticed", event })),
      { ...forget.request, runner: true }, { action: "relayForget", owner: 1 }, { action: "relayForget", owner: "short" },
    ]) {
      const res = await r.post(body);
      assert.equal(res.status, 403);
      const text = await res.text();
      assert.ok(r.clean(text) && !text.includes(marker));
      matches(JSON.parse(text), contract.wrongShape.response);
    }
  } finally { await r.dispose(); }
});

test("halt は両方の札を拒否し、無通信のままでも端末60秒・PC300秒以内の目覚ましで終える", need, async () => {
  const r = await localRelay(40, { inspect: true });
  try {
    await r.usage(0);
    const { pc, args, mobile, pcLine, deviceLine } = await active(r);
    const room = await r.room("PC_ROOM", pc);
    const before = Date.now();
    assert.equal((await r.usage(3000)).level, "halt");
    for (const [action, data] of [["relayPc", args], ["relayDevice", mobile]])
      matches(await r.call(action, data), { ok: false, reason: "disabled" });
    const phone = end(deviceLine), computer = end(pcLine);
    const first = await room.expireNow();
    assert.ok(first > before && first <= before + 60_000);
    assert.equal(await phone, "expired");
    const last = await room.expireNow();
    assert.ok(last > first && last <= before + 300_000);
    assert.equal(await computer, "expired");
    assert.equal((await r.call("relayList")).list[0].online, false);
  } finally { await r.dispose(); }
});

test("短いPC札を使い、無通信でも実際の目覚ましで閉じる", need, async () => {
  const r = await localRelay(40, { inspect: true });
  try {
    await r.usage(0);
    const args = entry();
    assert.equal((await r.call("relayPc", args)).ok, true);
    const room = await r.room("PC_ROOM", args.pc);
    const line = await connect(r, "/pc/" + args.pc);
    const ticket = await room.sampleTicket(args.pc, 1500);
    await exchange(line, { t: "register", ticket, gen: 1, owner_seq: 1, devices: [] }, "registered");
    const closed = end(line);
    assert.equal((await r.usage(3000)).level, "halt");
    assert.equal(await closed, "expired");
    assert.equal((await r.call("relayList")).list[0].online, false);
  } finally { await r.dispose(); }
});

test("退会は本人とPCの保存・目覚ましを空にして切断。残った札は同じPCを登録し直しても通らない", need, async () => {
  const r = await localRelay(40, { inspect: true });
  try {
    await r.usage(0);
    const { pc, args, mobile, register, hello, pcLine, deviceLine } = await active(r);
    const owner = await r.room("OWNER_ROOM", r.owner);
    const room = await r.room("PC_ROOM", pc);
    const other = fresh(), old = entry();
    assert.equal((await r.call("relayPc", old)).ok, true);
    assert.equal((await r.call("relayRemove", { pc: old.pc })).ok, true);
    assert.equal((await r.call("relayPc", { ...old, binding: fresh() }, other)).ok, true);
    assert.ok((await owner.saved()).rows >= 2 && (await room.saved()).rows >= 2);
    const forget = async () => matches(await (await r.post({ action: "relayForget", owner: r.owner })).json(), { ok: true });
    const closed = Promise.all([end(pcLine), end(deviceLine)]);
    await forget();
    matches(await closed, ["revoked", "revoked"]);
    await forget();
    await assertEmpty(owner);
    await assertEmpty(room);
    matches((await r.call("relayList", {}, other)).list[0].pc, old.pc);
    assert.equal(await (await r.room("PC_ROOM", old.pc)).ownerOf() === other, true);
    async function stale() {
      for (const [path, message] of [["/pc/", register], ["/ws/", hello]]) {
        const line = await connect(r, path + pc);
        const done = end(line);
        line.send(JSON.stringify(message));
        assert.ok(["unknown_pc", "bad_ticket"].includes(await done));
      }
    }
    await stale();
    await assertEmpty(owner);
    await assertEmpty(room);
    const again = await active(r, { ...args, binding: fresh() }, mobile.publicKey);
    await stale();
    assert.equal((await r.call("relayList")).list[0].online, true);
    again.pcLine.close();
    again.deviceLine.close();
  } finally { await r.dispose(); }
});

test("接続元の表記ゆれと共通枠。IPv6 は先頭64ビットのみ", () => {
  for (const ip of [undefined, null, "", "invalid", "a::b::", "0.0.0.256", "01.2.3.4", "127.1", "1:2:3", "192.0.2.1,1.2.3.4"])
    matches(sourceKey(ip), "unknown");
  matches(sourceKey("2001:0DB8::1"), sourceKey("2001:db8:0:0:ff::"));
  assert.ok(sourceKey("2001:db8::1") !== sourceKey("2001:db8:0:1::"));
  assert.ok(sourceKey("192.0.2.1") !== sourceKey("192.0.2.2"));
});

test("同じ接続元の上限を超えた1本は受付枠を消費せず、部屋も起きない。別の接続元は通る", need, async () => {
  const r = await localRelay(60, { inspect: true });
  const most = r.plan.sourceRateLimit.limit;
  try {
    await r.usage(0);
    const meter = await r.room("ADMISSION", "intake");
    const path = "/pc/" + fresh();
    for (let i = 1; i <= most; i++) {
      const line = await connect(r, i % 2 ? path : path.replace("pc", "ws"), "2001:db8::" + i);
      const done = end(line);
      line.close();
      await done;
    }
    const count = await r.count("PcRoom");
    const blockedPc = fresh();
    const refused = await r.open("/ws/" + blockedPc, "2001:0DB8:0:0:ff::1");
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get("retry-after"), "60");
    matches(await refused.text(), "");
    assert.equal(await r.count("PcRoom"), count);
    assert.equal(await meter.starts(), most);
    await assertEmpty(await r.room("PC_ROOM", blockedPc));
    (await connect(r, "/pc/" + fresh(), "2001:db8:1::1")).close();
    assert.equal(await meter.starts(), most + 1);
  } finally { await r.dispose(); }
});

test("上限なしは503。全体の枠が埋まると別の接続元も Retry-After 付き429", need, async () => {
  const missing = await localRelay(40, { noRate: true });
  try {
    await missing.usage(0);
    matches(await gate(missing), [503, null], "故障を、受付を閉じていると答えた");
    assert.equal(await missing.count("PcRoom"), 0);
  } finally { await missing.dispose(); }
  const r = await localRelay();
  try {
    await r.usage(0);
    for (let i = 1; i <= 8; i++) (await connect(r, "/pc/" + fresh(), "192.0.2." + i)).close();
    const denied = await r.open("/ws/" + fresh(), "192.0.2.9");
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get("retry-after"), "10");
    assert.equal(denied.headers.get("x-uc-intake"), "open");
  } finally { await r.dispose(); }
});

test("値がそろっていない間は全部を断り、だれも受け付けていないことを印で答える", need, async () => {
  const r = await localRelay(40, { unset: true });
  try {
    matches(await gate(r), [503, "unset"]);
    for (const authorized of [true, false]) {
      const res = await r.post({ action: "relayState" }, authorized);
      assert.equal(res.status, 503);
      matches(await res.json(), { ok: false, reason: "retry", intake: "unset" });
    }
  } finally { await r.dispose(); }
});

test("管理の予期しない失敗は 503 と固定文だけ。札や秘密、本文、例外を返さない", need, async () => {
  const r = await localRelay(40, { inspect: true });
  try {
    await r.usage(0);
    const args = entry();
    const { ticket } = await r.call("relayPc", args);
    assert.equal(typeof ticket, "string");
    await (await r.room("ADMISSION", "intake")).failNext();
    const res = await r.post({ action: "relayPc", owner: r.owner, runner: false, remote: "control", ...args, ticket });
    const text = await res.text();
    assert.equal(res.status, 503);
    assert.ok(r.clean(text) && !text.includes(ticket) && !text.includes(r.owner) && !text.includes(args.pc));
    matches(JSON.parse(text), { ok: false, reason: "retry" });
    await (await r.room("ADMISSION", "intake")).failNext();
    matches(await gate(r), [503, null], "故障を、受付を閉じていると答えた");
  } finally { await r.dispose(); }
});

test("結合試験の入口はループバックで計測と接続だけを扱える", need, async () => {
  const r = await localRelay(40, { loopback: true });
  try {
    const res = await fetch(r.origin + "/manage", { method: "POST",
      headers: { authorization: "Bearer " + Buffer.alloc(32).toString("base64url") },
      body: JSON.stringify({ action: "relayUsage", reading: { month: new Date().toISOString().slice(0, 7), spent: 0 } }) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).level, "ok");
    assert.equal((await fetch(r.origin + "/dev/op")).status, 404);
    const ws = new WebSocket(r.origin.replace("http:", "ws:") + "/pc/" + fresh());
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error("接続できません"));
    });
    ws.close();
  } finally { await r.dispose(); }
});

test("一台の接続確認が失敗しても一覧を返す", async () => {
  const pcs = [fresh(), fresh()];
  const env = {
    OWNER_ROOM: { idFromName: String, get: () => ({ setPlan() {}, info: () => ({ pcs, usable: pcs, limit: 3 }), registeredDevices: () => [] }) },
    PC_ROOM: { idFromName: String, get: (pc) => ({ connected: async () => {
      if (pc === pcs[0]) throw new Error("試験");
      return true;
    } }) },
  };
  const result = await manage(env, { action: "relayList", owner: fresh(), runner: false, remote: "control" });
  matches(result.list.map((item) => item.online), [false, true]);
});
