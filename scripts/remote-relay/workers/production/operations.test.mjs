import { test } from "node:test";
import assert from "node:assert/strict";
import { OWNER_TYP, trustFrom, verifyJws, verifyTicket } from "../../ticket.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleHash, checkPlan, configuration, releaseInputs } from "./preflight.mjs";
import { admission, deploymentMatches, Intake, limitOf } from "./intake.mjs";
import { makeLog } from "../../log.mjs";
import { manage } from "../src/management.mjs";
import { signer, rotationReady } from "./provider.mjs";
import { emptyPlan, example, fresh, pair } from "./fixture.mjs";

test("初期値は閉じ、試験用変数、許可先の相違、版違い、根拠不足を配置可にしない", () => {
  const blank = { pc: [], hub: [], bundle: null };
  // ひな形は点検には通るが、上限と枠の数字が無いままでは配置の設定を作れない
  assert.equal(checkPlan(emptyPlan(), blank).closed, true);
  assert.throws(() => configuration(emptyPlan(), blank), /決まっていません/);
  const closed = { ...emptyPlan(), monthlyLimitMicroUsd: 1000, maxNewPer10s: 8, sourceRateLimit: { namespaceId: "1", limit: 20, period: 60 } };
  const config = configuration(closed, blank);
  // 開け閉めと月の上限は、置く操作の設定に入れない。入れると、置き直すたびに受付の状態まで変わる
  const untouched = (c) => assert.ok(!("INTAKE" in c.relay.vars) && !("MONTHLY_LIMIT_MICRO_USD" in c.relay.vars));
  untouched(config);
  assert.equal(config.relay.routes.length, 0);
  assert.equal(config.signer.routes.length, 0);
  assert.equal(config.relay.workers_dev, false);
  assert.equal(checkPlan(closed, blank).ready, false);
  const { plan, inputs } = example();
  assert.equal(checkPlan(plan, inputs).ready, true);
  assert.equal(checkPlan(plan, { ...inputs, fixture: false }).ready, false);
  for (const wrong of [{ pc: [] }, { pc: ["wrong.example.org"] }, { hub: [] },
    { bundle: "b".repeat(64) }, { bundle: null }]) {
    assert.throws(() => configuration(plan, { ...inputs, ...wrong }));
  }
  for (const wrong of [{ DEV_KEYS: "1" }, { host: "missing.invalid" }, { monthlyLimitMicroUsd: 0 },
    { maxNewPer10s: -1 }, { currentKid: "unset" }, { publicKeys: [] }, { publicKeys: [...plan.publicKeys, ...plan.publicKeys] }])
    assert.equal(checkPlan({ ...plan, ...wrong }, inputs).ready, false);
  for (const k of Object.keys(plan.evidence))
    assert.equal(checkPlan({ ...plan, evidence: { ...plan.evidence, [k]: null } }, inputs).ready, false);
  const staged = { ...plan, intake: "closed" };
  assert.equal(checkPlan(staged, inputs).staged, true);
  assert.equal(checkPlan(staged, inputs).pilot, false);
  untouched(configuration(staged, inputs));
  // 閉じたまま置く段階：置いた後でないと作れない記録だけは、まだ無くてよい。先に作れる記録が1つでも欠けていれば置けない
  const later = ["usageFeedAndNoticeDelivery", "firstMeasurement", "managementSecretProvisioned", "isolatedSignerAndRestore",
    "closedRolloutAndRollback", "realDeviceAcceptance"];
  const bare = (...names) => ({ ...staged, evidence: { ...staged.evidence, ...Object.fromEntries(names.map((k) => [k, null])) } });
  assert.equal(checkPlan(bare(...later), inputs).staged, true);
  untouched(configuration(bare(...later), inputs));
  assert.equal(checkPlan({ ...bare(...later), intake: "open" }, inputs).staged, false);
  for (const k of Object.keys(plan.evidence).filter((name) => !later.includes(name)))
    assert.equal(checkPlan(bare(...later, k), inputs).staged, false, k);
  // 本人だけの実機確認：受入の記録だけが無い段階で中継を開ける。ほかの記録や計測が欠けていれば開けない
  const without = (...names) => ({ ...plan, evidence: { ...plan.evidence, ...Object.fromEntries(names.map((k) => [k, null])) } });
  const trial = without("realDeviceAcceptance");
  assert.deepEqual([checkPlan(trial, inputs).pilot, checkPlan(trial, inputs).ready], [true, false]);
  assert.equal(configuration(trial, inputs).relay.routes.length, 1);
  untouched(configuration(trial, inputs));
  for (const k of Object.keys(plan.evidence).filter((name) => name !== "realDeviceAcceptance"))
    assert.equal(checkPlan(without("realDeviceAcceptance", k), inputs).pilot, false, k);
  assert.equal(checkPlan(trial, { ...inputs, bundle: null }).pilot, false);
});

const gitIn = (repo) => (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.invalid",
  "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

test("点検はコミットした内容だけを読む。作業フォルダにだけある端末用ファイルや、直しかけの許可先で合格にしない", () => {
  const hub = mkdtempSync(join(tmpdir(), "uc-preflight-"));
  const git = gitIn(hub);
  const put = (path, text) => {
    mkdirSync(join(hub, path, ".."), { recursive: true });
    writeFileSync(join(hub, path), text);
  };
  const allow = (host) => "const allowedHosts:readonly string[]=['" + host + "']\n";
  try {
    git("init", "-q");
    assert.throws(() => releaseInputs(hub), /許可先/);
    put("src/lib/unicrew/relay.ts", allow("relay.zuboland.jp"));
    git("add", ".");
    git("commit", "-qm", "1");
    put("public/unicrew-relay/v1/relay.mjs", "page");
    put("public/unicrew-relay/v1/uc_device_noise_bg.wasm", "wasm");
    put("src/lib/unicrew/relay.ts", allow("other.example.org"));
    assert.deepEqual(releaseInputs(hub).hub, ["relay.zuboland.jp"]);
    assert.equal(releaseInputs(hub).bundle, null);
    git("add", "public/unicrew-relay/v1/relay.mjs");
    git("commit", "-qm", "2");
    assert.equal(releaseInputs(hub).bundle, null);
    git("add", "public");
    git("commit", "-qm", "3");
    assert.equal(releaseInputs(hub).bundle, bundleHash(["page", "wasm"]));
    assert.notEqual(releaseInputs(hub).bundle, bundleHash(["page", "old"]));
  } finally {
    rmSync(hub, { recursive: true, force: true });
  }
});

test("中継のコードにコミットしていない変更があれば、点検は合格にしない。点検したコミットの番号を出す", () => {
  const root = mkdtempSync(join(tmpdir(), "uc-preflight-"));
  const relay = "scripts/remote-relay", tool = join(root, relay, "workers/production/preflight.mjs");
  const git = gitIn(root);
  // 配る元と同じ形の小さなリポジトリ。UNIHUB の側も兼ねる。
  const check = () => {
    const r = spawnSync(process.execPath, [tool, "--closed", root], { encoding: "utf8" });
    return [r.status, r.stdout.trim()];
  };
  try {
    git("init", "-q");
    cpSync(fileURLToPath(new URL("../..", import.meta.url)), join(root, relay), { recursive: true,
      filter: (path) => !["node_modules", ".wrangler", "target"].includes(basename(path)) });
    for (const [path, text] of [["src-tauri/src/remote_relay/dest.rs", "pub const RELAY_HOSTS: &[&str] = &[];\n"],
      ["src/lib/unicrew/relay.ts", "const allowedHosts:readonly string[]=[]\n"]]) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    git("add", ".");
    git("commit", "-qm", "1");
    const head = git("rev-parse", "--short=12", "HEAD");
    const [status, text] = check();
    assert.deepEqual([status, text.startsWith("OK "), text.endsWith("pc=" + head + " hub=" + head)], [0, true, true], text);
    // 直しかけのコード、足しただけのファイル、コミット前にまとめた物
    appendFileSync(join(root, relay, "workers/src/owner-room.mjs"), "\n// 直しかけ\n");
    assert.match(check().join(" "), /^1 NOT READY .*uncommitted/);
    git("add", ".");
    assert.match(check().join(" "), /^1 NOT READY .*uncommitted/);
    git("commit", "-qm", "2");
    assert.equal(check()[0], 0);
    writeFileSync(join(root, relay, "workers/src/extra.mjs"), "");
    assert.match(check().join(" "), /^1 NOT READY .*uncommitted/);
    rmSync(join(root, relay, "workers/src/extra.mjs"));
    // 中継と関係のない所の直しかけでは止めない
    writeFileSync(join(root, "memo.txt"), "");
    assert.equal(check()[0], 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("管理用の設定と署名を分離し、試験用の操作や鍵を運用側に持ち込まない", () => {
  const { plan, inputs } = example();
  const { relay } = configuration(plan, inputs);
  // 置いただけで INTAKE がまだ無ければ、管理も含めて何も受け付けない。
  const placed = { ...relay.vars, RELAY_MANAGEMENT_TOKEN: fresh(), ADMISSION: {}, OWNER_ROOM: {}, PC_ROOM: {}, SIGNER: {} };
  const url = new URL("https://" + plan.host + "/manage");
  assert.equal(deploymentMatches(placed, url), false);
  const env = { ...placed, INTAKE: "open" };
  assert.equal(deploymentMatches(env, url), true);
  for (const key of ["DEV_KEYS", "KEYS", "DEV_CONTROL", "DEV_TOKEN", "HUB_HTTP", "HUB_TOKEN", "RELAY_SIGNING_PEM"])
    assert.equal(deploymentMatches({ ...env, [key]: "fixture" }, url), false);
  assert.equal(deploymentMatches({ ...env, SIGNER: undefined }, url), false);
  assert.equal(deploymentMatches(env, new URL("https://other.example.org/manage")), false);
  assert.equal(deploymentMatches(env, new URL("http://" + plan.host + "/manage")), false);
});

test("既存の検証器でPC札300秒、端末札60秒、本人通知が一致。鍵なしで自動発行しない", () => {
  const { plan, inputs, key } = example();
  const vars = configuration(plan, inputs).signer.vars;
  const env = { ...vars, RELAY_SIGNING_PEM: key.pem };
  const now = 2_000_000;
  const api = signer(env, () => now);
  const trust = trustFrom(api.jwks());
  assert.equal(api.currentKid(), plan.currentKid);
  assert.ok(api.jwks().keys.every((k) => !Object.hasOwn(k, "d")));
  const pc = fresh(), device = fresh(), relay = plan.relayId;
  for (const [claims, lifetime] of [[{ device: "-", gen: 0, role: "pc" }, 300_000], [{ device, gen: 17 }, 60_000]]) {
    const ticket = api.issue({ pc, relay, ...claims, exp: now + 600_000 });
    const result = verifyTicket(trust, ticket, { now, relay, gen: claims.gen });
    assert.equal(result.ok, true);
    assert.equal(result.claims.exp, now + lifetime);
    assert.equal(verifyTicket(trust, ticket, { now: now + lifetime, relay, gen: claims.gen }).why, "expired");
  }
  const [notice] = api.signOwner(pc, [{ seq: 1, t: "revoke", device }]);
  const verified = verifyJws(trust, notice.jws, OWNER_TYP);
  assert.ok(verified.ok && verified.payload.pc === pc && verified.payload.device === device);
  assert.equal(api.issue({ pc, relay: "different", device, gen: 17, exp: now + 1 }), null);
  for (const bad of [vars, { ...env, DEV_KEYS: "1" }, { ...env, CURRENT_KID: "unknown" },
    { ...env, RELAY_SIGNING_PEM: pair("other").pem }])
    assert.throws(() => signer(bad), /^Error: 署名の設定を確認してください$/);
});

test("併記・配布確認・切替・待ち・通知引き継ぎの順で更新。旧公開情報を外した後は新発行のみ有効", () => {
  const { plan, inputs, key } = example();
  const next = pair("next");
  const now = 2_000_000;
  const first = configuration(plan, inputs).signer.vars;
  const both = { ...first, TRUSTED_JWKS: { keys: [key.pub, next.pub] } };
  const active = { ...both, CURRENT_KID: next.pub.kid };
  const last = { ...active, TRUSTED_JWKS: { keys: [next.pub] } };
  assert.equal(rotationReady(first, both, {}, now), true);
  assert.equal(rotationReady(first, last, {}, now), false);
  assert.equal(rotationReady(both, active, {}, now), false);
  assert.equal(rotationReady(both, active, { distributed: "next" }, now), true);
  // 併記中の旧版と新版は、現用名と署名用の設定をそれぞれ同じ版に含める。
  const before = { ...both, RELAY_SIGNING_PEM: key.pem };
  const after = { ...active, RELAY_SIGNING_PEM: next.pem };
  for (const partial of [{ ...before, CURRENT_KID: next.pub.kid }, { ...after, CURRENT_KID: key.pub.kid }])
    assert.throws(() => signer(partial), /^Error: 署名の設定を確認してください$/);
  const oldApi = signer(before, () => now);
  const newApi = signer(after, () => now);
  assert.equal(oldApi.currentKid(), key.pub.kid);
  assert.equal(newApi.currentKid(), next.pub.kid);
  const pc = fresh();
  const oldNotice = oldApi.signOwner(pc, [{ seq: 1 }])[0].jws;
  const newNotice = newApi.signOwner(pc, [{ seq: 2 }])[0].jws;
  const trust = trustFrom(newApi.jwks());
  assert.ok(verifyJws(trust, oldNotice, OWNER_TYP).ok && verifyJws(trust, newNotice, OWNER_TYP).ok);
  const rollback = signer(before, () => now);
  assert.equal(rollback.currentKid(), key.pub.kid);
  assert.ok(verifyJws(trust, rollback.signOwner(pc, [{ seq: 3 }])[0].jws, OWNER_TYP).ok);
  assert.ok(verifyJws(trustFrom(rollback.jwks()), newNotice, OWNER_TYP).ok);
  const proof = { lastIssuedAt: now, retired: "first", pendingCleared: true, clientsUpdated: true };
  assert.equal(rotationReady(active, last, proof, now + 330_000), false);
  assert.equal(rotationReady(active, last, { ...proof, pendingCleared: false }, now + 330_001), false);
  assert.equal(rotationReady(active, last, proof, now + 330_001), true);
  const remaining = trustFrom(last.TRUSTED_JWKS);
  assert.equal(verifyJws(remaining, oldNotice, OWNER_TYP).ok, false);
  assert.equal(verifyJws(remaining, newNotice, OWNER_TYP).ok, true);
});

function fixture() {
  let now = Date.parse("2026-12-01T00:00:00Z");
  const data = new Map();
  const storage = { get: (k) => structuredClone(data.get(k)), put: (k, v) => data.set(k, structuredClone(v)),
    transaction: (fn) => fn(storage) };
  const env = { RELAY_STAGE: "production", MONTHLY_LIMIT_MICRO_USD: "1000000", INTAKE: "open", MAX_NEW_PER_10S: 12, OPS_BUILD: "b1" };
  // 部屋は、設定を変えたあともしばらく前の設定のまま動く。開け閉めと上限を部屋の側で見ていたら、ここの値が効いてしまう
  const make = () => new Intake(storage, { ...env, INTAKE: "closed", MONTHLY_LIMIT_MICRO_USD: "1" }, () => now);
  env.ADMISSION = { idFromName: (s) => s, get: make };
  const reserve = () => make().reserve(limitOf(env));
  const usage = (spent, month = new Date(now).toISOString().slice(0, 7)) =>
    manage(env, { action: "relayUsage", reading: spent === null ? null : { month, spent } });
  const ack = (event) => manage(env, { action: "relayNoticed", event });
  const saved = () => JSON.stringify([...data]);
  return { env, reserve, usage, ack, saved, tick: (n) => { now += n; }, now: () => now };
}

const hour = 3600_000;
test("金額の6境界と更新・解除。小さい計測を受けても累計は下がらない", async () => {
  const { usage, env, reserve } = fixture();
  for (const [spent, level, mode] of [[7999, "ok", "accept"], [8000, "warn", "accept"],
    [9999, "warn", "accept"], [10000, "stop", "renew"], [29999, "stop", "renew"], [30000, "halt", "closed"]]) {
    assert.equal((await usage(spent * 100)).level, level);
    assert.equal((await usage(1)).level, level);
    for (const action of ["relayPc", "relayDevice"]) assert.equal(await admission(env, action), mode);
    for (const action of ["relayClear", "relayRevoke", "relayRemove"]) assert.equal(await admission(env, action), "accept");
    assert.equal((await reserve()) !== null, mode === "accept");
  }
});

test("未計測・時刻の境界と日ごとの知らせ。別の月は読めなかった回として扱う", async () => {
  const { usage, tick, now, ack, reserve } = fixture();
  const first = await usage(null);
  assert.equal(first.level, "blind");
  assert.equal(first.notice.event, "blind/0/" + Math.floor(now() / (24 * hour)));
  assert.equal(await reserve(), null);
  assert.deepEqual(await usage(0, "2026-11"), first);
  await ack(first.notice.event);
  assert.equal((await usage(null)).notice, null);
  tick(24 * hour);
  assert.notEqual((await usage(null)).notice.event, first.notice.event);
  assert.equal((await usage(0)).level, "ok");
  const at = now();
  for (const [elapsed, level, day] of [[3 * hour - 60_000, "ok"], [3 * hour, "late", 0],
    [27 * hour, "late", 1], [72 * hour - 60_000, "late", 2], [72 * hour, "blind", 0], [96 * hour, "blind", 1]]) {
    tick(at + elapsed - now());
    const result = await usage(null);
    assert.equal(result.level, level);
    assert.equal((await reserve()) !== null, level !== "blind");
    if (level === "ok") continue;
    assert.deepEqual(result.notice, { level, event: level + "/" + at + "/" + day });
    assert.deepEqual(await usage(100, "2027-01"), result);
    assert.equal((await ack(result.notice.event)).ok, true);
    assert.equal((await usage(null)).notice, null);
  }
  await usage(100);
  tick(3 * hour);
  assert.equal((await usage(null)).notice.event, "late/" + (now() - 3 * hour) + "/0");
});

test("お金と計測の受領は独立。上限を変えたら、その上限で達した段階を知らせ直す。UTC 月替わりで累計を戻す", async () => {
  const { env, usage, tick, ack, reserve } = fixture();
  const warn = await usage(800_000);
  assert.deepEqual(await usage(null), warn);
  tick(3 * hour);
  assert.deepEqual(await usage(null), warn);
  await ack(warn.notice.event);
  const late = await usage(null);
  assert.equal(late.level, "warn");
  assert.equal(late.notice.level, "late");
  await ack(late.notice.event);
  assert.equal((await usage(null)).notice, null);
  const stop = await usage(1_000_000);
  tick(72 * hour);
  assert.equal((await usage(null)).level, "stop");
  await ack(stop.notice.event);
  assert.equal((await usage(null)).notice.level, "blind");
  env.MONTHLY_LIMIT_MICRO_USD = 1_200_000;
  assert.equal((await usage(null)).level, "blind");
  const raised = { level: "warn", event: "2026-12/warn/1200000" };
  assert.deepEqual(await usage(1), { ok: true, level: "warn", notice: raised });
  await ack(raised.event);
  assert.deepEqual(await usage(1), { ok: true, level: "warn", notice: null });
  env.MONTHLY_LIMIT_MICRO_USD = 2_000_000;
  assert.equal((await usage(null)).level, "ok");
  assert.ok(await reserve());
  env.MONTHLY_LIMIT_MICRO_USD = 1_000_000;
  assert.deepEqual(await usage(null), { ok: true, level: "stop", notice: null });
  tick((31 * 24 - 75) * hour - 1);
  assert.equal((await usage(3_000_000)).level, "halt");
  tick(1);
  assert.equal((await usage(null)).level, "ok");
  assert.equal((await usage(800_000)).notice.event, "2027-01/warn/1000000");
});

test("小さい上限で知らせを試しても、本来の上限に戻したあとの本物は届く", async () => {
  const { env, usage, ack } = fixture();
  env.MONTHLY_LIMIT_MICRO_USD = "1";
  const trial = await usage(25);
  assert.deepEqual(trial.notice, { level: "halt", event: "2026-12/halt/1" });
  await ack(trial.notice.event);
  assert.equal((await usage(25)).notice, null);
  env.MONTHLY_LIMIT_MICRO_USD = "1000000";
  assert.deepEqual(await usage(25), { ok: true, level: "ok", notice: null });
  assert.equal((await usage(3_000_000)).notice.event, "2026-12/halt/1000000");
});

test("運営の口は、受付に届いているいまの値を返すだけで、計測の時計も知らせの台帳も動かさない", async () => {
  const { env, usage, ack, saved, tick, now } = fixture();
  const state = () => manage(env, { action: "relayState" });
  const start = saved();
  assert.deepEqual(await state(), { ok: true, intake: "open", limit: 1_000_000, build: "b1", level: "blind", month: null, spent: null, at: null });
  assert.equal(saved(), start);
  const at = now(), warn = await usage(900_000), before = saved();
  tick(4 * hour);
  Object.assign(env, { INTAKE: "closed", MONTHLY_LIMIT_MICRO_USD: "5000000" });
  assert.deepEqual(await state(), { ok: true, intake: "closed", limit: 5_000_000, build: "b1", level: "late", month: "2026-12", spent: 900_000, at });
  assert.equal(saved(), before);
  await ack(warn.notice.event);
  assert.equal((await manage(env, { action: "relayState", owner: fresh() })).ok, false);
  delete env.MONTHLY_LIMIT_MICRO_USD;
  await assert.rejects(state, /月の上限/);
  env.INTAKE = "open";
  await assert.rejects(() => admission(env, "relayPc"), /月の上限/);
});

test("送信中の段階変化と受領の前後。知らせていない番号では配信を止めない", async () => {
  const { env, usage, ack } = fixture();
  await ack("2026-12/warn/1000000");
  const warning = await usage(800_000);
  const stop = await usage(1_000_000);
  await ack(warning.notice.event);
  assert.deepEqual(await usage(null), stop);
  await ack(stop.notice.event);
  assert.deepEqual(await usage(null), { ok: true, level: "stop", notice: null });
});

test("全体の入場枠は再起動しても直近10秒の決めた件数まで", async () => {
  const { reserve, usage, tick } = fixture();
  await usage(0);
  for (let i = 0; i < 12; i++) assert.ok(await reserve());
  tick(9999);
  assert.equal(await reserve(), null);
  tick(1);
  assert.ok(await reserve());
});

test("初回の開放、未計測、別の名前、接続元の上限なし・変更、試験用の入口をそれぞれ止める", () => {
  const { plan, inputs } = example();
  const closed = emptyPlan();
  assert.equal(closed.host, "relay.zuboland.jp");
  // 公開する場所に、費用の上限と受付の枠の数字を置かない
  assert.deepEqual([closed.monthlyLimitMicroUsd, closed.maxNewPer10s, closed.sourceRateLimit.limit, closed.sourceRateLimit.period], [null, null, null, null]);
  for (const [patch, reason] of [[{ intake: "open" }, "intake"], [{ host: "other.example.org" }, "host"],
    [{ sourceRateLimit: null }, "sourceRateLimit"], [{ sourceRateLimit: { ...closed.sourceRateLimit, limit: 20 } }, "sourceRateLimit"],
    [{ monthlyLimitMicroUsd: 1000 }, "admissionLimit"], [{ maxNewPer10s: 8 }, "budget"],
    [{ monthlyLimitMicroUsd: 1000, maxNewPer10s: 8, sourceRateLimit: { namespaceId: "1", limit: 20, period: 30 } }, "sourceRateLimit"],
    [{ main: "pilot/relay.mjs" }, "schema"]]) {
    const result = checkPlan({ ...closed, ...patch }, { pc: [], hub: [], bundle: null });
    assert.equal(result.closed, false);
    assert.ok(result.blockers.includes(reason), reason);
  }
  const unread = checkPlan({ ...plan, evidence: { ...plan.evidence, firstMeasurement: null } }, inputs);
  assert.equal(unread.ready, false);
  assert.ok(unread.blockers.includes("firstMeasurement"));
  assert.equal(checkPlan({ ...plan, intake: "closed", evidence: { ...plan.evidence, firstMeasurement: null } }, inputs).staged, true);
  const config = configuration(plan, inputs);
  assert.doesNotMatch(JSON.stringify(config), /pilot|Operations|DEV_|TRIAL/i);
  assert.deepEqual(config.relay.ratelimits, [{ name: "SOURCE_LIMIT", namespace_id: "1", simple: { limit: 20, period: 60 } }]);
});

test("運営停止では札の発行と更新を打ち切り、明示の全解除は処理する", async () => {
  let calls = 0;
  const env = { RELAY_STAGE: "production", INTAKE: "closed",
    OWNER_ROOM: { idFromName: (n) => n, get: () => ({ revoke: async () => { calls++; return { ok: true }; } }) } };
  const data = { owner: fresh(), pc: fresh(), runner: false, remote: "control" };
  for (const action of ["relayPc", "relayDevice", "relayEnroll"])
    assert.equal((await manage(env, { action, ...data })).reason, "disabled");
  assert.equal((await manage(env, { action: "relayClear", ...data })).ok, true);
  assert.equal(calls, 1);
});

test("運用時の接続ログは保持0件。記録の項目の検査は維持する", () => {
  const log = makeLog({ now: Date.now }, { keep: 0 });
  log.write("connect", { result: "ok", id: fresh() });
  assert.equal(log.lines.length, 0);
  for (const name of ["message", "ticket", "secret", "ip", "scope", "authorization"]) {
    const value = fresh();
    assert.throws(() => log.write("connect", { [name]: value }), (e) => e.message === "記録できない項目");
  }
});
