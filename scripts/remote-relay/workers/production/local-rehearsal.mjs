// 外部の接続先も鍵も受け取らない。既存の運用構成を手元の workerd と SQLite だけで動かす。
// 実際のクラウドの休眠、性能、請求額を示す試験ではない。
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { fresh } from "./fixture.mjs";
import { exchange, fingerprint, localRelay } from "./local-fixture.mjs";

const mode = process.argv[2];
if (process.argv.length !== 3 || !["--small", "--local-300"].includes(mode) || !process.env.UC_WRANGLER) {
  console.error("STOP 手元の試験セットと --small または --local-300 が必要です。");
  process.exit(2);
}

async function eachBatch(rows, work) {
  for (let start = 0; start < rows.length; start += 8) {
    const results = await Promise.allSettled(rows.slice(start, start + 8).map(work));
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}

function closed(ws) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("終了待ち")), 5000);
    ws.addEventListener("close", (event) => {
      clearTimeout(timer);
      resolve(event.reason);
    }, { once: true });
  });
}

let phase = "prepare";
async function run(count) {
  const runStart = Date.now();
  const { usage, noticed, call, open, checkRooms, dispose } = await localRelay(count === 3 ? 8 : 600);
  const sockets = new Set();
  let peak = 0;
  async function census(expected) {
    const rooms = await checkRooms(expected);
    console.log("OK", phase, "sockets", sockets.size, "rooms", rooms, "PC", expected, "owner", expected, "admission 1");
  }
  const apply = async (spent) => assert.equal((await usage(spent)).ok, true);
  let source = 0;
  const pcs = Array.from({ length: count }, () => {
    const publicKey = fresh();
    return { args: { pc: fingerprint(publicKey), publicKey, binding: fresh() }, owner: fresh(), devices: [], gen: 0 };
  });
  const first = pcs[0];
  const mobile = { pc: first.args.pc, publicKey: fresh(), access: "view" };
  async function connect(path) {
    assert.ok(sockets.size < 300, "同時接続の上限");
    // 多数の PC が別の接続元から来る場合。先頭64ビットを分けて試す。
    const res = await open(path, "2001:db8:" + (++source).toString(16) + "::1");
    assert.equal(res.status, 101);
    const ws = res.webSocket;
    sockets.add(ws);
    peak = Math.max(peak, sockets.size);
    ws.addEventListener("close", () => sockets.delete(ws), { once: true });
    ws.accept();
    return ws;
  }
  async function ticket(row) {
    const issued = await call("relayPc", row.args, row.owner);
    assert.equal(issued.ok, true);
    return issued.ticket;
  }
  async function register(row) {
    const gen = ++row.gen;
    const value = await ticket(row);
    if (row === first && gen === 1) {
      const result = await call("relayEnroll", mobile, first.owner);
      assert.equal(result.ok, true);
      row.devices = [result.device];
    }
    row.line = await connect("/pc/" + row.args.pc);
    await exchange(row.line, { t: "register", ticket: value, gen, owner_seq: row === first && gen > 1 ? 1 : 0,
      devices: row.devices }, "registered");
  }
  async function close(ws) {
    const ending = closed(ws);
    ws.close();
    await ending;
  }
  async function renew(row) {
    const reply = await exchange(row.line, { t: "ticket", ticket: await ticket(row) }, "ticket");
    assert.equal(reply.ok, true);
  }
  async function listen() {
    const issued = await call("relayDevice", mobile, first.owner);
    assert.equal(issued.ok, true);
    const line = await connect("/ws/" + first.args.pc);
    const hello = await exchange(line, { t: "hello", connId: "sample", ticket: issued.ticket }, "hello");
    assert.equal(hello.ok, true);
    return line;
  }
  try {
    phase = "closed";
    assert.equal((await open("/pc/" + first.args.pc)).status, 429);
    await apply(0);
    phase = "pilot";
    const pilot = pcs.slice(0, 3);
    await eachBatch(pilot, register);
    const sample = await listen();
    assert.equal(sockets.size, 4);
    await census(3);
    await close(sample);
    await eachBatch(pilot, ({ line }) => close(line));
    assert.equal(sockets.size, 0);
    phase = "idle";
    await eachBatch(pcs, register);
    assert.equal(sockets.size, count);
    await census(count);
    // 次の入場窓まで待つ。同じ所有者とPCを使い、予行や再接続で部屋を増やさない。
    await wait(11000);
    phase = "renew";
    await eachBatch(pcs, renew);
    phase = "close";
    await eachBatch(pcs, ({ line }) => close(line));
    assert.equal(sockets.size, 0);
    phase = "offline";
    const offline = await call("relayDevice", mobile, first.owner);
    assert.equal(offline.ok, false);
    assert.equal(offline.reason, "offline");
    phase = "reconnect";
    await eachBatch(pcs, register);
    assert.equal(sockets.size, count);
    await census(count);
    const last = pcs.at(-1);
    await close(last.line);
    const device = await listen();
    assert.equal(sockets.size, count);
    phase = "replace";
    await census(count);
    if (count === 300) {
      // 端末の札を更新せず、無通信のまま目覚ましで閉じることを確認。
      let received = 0;
      device.addEventListener("message", () => { received++; });
      const ending = new Promise((resolve) => device.addEventListener("close", (event) => resolve(event.reason), { once: true }));
      await wait(61000);
      assert.equal(await Promise.race([ending, wait(4000).then(() => "timeout")]), "expired");
      assert.equal(received, 0);
      console.log("OK 61 seconds idle, expiry closed without delivery, no data received");
    } else {
      const ending = closed(device);
      device.close();
      await ending;
      await wait(100);
    }
    assert.equal(sockets.size, count - 1);
    await register(last);
    assert.equal(sockets.size, count);
    await census(count);
    assert.equal(peak, Math.max(4, count));
    console.log("OK peak sockets", peak, "expiry slot reused");
    phase = "warn-stop";
    await apply(800);
    const notice = (await usage(null)).notice;
    assert.equal(notice.level, "warn");
    assert.equal((await noticed(notice.event)).ok, true);
    assert.equal((await usage(null)).notice, null);
    await apply(1000);
    assert.equal((await usage(null)).notice.level, "stop");
    assert.equal((await open("/pc/" + first.args.pc)).status, 429);
    assert.equal((await open("/ws/" + first.args.pc)).status, 429);
    await eachBatch(pcs, renew);
    phase = "clear";
    assert.equal((await call("relayClear", { pc: first.args.pc }, first.owner)).ok, true);
    assert.equal((await call("relayDevice", mobile, first.owner)).ok, false);
    await census(count);
    console.log("OK warning, stop, new connections blocked, existing renewals", count, "revoked 1");
  } finally {
    try {
      for (const ws of sockets) if (ws.readyState === 1) ws.close();
    } finally {
      await dispose();
    }
  }
  console.log("OK disposed; outgoing requests 0; elapsed ms", Date.now() - runStart);
}

try {
  await run(mode === "--small" ? 3 : 300);
} catch (error) {
  // 管理応答、識別子や鍵は出力しない。失敗した段階とソースの行だけを返す。
  const where = /local-rehearsal\.mjs:(\d+)/.exec(error?.stack ?? "");
  console.error("STOP local-only", phase, "line", where?.[1] ?? "-");
  process.exitCode = 1;
}
