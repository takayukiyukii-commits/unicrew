// 手元の workerd 内でサービスバインディングと SQLite の部屋まで接続する。外部の署名・配置・通知は行わない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { fresh } from "./fixture.mjs";
import { exchange, fingerprint, localRelay } from "./local-fixture.mjs";
import { trustFrom, verifyTicket } from "../../ticket.mjs";

const need = process.env.UC_WRANGLER ? {} : { skip: "判定不能：手元の wrangler が未指定" };

test("運用構成の手元通し。非公開の署名、計測、接続、予算での新規停止、既存更新、取り消し", need, async () => {
  const { plan, usage, noticed, call, open, dispatch, dispose } = await localRelay();
  let pcLine, deviceLine;
  try {
    const publicKey = fresh();
    const pc = fingerprint(publicKey);
    const pcArgs = { binding: fresh(), pc, publicKey };
    const mobile = { pc, publicKey: fresh(), access: "view" };
    assert.equal((await dispatch("/dev/op")).status, 404);
    assert.equal((await dispatch("/operations")).status, 404);
    assert.equal((await open("/pc/" + pc)).status, 429);
    assert.equal((await call("relayPc", pcArgs)).ok, false);
    assert.equal((await usage(200)).level, "ok");
    const first = await call("relayPc", pcArgs);
    assert.equal(first.ok, true);
    assert.equal(verifyTicket(trustFrom(first.jwks), first.ticket, { now: Date.now(), relay: plan.relayId, gen: 0 }).ok, true);
    const registered = await call("relayEnroll", mobile);
    assert.equal(registered.ok, true);
    const pcReply = await open("/pc/" + pc);
    assert.equal(pcReply.status, 101);
    pcLine = pcReply.webSocket;
    pcLine.accept();
    await exchange(pcLine, { t: "register", ticket: first.ticket, gen: 4, owner_seq: 2,
      devices: [registered.device] }, "registered");
    const issued = await call("relayDevice", mobile);
    assert.equal(issued.ok, true);
    const reply = await open("/ws/" + pc);
    assert.equal(reply.status, 101);
    deviceLine = reply.webSocket;
    deviceLine.accept();
    assert.equal((await exchange(deviceLine, { t: "hello", connId: "local", ticket: issued.ticket }, "hello")).ok, true);
    const alert = (await usage(1000)).notice;
    assert.equal(alert.level, "stop");
    assert.equal((await noticed(alert.event)).ok, true);
    assert.equal((await usage(null)).notice, null);
    assert.equal((await open("/ws/" + pc)).status, 429);
    assert.equal((await open("/pc/" + pc)).status, 429);
    assert.equal((await call("relayEnroll", { ...mobile, publicKey: fresh() })).ok, false);
    const pcRenewal = await call("relayPc", pcArgs);
    assert.equal(pcRenewal.ok, true);
    assert.equal((await exchange(pcLine, { t: "ticket", ticket: pcRenewal.ticket }, "ticket")).ok, true);
    const renewal = await call("relayDevice", mobile);
    assert.equal(renewal.ok, true);
    assert.equal((await exchange(deviceLine, { t: "ticket", ticket: renewal.ticket }, "ticket")).ok, true);
    // 更新後に同じ線で両方向へ運べるところまで見る。失敗しても中身は表示しない。
    const up = fresh(), down = fresh();
    const sent = await exchange(deviceLine, { t: "data", d: up }, "data", pcLine);
    assert.ok(sent.conn === "local" && sent.d === up);
    const received = await exchange(pcLine, { t: "data", conn: "local", d: down }, "data", deviceLine);
    assert.ok(received.d === down);
    assert.equal((await call("relayClear", { pc })).ok, true);
    assert.equal((await call("relayDevice", mobile)).ok, false);
    assert.equal((await call("relayRemove", { pc })).ok, true);
  } finally {
    for (const line of [deviceLine, pcLine]) if (line?.readyState === 1) line.close();
    await dispose();
  }
});
