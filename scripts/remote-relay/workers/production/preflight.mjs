// ローカルの候補だけを読む。設定値・鍵・外部アカウントにアクセスする機能や配置機能は持たない。
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { levels } from "./intake.mjs";
import { trustFrom } from "../../ticket.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pcRoot = resolve(here, "../../../..");
const template = JSON.parse(readFileSync(join(here, "plan.template.json"), "utf8"));
const fields = ["intake", "host", "relayId", "currentKid", "publicKeys", "monthlyLimitMicroUsd", "maxNewPer10s",
  "sourceRateLimit", "deviceBundleSha256", "evidence"];
const required = ["ownerScreen", "operatorAndMoney", "monthlyLimitAndCycle", "usageFeedAndNoticeDelivery", "firstMeasurement",
  "capacityAndRateLimits", "managementSecretProvisioned", "isolatedSignerAndRestore", "backupAndSql0764",
  "hubEntitlementsAndRevocation", "realDeviceAcceptance", "retentionAndDisclosure", "closedRolloutAndRollback"];
const afterPlacing = ["intake", "usageFeedAndNoticeDelivery", "firstMeasurement", "managementSecretProvisioned",
  "isolatedSignerAndRestore", "closedRolloutAndRollback", "realDeviceAcceptance"];
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const label = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const relayHost = "relay.zuboland.jp";
const exact = (obj, names) => obj && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).length === names.length && names.every((k) => Object.hasOwn(obj, k));

// 配られるのはコミットした内容。作業フォルダにだけある物や、直しかけの物で合格にしない。
function committed(repo, path) {
  try {
    return execFileSync("git", ["-C", repo, "show", "HEAD:" + path],
      { maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** 中継は作業フォルダのファイルから配る。コミットしていない変更があると、点検した物と配る物が違う */
export const unfinished = (pc) => git(pc, "status", "--porcelain", "--", "scripts/remote-relay") !== "";

/** 端末用の2ファイルをこの順につないだ指紋。片方だけ古い組み合わせも見つける */
export const pageFiles = ["relay.mjs", "uc_device_noise_bg.wasm"];
export const bundleHash = (files) => files.reduce((hash, file) => hash.update(file), createHash("sha256")).digest("hex");

function hosts(source, pattern) {
  const match = source?.toString("utf8").match(pattern);
  if (!match) throw new Error("許可先を読めません");
  const list = match[1].trim().replace(/,$/, "");
  if (!list) return [];
  return list.split(",").map((s) => {
    const item = s.trim().match(/^(['"])([a-z0-9.-]+)\1$/);
    if (!item) throw new Error("許可先の形式を確認してください");
    return item[2];
  });
}

export function releaseInputs(hub, pc = pcRoot) {
  const files = pageFiles.map((name) => committed(hub, "public/unicrew-relay/v1/" + name));
  return {
    pc: hosts(committed(pc, "src-tauri/src/remote_relay/dest.rs"), /^pub const RELAY_HOSTS:[^=]+=\s*&\[([^\]]*)\]/m),
    hub: hosts(committed(hub, "src/lib/unicrew/relay.ts"), /^const allowedHosts:[^=]+=\s*\[([^\]]*)\]/m),
    bundle: files.every(Boolean) ? bundleHash(files) : null,
  };
}

const numbers = (plan) => [plan.monthlyLimitMicroUsd, plan.maxNewPer10s, plan.sourceRateLimit?.limit, plan.sourceRateLimit?.period];

// 各証拠は承認番号や検証記録の参照だけ。番号が存在することと、本人の承認を受けたことは別に確認する。
export function checkPlan(plan, inputs) {
  const blockers = [];
  if (!exact(plan, fields) || !exact(plan.evidence, required)) {
    if (!plan?.sourceRateLimit) blockers.push("sourceRateLimit");
    if (!plan?.evidence?.firstMeasurement) blockers.push("firstMeasurement");
    return { closed: false, staged: false, pilot: false, ready: false, blockers: ["schema", ...blockers] };
  }
  if (plan.intake !== "open" || !plan.evidence.firstMeasurement) blockers.push("intake");
  if (plan.host !== relayHost || !label(plan.relayId)) blockers.push("host");
  const rate = plan.sourceRateLimit;
  const named = !!exact(rate, ["namespaceId", "limit", "period"]) && typeof rate.namespaceId === "string" &&
    /^[1-9][0-9]{0,8}$/.test(rate.namespaceId);
  if (!named || !positive(rate.limit) || rate.limit > 1000 || ![10, 60].includes(rate.period)) blockers.push("sourceRateLimit");
  if (levels(null, Date.now(), plan.monthlyLimitMicroUsd).level !== "blind") blockers.push("initialBlind");
  if (inputs.pc.length !== 1 || inputs.pc[0] !== plan.host) blockers.push("pcHost");
  if (inputs.hub.length !== 1 || inputs.hub[0] !== plan.host) blockers.push("hubHost");
  if (!/^[0-9a-f]{64}$/.test(plan.deviceBundleSha256) || inputs.bundle !== plan.deviceBundleSha256)
    blockers.push("deviceBundle");
  if (!positive(plan.monthlyLimitMicroUsd)) blockers.push("budget");
  if (!positive(plan.maxNewPer10s) || plan.maxNewPer10s > 1000) blockers.push("admissionLimit");
  const keys = plan.publicKeys;
  if (!Array.isArray(keys) || !label(plan.currentKid) ||
      keys.some((k) => !exact(k, ["kty", "crv", "alg", "use", "kid", "x"]) || !label(k.kid) || k.use !== "sig") ||
      trustFrom({ keys }).size !== keys.length || !keys.some((k) => k.kid === plan.currentKid)) blockers.push("publicKeys");
  for (const name of required) {
    const ref = plan.evidence[name];
    if (typeof ref !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{2,95}$/.test(ref) ||
      (ref.startsWith("sample-") && !inputs.fixture)) blockers.push(name);
  }
  // ひな形はだれでも読めるので、費用の上限と受付の枠の数字を書かない（null）。実際の値は手元の設定案にだけ、全部そろえて入れる
  const unset = numbers(plan).every((n) => n === null);
  const closed = plan.intake === "closed" && plan.host === relayHost && plan.relayId === null && plan.currentKid === null &&
    [inputs.pc, inputs.hub].every((list) => !list.length || (list.length === 1 && list[0] === relayHost)) &&
    Array.isArray(keys) && !keys.length && named && plan.evidence.firstMeasurement === null &&
    (unset || !["sourceRateLimit", "initialBlind", "budget", "admissionLimit"].some((name) => blockers.includes(name)));
  // ホストと管理口を先に固定し、停止状態で復旧と取り消しを確かめる段階。置いた後でないと作れない記録は、まだ無くてよい
  const staged = plan.intake === "closed" && blockers.every((name) => afterPlacing.includes(name));
  // 実機での受入は、中継を開けないと確かめられない。閉鎖中の計測と復旧の確認まで済み、受入だけが残る段階（UNIHUB は本人だけに絞る）
  const pilot = blockers.every((name) => name === "realDeviceAcceptance");
  return { closed, staged, pilot, ready: blockers.length === 0, blockers };
}

// 名前と結線だけ。構成を保存・送信しない。試験入口、試験用の鍵の部屋、管理用と署名用の秘密は含めない。
// 受付の開け閉め（INTAKE）と月の上限（MONTHLY_LIMIT_MICRO_USD）も含めない。動いている間に1つずつ変える値なので、
// 置く操作では触らず、受付の Worker の秘密の値として入れる。まだ無ければ、受付は閉じている。
export function configuration(plan, inputs) {
  const { closed, staged, pilot, ready } = checkPlan(plan, inputs);
  if (!closed && !staged && !pilot && !ready) throw new Error("配置前の確認が残っています");
  if (numbers(plan).includes(null)) throw new Error("費用の上限と受付の枠が決まっていません");
  const base = {
    compatibility_date: "2026-06-01", compatibility_flags: ["nodejs_compat"], send_metrics: false,
    workers_dev: false, preview_urls: false, observability: { enabled: false },
  };
  const vars = { RELAY_STAGE: "production", RELAY_ID: plan.relayId ?? "" };
  const signer = { ...base, name: "uc-relay-signing", main: "signer.mjs", routes: [],
    vars: { ...vars, CURRENT_KID: plan.currentKid ?? "", TRUSTED_JWKS: { keys: plan.publicKeys } } };
  const relay = {
    ...base, name: "uc-relay-intake", main: "entry.mjs",
    routes: ready || pilot || staged ? [{ pattern: plan.host, custom_domain: true }] : [],
    services: [{ binding: "SIGNER", service: signer.name }],
    ratelimits: [{ name: "SOURCE_LIMIT", namespace_id: plan.sourceRateLimit.namespaceId,
      simple: { limit: plan.sourceRateLimit.limit, period: plan.sourceRateLimit.period } }],
    durable_objects: { bindings: [
      { name: "PC_ROOM", class_name: "PcRoom" }, { name: "OWNER_ROOM", class_name: "OwnerRoom" },
      { name: "ADMISSION", class_name: "Admission" },
    ] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["PcRoom", "OwnerRoom", "Admission"] }],
    vars: { ...vars, RELAY_HOST: plan.host ?? "", RELAY_MANAGEMENT: "1",
      MAX_TTL_MS: 300_000, HELLO_WAIT_MS: 10_000, MAX_WAITING: 16, MAX_PER_PC: 8, PER_SEC: 50, MAX_NEW_PER_10S: plan.maxNewPer10s },
  };
  const wiring = [relay.main, signer.main, relay.services, relay.durable_objects, relay.migrations,
    Object.keys(relay.vars), Object.keys(signer.vars)];
  if (/pilot|fixture|TrialControl|TrialMeter|DEV_|Operations/i.test(JSON.stringify(wiring)))
    throw new Error("非公開試験の設定が含まれています");
  return { relay, signer };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, hub, file, ...other] = process.argv.slice(2);
    if (!hub || other.length || !["--closed", "--staged", "--pilot", "--ready"].includes(mode)) throw new Error();
    const plan = file ? JSON.parse(readFileSync(file, "utf8")) : template;
    const inputs = releaseInputs(resolve(hub));
    const result = checkPlan(plan, inputs);
    const dirty = unfinished(pcRoot);
    const ok = result[mode.slice(2)] && !dirty;
    if (dirty) result.blockers.push("uncommitted");
    if (!["--pilot", "--ready"].includes(mode) && plan.intake !== "closed" && !result.blockers.includes("intake")) result.blockers.push("intake");
    if (ok && plan !== template) configuration(plan, inputs);
    console.log(ok ? "OK" : "NOT READY", "closed=" + result.closed, "ready=" + result.ready,
      "remaining=" + result.blockers.join(","),
      ...[["pc", pcRoot], ["hub", resolve(hub)]].map(([name, repo]) => name + "=" + git(repo, "rev-parse", "--short=12", "HEAD")));
    if (!ok) process.exitCode = 1;
  } catch {
    console.error("ERROR 許可先・端末ファイル・設定の形式を確認してください");
    process.exitCode = 2;
  }
}
