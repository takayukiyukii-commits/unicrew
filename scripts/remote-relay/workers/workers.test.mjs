// Workers＋Durable Objects の形の中継にしかない物の試験（手元の wrangler dev。127.0.0.1 だけ・費用 0・値はすべて合成）。
//   UC_WRANGLER=<wrangler の bin/wrangler.js の道> node --test scripts/remote-relay/workers/workers.test.mjs
// どちらの中継にも掛ける試験は ../relay.test.mjs（UC_RELAY_BACKEND=workers）。ここで確かめるのは：
// 何も足さない素の形で開いている物・だれも話していない間に部屋がメモリから降りたあとの復帰・起動し直し・
// 本人の部屋（台数・区分・PC を外す・使う PC を選ぶ）・押し出しのやり直しと順番・閉じた線の後片付け
// 外に置いた中継を相手にする道具（remote.mjs）は、手元の偽の相手（置く役 fake）で確かめる。外へはつながない
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CLOCK_SLACK_MS, freePort, makeKit, sealed, spawnServer } from "../testkit.mjs";
import { issueWith } from "../ticket.mjs";
import { startWorkers } from "./driver.mjs";
import { quietMs, refusedStatus, settleDoor, startRemote } from "./remote.mjs";

// wrangler が無ければ、合格ではなく「判定不能」にする
const need = process.env.UC_WRANGLER ? {} : { skip: "判定不能：UC_WRANGLER（wrangler の bin/wrangler.js の道）が無い" };
const { open, pcOf, deviceOf, ownerMsg, settle } = makeKit({ slow: 5 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HERE = dirname(fileURLToPath(import.meta.url));
/** 合成の鍵で署名した札（中継の信頼の一覧に無い鍵） */
const forged = (claims) => issueWith(generateKeyPairSync("ed25519").privateKey, "kid-x", { relay: "relay-0", gen: 0, exp: Date.now() + 60_000, ...claims });

test("何も足さない素の形：線の振り分けのほかは開かない。鍵が無いので、どの札も通らない", need, async () => {
  const relay = await startWorkers({ control: false, keys: false });
  const at = (path, init = {}) => fetch(`http://127.0.0.1:${relay.port}${path}`, { redirect: "manual", ...init });
  try {
    // 試験の操作・偽の管理の口は無い（合い言葉らしいものを付けても）
    const body = { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json" }, body: '{"op":"ping"}' };
    assert.equal((await at("/dev/op", body)).status, 404);
    assert.equal((await at("/hub/jwks")).status, 404);
    assert.equal((await at("/hub/pc-ticket?pc=pc-1", { headers: { authorization: "Bearer x" } })).status, 404);
    // 合い言葉が設定に無いことを突く値でも同じ
    assert.equal((await at("/dev/op", { ...body, headers: { ...body.headers, authorization: "Bearer undefined" } })).status, 404);
    assert.equal((await at("/hub/pc-ticket?pc=pc-1", { headers: { authorization: "Bearer undefined" } })).status, 404);
    // wrangler が手元で足す「保存場所をのぞく口」「通信の控えを読む口」も無い（鍵の部屋の中を読ませない）
    for (const path of ["/cdn-cgi/local/explorer/api", "/cdn-cgi/local/explorer/api/workers/durable_objects/namespaces", "/cdn-cgi/local/explorer/api/local/observability/query"]) {
      const r = await at(path);
      assert.equal(r.status, 404, path);
    }
    // wrangler が、接続元の情報（地域・郵便番号・緯度経度の入った cf.json）を外から取り寄せていない。作業用のファイルをリポジトリの中に作っていない
    const stray = filesUnder(relay.persist).filter((f) => /cf\.json$/i.test(f));
    assert.deepEqual(stray, [], "接続元の情報の控えがある");
    assert.ok(existsSync(join(relay.project, "wrangler.json")), "wrangler の作業の場所が、状態のフォルダの中に無い");
    assert.ok(!existsSync(join(HERE, ".wrangler")), "リポジトリの中に wrangler の作業用のフォルダがある");
    // 線でない呼び出しは受けない
    assert.equal((await at("/ws/pc-1")).status, 426);
    assert.equal((await at("/pc/pc-1", { method: "POST" })).status, 426);
    assert.equal((await at("/")).status, 404);
    // 線は受けるが、札が通らない：PC は名乗れず、端末は入れない
    const p = await open(relay.port, "/pc/pc-1");
    p.send({ t: "register", ticket: forged({ pc: "pc-1", device: "-", role: "pc" }), gen: 0, devices: ["dev-a"] });
    assert.equal((await p.whenClosed()).why, "bad_ticket");
    const d = await open(relay.port, "/ws/pc-1");
    d.send({ t: "hello", connId: "c-1", ticket: forged({ pc: "pc-1", device: "dev-a" }) });
    assert.deepEqual(await d.next((m) => m.t === "hello"), { t: "hello", ok: false, why: "unknown_pc" });
  } finally {
    await relay.close();
  }
});

test("試験の操作の口は合い言葉が合うときだけ。鍵を作らせなければ、信頼の一覧は空で、札は1枚も出ない", need, async () => {
  const relay = await startWorkers({ keys: false, hubHttp: true, hubToken: "synthetic-token" });
  const at = (path, init = {}) => fetch(`http://127.0.0.1:${relay.port}${path}`, { redirect: "manual", ...init });
  try {
    const post = (headers) => at("/dev/op", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: '{"op":"ping"}' });
    assert.equal((await post({})).status, 401);
    assert.equal((await post({ authorization: "Bearer wrong" })).status, 401);
    assert.equal(await relay.op({ op: "ping" }), true);
    assert.equal((await at("/dev/other", { method: "POST", headers: { authorization: "Bearer wrong" } })).status, 401);
    assert.deepEqual(await relay.hub.jwks(), { keys: [] });
    assert.equal(await relay.pcTicket({ pc: "pc-1" }), null);
    assert.equal(await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }), null);
    // 偽の管理の口も、鍵が無ければ札を出せない
    const auth = { headers: { authorization: "Bearer synthetic-token" } };
    assert.equal((await at("/hub/pc-ticket?pc=pc-1", auth)).status, 503);
    assert.equal((await at("/hub/device-ticket?pc=pc-1&device=dev-a", auth)).status, 503);
    assert.deepEqual(await (await at("/hub/jwks")).json(), { keys: [] });
    // 合成の鍵で作った札では、登録済みの PC でも名乗れない
    const p = await open(relay.port, "/pc/pc-1");
    p.send({ t: "register", ticket: forged({ pc: "pc-1", device: "-", role: "pc" }), gen: 0, devices: [] });
    assert.equal((await p.whenClosed()).why, "bad_ticket");
  } finally {
    await relay.close();
  }
});

/** 札の中身（署名は見ない。中身の形を確かめるだけ） */
const claimsOf = (ticket) => JSON.parse(Buffer.from(ticket.split(".")[1], "base64url").toString("utf8"));

test("管理の代わりの口（外に置いて試すときの置き方）：時計・何でも札・形のまま渡す・わざと失敗は、合い言葉が合っていても受けない。札は登録済みの PC にだけ、この中継・いまの世代・上限までの期限で出る", need, async () => {
  // 時計を止めて始めることはできない（起こす前に断る）
  await assert.rejects(startWorkers({ control: "admin", now: Date.now() }), /時計を止められない/);
  const relay = await startWorkers({ control: "admin", maxTtlMs: 90_000 });
  const at = (path, init = {}) => fetch(`http://127.0.0.1:${relay.port}${path}`, { redirect: "manual", ...init });
  try {
    assert.equal(relay.control, "admin");
    // 合い言葉が無い・違うときは断る
    const post = (headers, body = '{"op":"ping"}') => at("/dev/op", { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
    assert.equal((await post({})).status, 401);
    assert.equal((await post({ authorization: "Bearer wrong" })).status, 401);
    assert.equal((await post({ authorization: "Bearer undefined" })).status, 401);
    assert.equal(await relay.op({ op: "ping" }), true);
    // 試験だけの操作は、合い言葉が合っていても受けない（知らない操作・形の違う頼みも同じ）
    const closed = [
      { op: "clock", now: 1 },
      { op: "failPush", n: 1 },
      { op: "ticket", role: "pc", pc: "pc-1", ttl: 60_000 },
      { op: "ticket", pc: "pc-1", device: "dev-a", ttl: 60_000, gen: 0 },
      { op: "raw", pc: "pc-1", message: { t: "revoke", seq: 1, device: null } },
      { op: "signed", pc: "pc-1", message: { t: "revoke", device: null } },
      { op: "nope" },
      {},
      null,
    ];
    for (const m of closed) await assert.rejects(relay.op(m), /この置き方では受けない操作/, JSON.stringify(m));
    await assert.rejects(relay.ownerRaw({ pc: "pc-1", message: { t: "revoke", seq: 1, device: null } }), /この置き方では受けない操作/);
    await assert.rejects(relay.ownerSigned({ pc: "pc-1", message: { t: "revoke", device: null } }), /この置き方では受けない操作/);
    await assert.rejects(relay.advance(1000), /時計を止めて始めていない/);
    // 止める操作を受けていないので、部屋の時計は本物のまま
    assert.ok(Math.abs((await relay.room("pc-1")).now - Date.now()) < 10_000, "部屋の時計が本物の時刻でない");
    // 形の違う番号では、部屋を作らせない
    await assert.rejects(relay.op({ op: "room", pc: "../x" }), /PC の番号の形が違う/);
    await assert.rejects(relay.op({ op: "ownerOf", pc: 7 }), /PC の番号の形が違う/);
    await assert.rejects(relay.op({ op: "owner", owner: "o-dev", call: "addPc", args: { pc: "bad id" } }), /PC の番号の形が違う/);
    await assert.rejects(relay.op({ op: "owner", owner: "o-dev", call: "choosePcs", args: { pcs: ["pc-1", "bad id"] } }), /PC の番号の形が違う/);
    // だれも登録していない PC の札は出ない
    await assert.rejects(relay.op({ op: "pcTicket", pc: "pc-9" }), /登録していない PC/);
    await assert.rejects(relay.op({ op: "deviceTicket", pc: "pc-9", device: "dev-a" }), /登録していない PC/);
    // 登録した PC でも、中継・世代・期限切れは選べない
    await relay.registerPc("pc-1");
    await assert.rejects(relay.deviceTicket({ pc: "pc-1", device: "dev-a", gen: 0 }), /この置き方では受けない操作/);
    await assert.rejects(relay.deviceTicket({ pc: "pc-1", device: "dev-a", relay: "relay-9" }), /この置き方では受けない操作/);
    await assert.rejects(relay.deviceTicket({ pc: "pc-1", device: "dev-a", ttl: -1 }), /期限の長さは正の数/);
    await assert.rejects(relay.deviceTicket({ pc: "pc-1", device: "bad id" }), /端末の番号の形が違う/);
    await assert.rejects(relay.pcTicket({ pc: "pc-1", ttl: 0 }), /期限の長さは正の数/);
    // 登録した PC には出る。頼んだ長さが上限より長くても、期限は上限（90 秒）まで
    const before = Date.now();
    const pt = claimsOf(await relay.pcTicket({ pc: "pc-1", ttl: 60 * 60_000 }));
    assert.deepEqual([pt.pc, pt.relay, pt.role, pt.device, pt.gen], ["pc-1", "relay-0", "pc", "-", 0]);
    assert.ok(pt.exp > before + 60_000 && pt.exp <= Date.now() + 90_000 + CLOCK_SLACK_MS, `PC の札の期限が上限に合っていない（いまから ${pt.exp - before} ms）`);
    // ふつうの通し：PC が名乗れて、端末がつながる。札は、その PC のいまの世代で出る
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    pc.send({ t: "devices", gen: 3, devices: ["dev-a", "dev-b"] });
    await settle();
    const dt = await relay.deviceTicket({ pc: "pc-1", device: "dev-a" });
    const dc = claimsOf(dt);
    assert.deepEqual([dc.pc, dc.relay, dc.device, dc.gen], ["pc-1", "relay-0", "dev-a", 3]);
    assert.ok(dc.exp > Date.now() + 30_000 && dc.exp <= Date.now() + 60_000 + CLOCK_SLACK_MS, "端末が求めた 60 秒を確認");
    // deviceTicket は長さを補うので、管理の口の既定値は直接、長さを省いて確かめる。
    const requested = Date.now();
    const implicit = claimsOf(await relay.op({ op: "deviceTicket", pc: "pc-1", device: "dev-a" }));
    assert.ok(implicit.exp >= requested + 60_000 - CLOCK_SLACK_MS && implicit.exp <= Date.now() + 60_000 + CLOCK_SLACK_MS, "長さを省いた端末の札は既定の 60 秒");
    const { d, hello } = await deviceOf(relay, "c-1", dt);
    assert.equal(hello.ok, true);
    assert.equal((await pc.next((m) => m.t === "open")).conn, "c-1");
    // 管理の仕事（部屋の数を見る・取り消す・鍵を掛け替える）は使える
    const room = await relay.room("pc-1");
    assert.deepEqual([room.conns, room.lines], [1, 2]);
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1", device: "dev-a" }), { seq: 1, delivered: true });
    assert.equal((await d.whenClosed()).why, "revoked");
    assert.deepEqual(await ownerMsg(relay, "pc-1", await pc.next((m) => m.t === "revoke")), { t: "revoke", seq: 1, device: "dev-a" });
    const kid = await relay.hub.rotate.currentKid();
    const next = await relay.hub.rotate.prepare();
    assert.deepEqual((await relay.hub.jwks()).keys.map((k) => k.kid).sort(), [kid, next].sort());
    assert.equal(await relay.hub.rotate.currentKid(), kid, "載せただけで、署名に使う鍵が替わった");
    // 偽の札（別の鍵で署名）は、この置き方でも通らない
    assert.equal((await deviceOf(relay, "c-forged", await relay.forgedTicket({ pc: "pc-1", device: "dev-b" }))).hello.why, "bad_ticket");
  } finally {
    await relay.close();
  }
});

test("外に置いた直後の待ち方：入口の返事が揺れているあいだは使い始めず、続けて通ってから進む。断られることの確かめは、置いた物まで届かなかった返事を数えない", async () => {
  // 決めた順に状態を返す、偽の入口（最後の値をくり返す）。どこへもつながない
  const door = (list) => {
    let calls = 0;
    const knock = async () => list[Math.min(calls++, list.length - 1)];
    return { knock, calls: () => calls };
  };
  const soon = () => Date.now() + 5000;
  // 揺れ：通る → 届かない → 通る → 通る → つながらない → 続けて 5 回通る。途切れは 2 回・通らなかったのは 2 回で、5 回続くまで進まない
  const a = door([200, 404, 200, 200, 0, 200, 200, 200, 200, 200]);
  const sa = await settleDoor(a.knock, { need: 5, until: soon(), pause: 1 });
  assert.deepEqual([sa.flips, sa.misses, a.calls()], [2, 2, 10]);
  // 最初から揺れなければ、ちょうど決めた回数で進む
  const b = door([200]);
  assert.deepEqual([(await settleDoor(b.knock, { need: 3, until: soon(), pause: 1 })).flips, b.calls()], [0, 3]);
  // 回数だけでは進まない：決めた長さ（quiet）のあいだ、1 回も外れないことも要る。回数は足りていても、その長さがたつまで叩き続ける
  const q = door([200]);
  // 実時間で 6 回目の前に 100 ms 経つと、外れた応答を一度も試せない。手元の待ち時間だけを進める。
  let time = 0;
  const timer = { now: () => time, wait: async (ms) => { time += ms; }, until: 1000, pause: 10 };
  const sq = await settleDoor(q.knock, { ...timer, need: 2, quiet: 120 });
  assert.deepEqual([time, q.calls()], [120, 13]);
  assert.deepEqual([sq.flips, sq.misses], [0, 0]);
  // しずかな時間の途中で 1 回でも外れたら、時間も最初から数え直す（外れた時から、決めた長さだけ待つ）
  let late = 0;
  let n = 0;
  const flaky = async () => {
    n += 1;
    if (n !== 6) return 200;
    late = time;
    return 404;
  };
  const sf = await settleDoor(flaky, { ...timer, need: 2, quiet: 100 });
  assert.deepEqual([late, time - late, n], [170, 110, 17]);
  assert.deepEqual([sf.flips, sf.misses], [1, 1]);
  // しずかな時間の長さ：渡さなければ 20 秒。数でない・負の値は、黙って既定にしない
  assert.deepEqual([quietMs(undefined), quietMs(""), quietMs("0"), quietMs("1500")], [20_000, 20_000, 0, 1500]);
  for (const bad of ["x", "-1", "NaN", "Infinity"]) assert.throws(() => quietMs(bad), /UC_REMOTE_QUIET_MS/, bad);
  // 揺れたまま・1 回も通らないままなら、時間で誤りにする（使い始めない）
  await assert.rejects(settleDoor(door([200, 404]).knock, { need: 2, until: Date.now() + 40, pause: 5 }), /落ち着かない/);
  await assert.rejects(settleDoor(door([503]).knock, { need: 1, until: Date.now() + 40, pause: 5 }), /落ち着かない/);
  // 断られることの確かめ：届かなかった返事（404・つながらない・503）はやり直し、401 で終わる
  const c = door([404, 0, 503, 401]);
  assert.deepEqual([await refusedStatus(c.knock, { wait: 5000, pause: 1 }), c.calls()], [401, 4]);
  // 通った返事が出たら、やり直さずにその状態を返す（呼び手が「置き方が違う」にする）
  const d = door([404, 200, 401]);
  assert.deepEqual([await refusedStatus(d.knock, { wait: 5000, pause: 1 }), d.calls()], [200, 2]);
  // 401 が出ないままなら、時間で最後の状態を返す（401 に作り変えない）
  assert.equal(await refusedStatus(door([404]).knock, { wait: 30, pause: 5 }), 404);
});

test("外に置いた中継を相手にする道具（remote）：手元の偽の相手で、置く→毒味→管理の口だけで通し→消す。使えない頼みは置く前に断り、決まりの外の行き先は、置いた物を消してから断る", need, async () => {
  const saved = { provider: process.env.UC_REMOTE_PROVIDER, origin: process.env.UC_TEST_ORIGIN };
  const dir = mkdtempSync(join(tmpdir(), "uc-remote-test-"));
  try {
    // 置く役が無い・道が相対なら、始めない
    delete process.env.UC_REMOTE_PROVIDER;
    await assert.rejects(startRemote(), /UC_REMOTE_PROVIDER/);
    process.env.UC_REMOTE_PROVIDER = "relative/provider.mjs";
    await assert.rejects(startRemote(), /絶対の道/);
    // 呼ばれたことを書き残すだけの置く役（何も起こさない・どこへもつながない）。返す行き先は、試験が決める
    const marker = join(dir, "called.txt");
    const spy = join(dir, "spy.mjs");
    writeFileSync(
      spy,
      `import { appendFileSync } from "node:fs";\nconst note = (w) => appendFileSync(${JSON.stringify(marker)}, w + "\\n");\n` +
        `export async function up(spec) { note("up " + Object.keys(spec.vars).sort().join(",") + " | " + Object.keys(spec.secrets).join(",")); return { origin: process.env.UC_TEST_ORIGIN, close: async () => note("close") }; }\n`,
    );
    process.env.UC_REMOTE_PROVIDER = spy;
    // この相手では使えない頼みは、置く前に断る（置く役は呼ばれない）
    for (const o of [{ now: Date.now() }, { persist: dir }, { pageDir: dir }, { hubHttp: true }, { hubToken: "x" }, { port: 8787 }]) await assert.rejects(startRemote(o), /外に置いた中継では使えない/, JSON.stringify(o));
    assert.ok(!existsSync(marker), "断るはずの頼みで、置く役が呼ばれた");
    // 決まりの外の行き先を返されたら、つながずに、置いた物を消させてから断る。合い言葉は秘密として渡し、vars には入れない
    const outside = ["http://relay.example.workers.dev", "https://example.com", "https://workers.dev", "https://a.workers.dev:8443", "https://a.workers.dev.evil.test", "https://user@a.workers.dev", "https://a.workers.dev/x", "https://127.0.0.1", "http://127.0.0.1:8787", "https://localhost:8787", "nope"];
    for (const origin of outside) {
      rmSync(marker, { force: true });
      process.env.UC_TEST_ORIGIN = origin;
      await assert.rejects(startRemote({ maxTtlMs: 90_000 }), /入口/, origin);
      assert.equal(readFileSync(marker, "utf8"), "up DEV_CONTROL,DEV_KEYS,MAX_TTL_MS,RELAY_ID | DEV_TOKEN\nclose\n", `${origin}：置いた物を消していない・渡した値が違う`);
    }
    // 起動も片付けも失敗したときは、配置が残りうると分かる固定文だけ。例外の原因にも詳細を残さない。
    const broken = join(dir, "cleanup-error.mjs");
    writeFileSync(broken, 'export async function up() { return { origin: "invalid", close: async () => { throw new Error("private detail") } }; }');
    process.env.UC_REMOTE_PROVIDER = broken;
    await assert.rejects(startRemote(), (e) =>
      e.message === "中継の起動と片付けの両方に失敗した。配置の残りを確認してください" && e.cause === undefined);
    // 手元の偽の相手：外に置くときと同じ置き方で起きる。置いた直後の毒味の結果が残る
    process.env.UC_REMOTE_PROVIDER = "fake";
    const relay = await startRemote({ maxTtlMs: 90_000 });
    const { port } = relay;
    const { persist } = relay.local;
    try {
      assert.deepEqual([relay.backend, relay.provider, relay.control, relay.secure, relay.host], ["remote", "fake", "admin", false, "127.0.0.1"]);
      assert.equal(relay.wsBase, `ws://127.0.0.1:${relay.port}`);
      assert.deepEqual(relay.refused, { none: 401, wrong: 401, closed: ["clock", "failPush", "ticket", "raw", "signed"] });
      // 入口が落ち着くのを待った跡が残る（手元の相手は揺れない）
      assert.deepEqual([relay.settled.flips, relay.settled.misses], [0, 0]);
      assert.ok(Number.isFinite(relay.settled.ms) && relay.settled.ms >= 0);
      // 時計・形のまま渡す操作は無い
      await assert.rejects(relay.advance(1000), /時計を止めて始めていない/);
      await assert.rejects(relay.ownerRaw({ pc: "pc-1", message: { t: "revoke", seq: 1, device: null } }), /この置き方では受けない操作/);
      // 管理の口だけで通し：登録 → PC が名乗る → 端末がつながる → 中身を両向きに運ぶ → 取り消しで閉じる
      const pc = await pcOf(relay, "pc-1", ["dev-a"]);
      const pt = claimsOf(await relay.pcTicket({ pc: "pc-1", ttl: 60 * 60_000 }));
      assert.ok(pt.exp <= Date.now() + 90_000 + CLOCK_SLACK_MS, `PC の札の期限が、置くときに渡した上限（90 秒）を超えている（いまから ${pt.exp - Date.now()} ms）`);
      const { d, hello } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
      assert.equal(hello.ok, true);
      assert.equal((await pc.next((m) => m.t === "open")).conn, "c-1");
      const up = sealed(200);
      d.send({ t: "data", d: up });
      assert.deepEqual(await pc.next((m) => m.t === "data"), { t: "data", conn: "c-1", d: up });
      const down = sealed(300);
      pc.send({ t: "data", conn: "c-1", d: down });
      assert.deepEqual(await d.next((m) => m.t === "data"), { t: "data", d: down });
      assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1", device: "dev-a" }), { seq: 1, delivered: true });
      assert.equal((await d.whenClosed()).why, "revoked");
      // 画面に出た文字に、札・中身が無い
      const shown = relay.local.output();
      assert.ok(!shown.includes(up) && !shown.includes(down), "wrangler の画面に、運んだ中身が出ている");
    } finally {
      await relay.close();
    }
    // 消したあと：起こした wrangler は残らず、作った一時フォルダも無い。2回呼んでも同じ
    await relay.close();
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`), undefined, `起こした wrangler が残っている（口 ${port}）`);
    assert.ok(!existsSync(persist), "一時フォルダが残っている");
  } finally {
    for (const [k, v] of [["UC_REMOTE_PROVIDER", saved.provider], ["UC_TEST_ORIGIN", saved.origin]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("だれも話していない間に部屋がメモリから降りても、起きたときに元どおり（PC の線・端末の線・世代・許した端末・札の期限）", need, async (t) => {
  const relay = await startWorkers({ now: Date.now() });
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    pc.send({ t: "devices", gen: 2, devices: ["dev-a", "dev-b"] });
    await settle();
    const { d } = await deviceOf(relay, "c-a", await relay.deviceTicket({ pc: "pc-1", device: "dev-a", ttl: 60_000 }));
    await pc.next((m) => m.t === "open");
    const oldGen = await relay.deviceTicket({ pc: "pc-1", device: "dev-b", gen: 1 });
    const before = await relay.room("pc-1");
    assert.deepEqual([before.conns, before.sockets, before.lines], [1, 2, 2]);
    // PC の札だけを更新しても、保存した部屋の行は書き直さない。期限を短くした結果も復帰後に使う。
    assert.ok(before.roomWrites > 0);
    for (const ttl of [120_000, 180_000, 90_000]) {
      pc.send({ t: "ticket", ticket: await relay.pcTicket({ pc: "pc-1", ttl }) });
      assert.equal((await pc.next((m) => m.t === "ticket")).ok, true);
    }
    assert.equal((await relay.room("pc-1")).roomWrites, before.roomWrites, "札の更新で部屋の行を書き直した");
    // だれも話さずに待つ（部屋の中を見に行くと起きてしまうので、見に行かない）
    await sleep(16_000);
    const up = sealed(40);
    d.send({ t: "data", d: up });
    assert.deepEqual(await pc.next((m) => m.t === "data"), { t: "data", conn: "c-a", d: up }, "起きたあと、端末からの中身が PC へ渡らない");
    const after = await relay.room("pc-1");
    if (after.woke === before.woke) return t.skip("判定不能：待っている間に部屋がメモリから降りなかった（復帰を確かめられない）");
    assert.deepEqual([after.conns, after.sockets, after.lines], [1, 2, 2]);
    const down = sealed(41);
    pc.send({ t: "data", conn: "c-a", d: down });
    assert.deepEqual(await d.next((m) => m.t === "data"), { t: "data", d: down });
    // 世代と、許した端末が残っている
    assert.equal((await deviceOf(relay, "c-old", oldGen)).hello.why, "old_gen");
    assert.equal((await deviceOf(relay, "c-z", await relay.deviceTicket({ pc: "pc-1", device: "dev-z" }))).hello.why, "revoked");
    const { d: b, hello } = await deviceOf(relay, "c-b", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }));
    assert.equal(hello.ok, true);
    assert.equal((await pc.next((m) => m.t === "open")).conn, "c-b");
    // 本人の部屋の取り消しも届く
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1", device: "dev-b" }), { seq: 1, delivered: true });
    assert.equal((await b.whenClosed()).why, "revoked");
    assert.deepEqual(await ownerMsg(relay, "pc-1", await pc.next((m) => m.t === "revoke")), { t: "revoke", seq: 1, device: "dev-b" });
    // 札の期限も残っている。60 秒後は端末だけ、90 秒後は更新済みの PC も期限切れ。
    await relay.advance(61_000);
    d.send({ t: "data", d: sealed(8) });
    assert.equal((await d.whenClosed()).why, "expired");
    await relay.advance(30_000);
    pc.send({ t: "devices", gen: 2, devices: [] });
    assert.equal((await pc.whenClosed()).why, "expired");
  } finally {
    await relay.close();
  }
});

/** フォルダの中のファイルを全部（下のフォルダも） */
function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

test("起動し直しても、部屋の保存場所に残る：登録した PC・区分・台帳の番号・線が無い間の取り消し・鍵。保存場所に札そのものは無い", need, async (t) => {
  const base = process.env.UC_WORKERS_TMP || tmpdir();
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "uc-workers-keep-"));
  // 状態のフォルダに前からある物（名前が、前の版の作業の場所と同じフォルダ）。起こしても、止めても、消さない
  const mine = join(dir, "wrangler-project", "keep.txt");
  mkdirSync(dirname(mine));
  writeFileSync(mine, "synthetic");
  let relay = null;
  try {
    relay = await startWorkers({ persist: dir });
    assert.ok(existsSync(mine), "状態のフォルダに前からあったフォルダを、起こすときに消した");
    assert.notEqual(relay.project, dirname(mine), "作業の場所が、前からあるフォルダと同じ");
    const p1 = await pcOf(relay, "pc-keep", ["dev-keep-a", "dev-keep-b"]);
    const ticket = await relay.deviceTicket({ pc: "pc-keep", device: "dev-keep-a", ttl: 5 * 60_000 });
    assert.equal((await deviceOf(relay, "c-a", ticket, "pc-keep")).hello.ok, true);
    await relay.ownerRevoke({ pc: "pc-keep", device: "dev-keep-a" });
    await p1.next((m) => m.t === "revoke");
    p1.send({ t: "devices", gen: 1, owner_seq: 1, devices: ["dev-keep-b"] });
    await settle();
    assert.deepEqual(await relay.hub.state("pc-keep"), { seq: 1, applied: 1, kept: 1 });
    const kid = await relay.hub.rotate.currentKid();
    assert.deepEqual(await relay.owner("o-free").addPc("pc-free-1"), { ok: true, added: true });
    // 区分と「使う PC」の選択：既定の本人（o-dev）は、この道具が起動のたびに RUNner 利用中へ設定し直すので、残ったかどうかを確かめられない。別の本人で確かめる
    const run = relay.owner("o-run");
    assert.equal(await run.setPlan("runner"), "runner");
    for (const id of ["pc-r1", "pc-r2", "pc-r3", "pc-r4"]) assert.deepEqual(await run.addPc(id), { ok: true, added: true });
    const pick = relay.owner("o-pick");
    assert.equal(await pick.setPlan("runner"), "runner");
    for (const id of ["pc-k1", "pc-k2", "pc-k3", "pc-k4"]) assert.deepEqual(await pick.addPc(id), { ok: true, added: true });
    assert.equal(await pick.setPlan("free"), "free");
    assert.deepEqual(await pick.choosePcs(["pc-k4", "pc-k2"]), { ok: true, usable: ["pc-k4", "pc-k2"] });
    await relay.close();
    relay = null;

    // 起動し直す：鍵・登録した PC・区分・台帳は残る。線は残らない
    relay = await startWorkers({ persist: dir });
    assert.equal(await relay.hub.rotate.currentKid(), kid, "鍵が作り直された");
    assert.deepEqual(await relay.hub.state("pc-keep"), { seq: 1, applied: 1, kept: 1 });
    assert.deepEqual(await relay.owner("o-free").info(), { plan: "free", limit: 3, pcs: ["pc-free-1"], usable: ["pc-free-1"] });
    assert.deepEqual(await relay.owner("o-dev").info(), { plan: "runner", limit: null, pcs: ["pc-keep"], usable: ["pc-keep"] });
    const four = ["pc-r1", "pc-r2", "pc-r3", "pc-r4"];
    assert.deepEqual(await relay.owner("o-run").info(), { plan: "runner", limit: null, pcs: four, usable: four }, "区分（RUNner 利用中）が残っていない");
    assert.deepEqual(
      await relay.owner("o-pick").info(),
      { plan: "free", limit: 3, pcs: ["pc-k1", "pc-k2", "pc-k3", "pc-k4"], usable: ["pc-k4", "pc-k2"] },
      "使う PC の選択が残っていない",
    );
    assert.equal((await relay.room("pc-keep")).sockets, 0);
    // PC が名乗り直すまで、端末は入れない（前の起動で作った、まだ期限の残る札でも）
    assert.equal((await deviceOf(relay, "c-early", ticket, "pc-keep")).hello.why, "unknown_pc");
    // PC が居ない間の取り消し
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-keep", device: "dev-keep-b" }), { seq: 2, delivered: false });
    const p2 = await pcOf(relay, "pc-keep", ["dev-keep-b"], { gen: 1, owner_seq: 1 });
    assert.deepEqual(await ownerMsg(relay, "pc-keep", await p2.next((m) => m.t === "revoke")), { t: "revoke", seq: 2, device: "dev-keep-b" });
    assert.equal((await deviceOf(relay, "c-b", await relay.deviceTicket({ pc: "pc-keep", device: "dev-keep-b" }), "pc-keep")).hello.why, "revoked");
    assert.equal((await relay.ownerRevoke({ pc: "pc-keep" })).seq, 3, "番号は前の続き");
    const project = relay.project;
    await relay.close();
    relay = null;
    // 止めたあと：自分が作った作業の場所だけを消し、前からあったフォルダは残す
    assert.ok(!existsSync(project), "作業の場所を消していない");
    assert.ok(existsSync(mine), "状態のフォルダに前からあったフォルダを、止めるときに消した");

    // 保存場所（部屋の保存と、wrangler の記録）に、札そのものは無い
    const blob = Buffer.concat(filesUnder(dir).map((f) => readFileSync(f)));
    // 毒味：残したはずの値（台帳の中の端末の番号）が、この読み方で見えること。見えなければ、この読み方を信じない
    if (!blob.includes(Buffer.from("dev-keep-b"))) return t.skip("判定不能：保存場所の中身を、この読み方では読めない");
    for (const part of ticket.split(".")) assert.ok(!blob.includes(Buffer.from(part)), "保存場所に札がある");
  } finally {
    if (relay) await relay.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
  }
});

test("起こしている途中で失敗したら、起こした wrangler を止め、作った一時フォルダを消してから誤りを返す。中継サーバーが札のファイルを書けないときも同じ", need, async () => {
  // 一時フォルダの置き場所を、この試験だけの場所にする（残った物を、ほかの試験の物と取り違えない）
  const base = resolve(process.env.UC_WORKERS_TMP || tmpdir());
  mkdirSync(base, { recursive: true });
  const own = mkdtempSync(join(base, "uc-workers-fail-"));
  const saved = process.env.UC_WORKERS_TMP;
  process.env.UC_WORKERS_TMP = own;
  let s = null;
  let passed = false;
  try {
    // ① 起きたあとの初めの設定で失敗する（試験の既定の本人の番号の形が違う）
    const port = await freePort();
    await assert.rejects(startWorkers({ port, owner: "bad owner" }), /知らない操作/);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`), undefined, `起こした wrangler が残っている（口 ${port}）`);
    assert.deepEqual(readdirSync(own), [], "一時フォルダが残っている");
    // ② 中継サーバー：最初の札のファイルを書けない（置き場所のフォルダが無い）。始まったとは知らせず、誤りで終わる
    const port2 = await freePort();
    s = spawnServer({ env: { UC_RELAY_BACKEND: "workers", UC_WORKERS_TMP: own, UC_PORT: String(port2), UC_PC_TICKET_FILE: join(own, "no-such-folder", "ticket.json") } });
    assert.notEqual(await s.exited(120_000), 0);
    assert.ok(!s.out.some((m) => m.ready), "始められないのに、始まったと知らせた");
    await assert.rejects(fetch(`http://127.0.0.1:${port2}/`), undefined, `起こした wrangler が残っている（口 ${port2}）`);
    assert.deepEqual(readdirSync(own), [], "一時フォルダが残っている");
    passed = true;
  } finally {
    if (s) await s.stop();
    if (saved === undefined) delete process.env.UC_WORKERS_TMP;
    else process.env.UC_WORKERS_TMP = saved;
    try {
      rmSync(own, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
    } catch (e) {
      // 上の確かめで落ちた回は、片付けの誤り（残った wrangler がフォルダをつかんでいる）で、落ちた理由を隠さない
      if (passed) throw e;
    }
  }
});

test("中継サーバー（relay-server.mjs）：道を相対で渡しても起きる。入力が終わっても、受け取った操作に返事をしてから終わり、wrangler と作業の場所を残さない", need, async () => {
  const base = resolve(process.env.UC_WORKERS_TMP || tmpdir());
  mkdirSync(base, { recursive: true });
  const cwd = mkdtempSync(join(base, "uc-workers-rel-"));
  const port = await freePort();
  // どの道も、起こす場所（cwd）から見た相対の道で渡す
  const s = spawnServer({
    cwd,
    env: { UC_RELAY_BACKEND: "workers", UC_WRANGLER: relative(cwd, resolve(process.env.UC_WRANGLER)), UC_WORKERS_TMP: "tmp", UC_WORKERS_STATE: "state", UC_PORT: String(port) },
  });
  try {
    const ready = await s.next((m) => m.ready === true, 120_000);
    assert.deepEqual([ready.port, ready.backend], [port, "workers"]);
    assert.ok(existsSync(join(cwd, "state")), "状態のフォルダが、起こした場所から見た道に無い");
    // 操作を続けて書き、返事を待たずに入力を終える
    s.write({ id: 1, op: "registerPc", pc: "pc-1" });
    s.write({ id: 2, op: "pcTicket", pc: "pc-1" });
    s.write({ id: 3, op: "conns", pc: "pc-1" });
    s.write({ id: 4, op: "hubState", pc: "pc-1" });
    s.end();
    assert.equal(await s.exited(60_000), 0);
    const replies = s.out.filter((m) => m.id !== undefined);
    assert.deepEqual(replies.map((m) => [m.id, m.ok]), [[1, true], [2, true], [3, true], [4, true]], "受け取った操作に返事をしないまま終わった");
    assert.equal(typeof replies[1].value, "string");
    assert.deepEqual([replies[2].value, replies[3].value], [0, { seq: 0, applied: 0, kept: 0 }]);
    // 終わったあと：口は閉じている（wrangler と workerd を残していない）。作業の場所も残していない。状態は残っている
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`), undefined, `起こした wrangler が残っている（口 ${port}）`);
    const left = readdirSync(join(cwd, "state"));
    assert.deepEqual(left.filter((n) => n.startsWith("wrangler-project")), [], "作業の場所が残っている");
    assert.ok(left.length > 0, "状態が残っていない");
  } finally {
    await s.stop();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
  }
});

test("中継サーバー（relay-server.mjs）：親が先にいなくなって返事を書けなくなっても、wrangler と作業の場所を残さない", need, async () => {
  const base = resolve(process.env.UC_WORKERS_TMP || tmpdir());
  mkdirSync(base, { recursive: true });
  const own = mkdtempSync(join(base, "uc-workers-gone-"));
  const port = await freePort();
  const s = spawnServer({ env: { UC_RELAY_BACKEND: "workers", UC_WORKERS_TMP: own, UC_PORT: String(port) } });
  let passed = false;
  try {
    await s.next((m) => m.ready === true, 120_000);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
    // 親がいなくなったのと同じ形にする：読む側を閉じ、操作を1つ書いて、入力を終える（返事を書こうとした所で、書けなくなる）
    s.dropOutput();
    s.write({ id: 1, op: "conns", pc: "pc-1" });
    s.end();
    assert.equal(await s.exited(60_000), 1);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`), undefined, `起こした wrangler が残っている（口 ${port}）`);
    assert.deepEqual(readdirSync(own), [], "一時フォルダが残っている");
    passed = true;
  } finally {
    await s.stop();
    try {
      rmSync(own, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
    } catch (e) {
      // 上の確かめで落ちた回は、片付けの誤り（残った wrangler がフォルダをつかんでいる）で、落ちた理由を隠さない
      if (passed) throw e;
    }
  }
});

test("本人の部屋：無料は PC 3台まで、RUNner 利用中は上限なし。ほかの人が登録した PC は登録できない。登録していない PC へは積まない", need, async () => {
  const relay = await startWorkers();
  try {
    const free = relay.owner("o-free");
    assert.deepEqual(await free.info(), { plan: "free", limit: 3, pcs: [], usable: [] });
    for (const pc of ["pc-a", "pc-b", "pc-c"]) assert.deepEqual(await free.addPc(pc), { ok: true, added: true });
    assert.deepEqual(await free.addPc("pc-a"), { ok: true, added: false }, "同じ PC を2回数えた");
    assert.deepEqual(await free.addPc("pc-d"), { ok: false, why: "pc_limit" });
    assert.deepEqual((await free.info()).pcs, ["pc-a", "pc-b", "pc-c"]);
    assert.equal(await relay.op({ op: "ownerOf", pc: "pc-d" }), null, "断った PC に、本人との結び付きを残した");
    // RUNner 利用中：上限なし
    assert.equal(await free.setPlan("runner"), "runner");
    assert.deepEqual(await free.addPc("pc-d"), { ok: true, added: true });
    assert.deepEqual(await free.info(), { plan: "runner", limit: null, pcs: ["pc-a", "pc-b", "pc-c", "pc-d"], usable: ["pc-a", "pc-b", "pc-c", "pc-d"] });
    // 無料に戻しても、登録した PC は消さない（足すことはできない）。知らない区分は無料として扱う
    assert.equal(await free.setPlan("free"), "free");
    assert.deepEqual(await free.info(), { plan: "free", limit: 3, pcs: ["pc-a", "pc-b", "pc-c", "pc-d"], usable: ["pc-a", "pc-b", "pc-c"] });
    assert.deepEqual(await free.addPc("pc-e"), { ok: false, why: "pc_limit" });
    assert.equal(await free.setPlan("gold"), "free");
    // ほかの人が登録した PC は登録できない
    const other = relay.owner("o-other");
    assert.deepEqual(await other.addPc("pc-a"), { ok: false, why: "taken" });
    assert.deepEqual((await other.info()).pcs, []);
    assert.equal(await relay.op({ op: "ownerOf", pc: "pc-a" }), "o-free");
    // 登録していない PC へは、取り消しを積まない・渡さない
    assert.deepEqual(await other.revoke({ pc: "pc-a", device: "dev-x" }), { ok: false, why: "not_registered" });
    assert.deepEqual(await free.state("pc-a"), { seq: 0, applied: 0, kept: 0 });
    // 外した PC は数えない。外したあとは、ほかの人が登録できる
    assert.deepEqual(await free.removePc("pc-a"), { ok: true, removed: true });
    assert.deepEqual(await free.removePc("pc-a"), { ok: true, removed: false });
    assert.deepEqual((await free.info()).pcs, ["pc-b", "pc-c", "pc-d"]);
    assert.deepEqual(await other.addPc("pc-a"), { ok: true, added: true });
    assert.equal(await relay.op({ op: "ownerOf", pc: "pc-a" }), "o-other");
  } finally {
    await relay.close();
  }
});

test("無料の枠が足りないときだけ、UNIHUB での登録が終わった PC の分を空ける。足りている間・登録の直後・一覧の無い依頼では外さない", need, async () => {
  const relay = await startWorkers({ now: 1_800_000_000_000 });
  const call = (name, args) => relay.op({ op: "owner", owner: "o-free", call: name, args });
  const add = (pc, live, binding = `b-${pc}`) => call("addPc", { pc, binding, live });
  const pcs = async () => (await relay.owner("o-free").info()).pcs;
  try {
    const three = ["pc-1", "pc-2", "pc-3"];
    for (const pc of three) assert.equal((await add(pc, three)).added, true);
    assert.equal((await call("enroll", { pc: "pc-3", public: "A".repeat(43), device: "dev-a", access: "view" })).ok, true);
    const live = ["pc-1", "pc-2", "pc-4"];
    // 登録の直後：UNIHUB が一覧を作った後で登録したかもしれない
    assert.deepEqual(await add("pc-4", live), { ok: false, why: "pc_limit" });
    await relay.advance(61_000);
    // 結び直しの直後も同じ（同じ PC でサインインし直した）
    assert.equal((await add("pc-3", three, "b-again")).added, false);
    assert.deepEqual(await add("pc-4", live), { ok: false, why: "pc_limit" });
    await relay.advance(61_000);
    assert.deepEqual(await add("pc-4"), { ok: false, why: "pc_limit" }, "一覧の無い依頼で外した");
    // 足りている間は、終わった PC も残す（同じ PC が戻ったとき、スマホの許可をそのまま使える）
    assert.equal((await add("pc-1", ["pc-1"])).added, false);
    assert.deepEqual(await pcs(), three);
    // 4台目：終わった PC の分だけが空く
    assert.equal((await add("pc-4", live)).added, true);
    assert.deepEqual(await pcs(), live);
    assert.equal(await relay.op({ op: "ownerOf", pc: "pc-3" }), null);
    // UNIHUB に残っている PC は、枠が無くても外さない
    await relay.advance(61_000);
    assert.deepEqual(await add("pc-3", [...three, "pc-4"], "b-again"), { ok: false, why: "pc_limit" });
    assert.deepEqual(await pcs(), live);
    // 空ければ戻れる。前の端末の許可は戻らず、PC には全部の取り消しが渡る
    assert.equal((await add("pc-3", ["pc-1", "pc-3", "pc-4"], "b-again")).added, true);
    assert.deepEqual(await pcs(), ["pc-1", "pc-4", "pc-3"]);
    assert.equal((await relay.owner("o-free").state("pc-3")).kept, 1);
    // 上限なし（RUNner 利用中）では、枠の都合で外さない
    await relay.advance(61_000);
    assert.equal(await relay.owner("o-free").setPlan("runner"), "runner");
    assert.equal((await add("pc-5", ["pc-5"])).added, true);
    assert.equal((await pcs()).length, 4);
    // 無料に戻って上限を超えている間：残っている PC だけで数え直す
    assert.equal(await relay.owner("o-free").setPlan("free"), "free");
    await relay.advance(61_000);
    assert.equal((await add("pc-5", ["pc-1", "pc-5"])).added, false);
    assert.deepEqual(await relay.owner("o-free").info(), { plan: "free", limit: 3, pcs: ["pc-1", "pc-5"], usable: ["pc-1", "pc-5"] });
  } finally {
    await relay.close();
  }
});

test("PC を外すと、その PC の線と端末の線を閉じ、札は出ず、前の札でも名乗れない。登録し直すと番号は続き、外す前に当てはめていない分は全部の取り消しになる", need, async () => {
  const relay = await startWorkers({ hubHttp: true, hubToken: "synthetic-token" });
  const at = (path) => fetch(`http://127.0.0.1:${relay.port}${path}`, { headers: { authorization: "Bearer synthetic-token" } });
  try {
    const me = relay.owner("o-dev");
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    const { d } = await deviceOf(relay, "c-a", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    await relay.ownerRevoke({ pc: "pc-1", device: "dev-x" });
    await relay.ownerRevoke({ pc: "pc-1", device: "dev-y" });
    await pc.count((m) => m.t === "revoke", 2);
    assert.equal((await at("/hub/pc-ticket?pc=pc-1")).status, 200);
    // 外す前に作った、まだ期限の残る札
    const kept = await relay.pcTicket({ pc: "pc-1" });
    assert.deepEqual(await me.removePc("pc-1"), { ok: true, removed: true });
    assert.equal((await pc.whenClosed()).why, "revoked");
    await d.whenClosed();
    assert.equal(await relay.conns("pc-1"), 0);
    assert.equal((await at("/hub/pc-ticket?pc=pc-1")).status, 403);
    assert.equal((await at("/hub/device-ticket?pc=pc-1&device=dev-a")).status, 403);
    const again = await open(relay.port, "/pc/pc-1");
    again.send({ t: "register", ticket: kept, gen: 0, owner_seq: 2, devices: ["dev-a"] });
    assert.equal((await again.whenClosed()).why, "unknown_pc");
    assert.deepEqual(await me.revoke({ pc: "pc-1", device: "dev-a" }), { ok: false, why: "not_registered" });

    // 登録し直す：番号は続く（1 からやり直さない）。外す前の中身（取り消し・端末の公開鍵）は残さない
    assert.deepEqual(await me.addPc("pc-1"), { ok: true, added: true });
    assert.deepEqual(await me.state("pc-1"), { seq: 2, applied: 0, kept: 0 });
    assert.equal((await me.revoke({ pc: "pc-1", device: "dev-a" })).seq, 3);
    // 2 まで当てはめていた PC：新しい分（3）だけ
    const p2 = await open(relay.port, "/pc/pc-1");
    p2.send({ t: "register", ticket: kept, gen: 0, owner_seq: 2, devices: ["dev-a", "dev-b"] });
    await p2.next((m) => m.t === "registered");
    assert.deepEqual(await ownerMsg(relay, "pc-1", await p2.next((m) => m.seq !== undefined)), { t: "revoke", seq: 3, device: "dev-a" });
    assert.equal((await deviceOf(relay, "c-b", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.ok, true);
    await settle();
    assert.equal(p2.inbox.filter((m) => m.seq !== undefined).length, 0);
    // 1 までしか当てはめていなかった PC：外す前の 2 の代わりに「全部の取り消し」、そのあと 3
    p2.ws.close();
    await p2.whenClosed();
    await settle();
    const p3 = await open(relay.port, "/pc/pc-1");
    p3.send({ t: "register", ticket: kept, gen: 0, owner_seq: 1, devices: ["dev-a", "dev-b"] });
    await p3.next((m) => m.t === "registered");
    assert.deepEqual(await ownerMsg(relay, "pc-1", await p3.next((m) => m.seq !== undefined)), { t: "revoke", seq: 2, device: null });
    assert.deepEqual(await ownerMsg(relay, "pc-1", await p3.next((m) => m.seq !== undefined)), { t: "revoke", seq: 3, device: "dev-a" });
    assert.equal((await deviceOf(relay, "c-b2", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.why, "revoked");
  } finally {
    await relay.close();
  }
});

test("本人の部屋から PC の部屋への押し出しが失敗しても、目覚ましでやり直して届ける。同じ1件を2回は届けない", need, async () => {
  const relay = await startWorkers();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    const { d } = await deviceOf(relay, "c-a", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    assert.equal(await relay.op({ op: "failPush", n: 1 }), 1);
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1", device: "dev-a" }), { seq: 1, delivered: false });
    // 1秒ほどあとに、目覚ましがやり直す
    assert.deepEqual(await ownerMsg(relay, "pc-1", await pc.next((m) => m.t === "revoke", 15_000)), { t: "revoke", seq: 1, device: "dev-a" });
    assert.equal((await d.whenClosed()).why, "revoked");
    // 次の1件は、その場で届く
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1", device: "dev-c" }), { seq: 2, delivered: true });
    assert.equal((await pc.next((m) => m.t === "revoke")).seq, 2);
    // 失敗したあと、目覚ましより先に PC がつなぎ直して受け取った分は、目覚ましがもう一度は届けない
    assert.equal(await relay.op({ op: "failPush", n: 1 }), 1);
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1", device: "dev-d" }), { seq: 3, delivered: false });
    pc.ws.close();
    const p2 = await pcOf(relay, "pc-1", ["dev-b"], { owner_seq: 2 });
    await sleep(4000);
    assert.deepEqual(p2.inbox.filter((m) => m.t === "revoke").map((m) => m.seq), [3]);
  } finally {
    await relay.close();
  }
});

test("押し出しが失敗したままの PC へ次の1件を積んでも、番号の順に届ける（後の番号だけを先に渡して、先の取り消しを捨てさせない）", need, async () => {
  const relay = await startWorkers();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a", "dev-b"]);
    const { d: a } = await deviceOf(relay, "c-a", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }));
    const { d: b } = await deviceOf(relay, "c-b", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }));
    assert.equal(await relay.op({ op: "failPush", n: 1 }), 1);
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1", device: "dev-a" }), { seq: 1, delivered: false });
    // 目覚まし（約 1 秒あと）より先に、次の1件を積む：先の1件（1）を渡してから、いまの1件（2）を渡す
    assert.deepEqual(await relay.ownerRevoke({ pc: "pc-1", device: "dev-b" }), { seq: 2, delivered: true });
    const first = await ownerMsg(relay, "pc-1", await pc.next((m) => m.seq !== undefined));
    const second = await ownerMsg(relay, "pc-1", await pc.next((m) => m.seq !== undefined));
    assert.deepEqual([first, second], [
      { t: "revoke", seq: 1, device: "dev-a" },
      { t: "revoke", seq: 2, device: "dev-b" },
    ]);
    assert.equal((await a.whenClosed()).why, "revoked");
    assert.equal((await b.whenClosed()).why, "revoked");
    // 目覚ましが鳴ったあとも、同じ1件を2回は届けない
    await sleep(2500);
    assert.deepEqual(pc.inbox.filter((m) => m.seq !== undefined), []);
    // 中継の側にも、両方の取り消しが当てはまっている（新しい札でもつながらない）
    assert.equal((await deviceOf(relay, "c-a2", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.why, "revoked");
    assert.equal((await deviceOf(relay, "c-b2", await relay.deviceTicket({ pc: "pc-1", device: "dev-b" }))).hello.why, "revoked");
    // そのあとの1件は、その1件だけがその場で届く
    assert.deepEqual(await relay.hub.setLimits({ pc: "pc-1", remote: true, control: false }), { seq: 3, delivered: true });
    assert.deepEqual(await ownerMsg(relay, "pc-1", await pc.next((m) => m.seq !== undefined)), { t: "limits", seq: 3, remote: true, control: false });
    await settle();
    assert.deepEqual(pc.inbox.filter((m) => m.seq !== undefined), []);
  } finally {
    await relay.close();
  }
});

test("無料に戻って登録が上限を超えているあいだ：使う PC（3台まで）にだけ端末の新しい接続を入れ、ほかは choose_pcs で断る。登録・PC の線・つながっている線はそのまま。選び直しはすぐ効く", need, async () => {
  const relay = await startWorkers({ hubHttp: true, hubToken: "synthetic-token" });
  const at = (path) => fetch(`http://127.0.0.1:${relay.port}${path}`, { headers: { authorization: "Bearer synthetic-token" } });
  const ids = ["pc-1", "pc-2", "pc-3", "pc-4"];
  const hello = async (pc, connId, device = "dev-a") => (await deviceOf(relay, connId, await relay.deviceTicket({ pc, device }), pc)).hello;
  try {
    const me = relay.owner("o-dev");
    const line = {};
    for (const id of ids) line[id] = await pcOf(relay, id, ["dev-a"]);
    assert.deepEqual(await me.info(), { plan: "runner", limit: null, pcs: ids, usable: ids });
    // RUNner 利用中は、4台とも入れる
    const { d: live, hello: first } = await deviceOf(relay, "c-live", await relay.deviceTicket({ pc: "pc-4", device: "dev-a" }), "pc-4");
    assert.equal(first.ok, true);
    await line["pc-4"].next((m) => m.t === "open");

    // 無料に戻る：登録は消えない。選ぶまでは、登録した順に 3台が使える
    assert.equal(await me.setPlan("free"), "free");
    assert.deepEqual(await me.info(), { plan: "free", limit: 3, pcs: ids, usable: ["pc-1", "pc-2", "pc-3"] });
    assert.deepEqual(await me.gate("pc-3"), { ok: true });
    assert.deepEqual(await me.gate("pc-4"), { ok: false, why: "choose_pcs" });
    assert.deepEqual(await me.gate("pc-9"), { ok: false, why: "not_registered" });
    // 4台目への新しい接続は choose_pcs で断り、線を閉じる。使える PC へは入れる
    const refused = await deviceOf(relay, "c-new", await relay.deviceTicket({ pc: "pc-4", device: "dev-a" }), "pc-4");
    assert.deepEqual(refused.hello, { t: "hello", ok: false, why: "choose_pcs" });
    assert.equal((await refused.d.whenClosed()).why, "choose_pcs");
    // 記録に残る（種類と結果だけ）。部屋がメモリから降りると記録は消えるので、断った直後に見る
    const rec = (await relay.room("pc-4")).log.map((l) => JSON.parse(l)).filter((r) => r.kind === "reject" && r.result === "choose_pcs");
    assert.equal(rec.length, 1);
    const { d: one, hello: h1 } = await deviceOf(relay, "c-1", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }), "pc-1");
    assert.equal(h1.ok, true);
    await line["pc-1"].next((m) => m.t === "open");
    // 札が通らない相手・許していない端末には、選び直しのことを教えない（札の理由で断る）
    assert.equal((await deviceOf(relay, "c-forged", await relay.forgedTicket({ pc: "pc-4", device: "dev-a" }), "pc-4")).hello.why, "bad_ticket");
    assert.equal((await hello("pc-4", "c-other", "dev-z")).why, "revoked");
    // つながっていた線は続く：中身を運び、同じ線のまま札も取り替えられる（札は、使う PC に入っていない PC にも出る）
    const up = sealed(30);
    live.send({ t: "data", d: up });
    assert.deepEqual(await line["pc-4"].next((m) => m.t === "data"), { t: "data", conn: "c-live", d: up });
    const swap = await at("/hub/device-ticket?pc=pc-4&device=dev-a");
    assert.equal(swap.status, 200);
    live.send({ t: "ticket", ticket: (await swap.json()).ticket });
    assert.equal((await live.next((m) => m.t === "ticket")).ok, true);

    // 選ぶ：登録した PC だけ・3台まで。断った選び方は当てはめない
    assert.deepEqual(await me.choosePcs(ids), { ok: false, why: "pc_limit" });
    assert.deepEqual(await me.choosePcs(["pc-2", "pc-9"]), { ok: false, why: "not_registered" });
    assert.deepEqual((await me.info()).usable, ["pc-1", "pc-2", "pc-3"]);
    assert.deepEqual(await me.choosePcs(["pc-2", "pc-3", "pc-4"]), { ok: true, usable: ["pc-2", "pc-3", "pc-4"] });
    // 選び直しは、すぐ効く：pc-4 に入れ、pc-1 への新しい接続は断る。pc-1 につながっていた線は続く
    assert.equal((await hello("pc-4", "c-new2")).ok, true);
    assert.equal((await hello("pc-1", "c-1b")).why, "choose_pcs");
    const down = sealed(31);
    line["pc-1"].send({ t: "data", conn: "c-1", d: down });
    assert.deepEqual(await one.next((m) => m.t === "data"), { t: "data", d: down });
    // 3台より少なく選んでもよい。空にすると「選んでいない」に戻る（登録した順に 3台）
    assert.deepEqual(await me.choosePcs(["pc-4"]), { ok: true, usable: ["pc-4"] });
    assert.equal((await hello("pc-2", "c-2")).why, "choose_pcs");
    assert.deepEqual(await me.choosePcs([]), { ok: true, usable: ["pc-1", "pc-2", "pc-3"] });
    assert.equal((await hello("pc-4", "c-new3")).why, "choose_pcs");
    // どの PC の線も、つながっていた端末の線も、閉じていない（止めるのは、端末の新しい接続だけ）
    for (const id of ids) assert.equal(line[id].closed(), null, id);
    assert.equal(live.closed(), null);
    assert.equal(one.closed(), null);
    // 使う PC に入っていない PC も、名乗り直せる（PC の線は止めない）。端末の新しい接続は、そのあとも断る
    line["pc-4"].ws.close();
    await line["pc-4"].whenClosed();
    await settle();
    line["pc-4"] = await pcOf(relay, "pc-4", ["dev-a"]);
    assert.equal((await hello("pc-4", "c-new4")).why, "choose_pcs");
    // 使う PC に入っていない PC にも、本人の部屋の知らせ（取り消し）は届く（止めるのは、端末の新しい接続だけ）
    assert.equal((await me.revoke({ pc: "pc-4", device: "dev-q" })).delivered, true);
    assert.equal((await ownerMsg(relay, "pc-4", await line["pc-4"].next((m) => m.t === "revoke"))).device, "dev-q");

    // PC を外して 3台に戻れば、選ばなくても全部使える
    assert.deepEqual(await me.removePc("pc-2"), { ok: true, removed: true });
    assert.deepEqual(await me.info(), { plan: "free", limit: 3, pcs: ["pc-1", "pc-3", "pc-4"], usable: ["pc-1", "pc-3", "pc-4"] });
    assert.equal((await hello("pc-4", "c-new5")).ok, true);

    // 選んだ PC を外すと、その分は選択から消える。登録し直しても、前の選択は戻らない
    // （外した直後は、登録していない PC を使える PC から外す決まりで差が見えないので、登録し直してから見る）
    assert.equal(await me.setPlan("runner"), "runner");
    for (const id of ["pc-5", "pc-6"]) assert.deepEqual(await me.addPc(id), { ok: true, added: true });
    assert.equal(await me.setPlan("free"), "free");
    assert.deepEqual(await me.choosePcs(["pc-5", "pc-6"]), { ok: true, usable: ["pc-5", "pc-6"] });
    assert.deepEqual(await me.removePc("pc-6"), { ok: true, removed: true });
    assert.deepEqual((await me.info()).usable, ["pc-5"]);
    assert.equal(await me.setPlan("runner"), "runner");
    assert.deepEqual(await me.addPc("pc-6"), { ok: true, added: true });
    assert.equal(await me.setPlan("free"), "free");
    assert.deepEqual(await me.info(), { plan: "free", limit: 3, pcs: ["pc-1", "pc-3", "pc-4", "pc-5", "pc-6"], usable: ["pc-5"] });
    assert.deepEqual(await me.gate("pc-6"), { ok: false, why: "choose_pcs" });
    // 選んだ最後の1台も外すと「選んでいない」に戻る（登録した順に 3台）
    assert.deepEqual(await me.removePc("pc-5"), { ok: true, removed: true });
    assert.deepEqual(await me.info(), { plan: "free", limit: 3, pcs: ["pc-1", "pc-3", "pc-4", "pc-6"], usable: ["pc-1", "pc-3", "pc-4"] });
  } finally {
    await relay.close();
  }
});

test("断った線・閉じた線は、部屋に残さない", need, async () => {
  const relay = await startWorkers();
  try {
    const pc = await pcOf(relay, "pc-1", ["dev-a"]);
    assert.equal((await deviceOf(relay, "c-a", await relay.deviceTicket({ pc: "pc-1", device: "dev-a" }))).hello.ok, true);
    for (let i = 0; i < 5; i++) {
      const { d } = await deviceOf(relay, `c-x${i}`, await relay.forgedTicket({ pc: "pc-1", device: "dev-a" }));
      await d.whenClosed();
    }
    // 名乗らないまま閉じる線・名乗りを断られる PC の線
    const quiet = await open(relay.port, "/ws/pc-1");
    quiet.ws.close();
    await quiet.whenClosed();
    const fake = await open(relay.port, "/pc/pc-1");
    fake.send({ t: "register", ticket: await relay.forgedTicket({ pc: "pc-1", device: "-" }), gen: 0, devices: [] });
    await fake.whenClosed();
    await settle();
    const r = await relay.room("pc-1");
    assert.deepEqual([r.conns, r.sockets, r.lines], [1, 2, 2]);
    assert.equal(pc.closed(), null);
  } finally {
    await relay.close();
  }
});
