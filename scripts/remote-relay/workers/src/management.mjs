// UNIHUB のサーバー専用。ブラウザ・PC から本人の番号、区分、制限を直接受け取らない。
// 台帳・使用中の PC・登録の決まりは、試験の口と同じ本人の部屋を使う。
import { createHash } from "node:crypto";
import { stubs, clockOf, num } from "./env.mjs";
import { admission, control, limitOf, validEvent, validReading } from "../production/intake.mjs";

const id = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
const fingerprint = (key) => {
  if (!id(key)) return null;
  const raw = Buffer.from(key, "base64url");
  return raw.length === 32 && raw.toString("base64url") === key ? createHash("sha256").update(raw).digest("base64url") : null;
};
const denied = (reason = "refused") => ({ ok: false, reason });
function plan(info) {
  const pcs = info.pcs.length;
  return { pcs, limit: info.limit, runner: info.plan === "runner", choose: info.limit !== null && pcs > info.limit };
}

export async function manage(env, input) {
  const { action, owner, runner, remote, pc, publicKey, binding, access, device, pcs, remove } = input ?? {};
  // 計測と退会は、本人の区分が無くても受付を閉じていても扱う。
  if (action === "relayUsage") {
    if (Object.keys(input).length !== 2 || !validReading(input.reading)) return denied();
    return control(env).usage(input.reading, limitOf(env));
  }
  // 運営の道具が、動いている受付のいまの値を読む。何も変えない。
  if (action === "relayState") {
    if (Object.keys(input).length !== 1) return denied();
    const limit = limitOf(env);
    return { ok: true, intake: env.INTAKE, limit, build: env.OPS_BUILD ?? null, ...await control(env).state(limit) };
  }
  if (action === "relayNoticed") {
    if (Object.keys(input).length !== 2 || !validEvent(input.event)) return denied();
    return control(env).acknowledge(input.event);
  }
  if (action === "relayForget") {
    if (Object.keys(input).length !== 2 || !id(owner)) return denied();
    return stubs(env).owner(owner).forget({ owner });
  }
  // 明示の全切断は契約・組織の状態に関係なく反映し、区分を変えない。既に外した PC は処理済み。
  // remove＝サインアウト・PC を外したとき。端末に取り消しを伝えてから登録も消し、台数の枠を空ける。
  if (action === "relayClear" && id(owner) && id(pc)) {
    const room = stubs(env).owner(owner);
    const r = await room.revoke({ pc });
    if (r.ok === false && r.why !== "not_registered") return denied();
    if (remove === true) await room.removePc({ owner, pc });
    return { ok: true };
  }
  if (!id(owner) || typeof runner !== "boolean" || !["control", "view", "off"].includes(remote)) return denied();
  const mode = await admission(env, action);
  if (mode === "closed" || (mode === "renew" && action === "relayEnroll")) return denied("disabled");
  const s = stubs(env);
  const room = s.owner(owner);
  const relayId = env.RELAY_ID ?? "relay-0";
  const now = clockOf(env).now();
  const max = num(env.MAX_TTL_MS, 600_000);
  const limits = { pc, remote: remote !== "off", control: remote === "control" };
  await room.setPlan({ plan: runner ? "runner" : "free" });
  // UNIHUB に登録が残っている PC。形が違えば使わない（何も外さない）
  const live = Array.isArray(input.live) && input.live.every(id) ? input.live : undefined;
  if (action === "relayList" || action === "relayChoose") {
    if (live) await room.trim({ owner, live });
    if (action === "relayChoose") {
      const current = await room.info();
      if (!plan(current).choose || !Array.isArray(pcs) || pcs.length !== current.limit ||
        !pcs.every(id) || new Set(pcs).size !== pcs.length || !(await room.choosePcs({ pcs })).ok) return denied();
    }
    const info = await room.info();
    const list = await Promise.all(info.pcs.map(async (pc) => {
      let online = false;
      try {
        online = await s.pc(pc).connected({ pc, owner }) === true;
      } catch {
        // 1台の問い合わせが失敗してもほかの PC の一覧と解除を使えるようにする。
      }
      return { pc, usable: info.usable.includes(pc), online, devices: await room.registeredDevices({ pc }) };
    }));
    return { ok: true, plan: plan(info), list };
  }
  if (!id(pc)) return denied();
  if (action === "relayPc") {
    if (remote === "off" || !id(binding) || fingerprint(publicKey) !== pc) return denied();
    if (mode === "renew" && !(await s.pc(pc).connected({ pc, owner }))) return denied("disabled");
    const jwks = await s.keys().jwks();
    if (!jwks.keys.length) return denied("disabled");
    const enrolled = await room.addPc({ owner, pc, binding, live });
    if (!enrolled.ok) return denied(enrolled.why === "pc_limit" ? "capacity" : "refused");
    if ((await room.syncLimits(limits)).ok === false) return denied();
    const ticket = await s.keys().issue({ pc, relay: relayId, registration: enrolled.registration, device: "-", role: "pc", gen: 0, exp: now + Math.min(300_000, max) });
    return ticket ? { ok: true, ticket, relayId, jwks, plan: plan(await room.info()) } : denied("disabled");
  }
  if (await s.pc(pc).ownerOf() !== owner) return denied();
  if (action === "relayRemove") {
    const r = await room.removePc({ owner, pc });
    return r.removed ? { ok: true } : denied();
  }
  if (action === "relayRevoke" && id(device)) {
    const r = await room.revoke({ pc, device });
    return r.ok === false ? denied() : { ok: true };
  }
  if (remote === "off") return denied();
  const gate = await room.gate({ pc });
  // 台数の選び直しが止めるのは、新しい端末の接続。接続中の同じ端末は札を更新できる。
  const renewing = !gate.ok && gate.why === "choose_pcs" && action === "relayDevice";
  if (!gate.ok && !renewing) return denied(gate.why === "choose_pcs" ? "choose_pcs" : "refused");
  const enrolled = fingerprint(publicKey);
  if (!enrolled || (await room.syncLimits(limits)).ok === false) return denied();
  if (action === "relayEnroll" && (access === "view" || (access === "control" && limits.control))) {
    const result = await room.enroll({ pc, device: enrolled, public: publicKey, access });
    return result.ok ? { ok: true, device: enrolled } :
      denied(result.why === "too_many_today" ? "daily" : result.why === "device_limit" ? "device_limit" : "refused");
  }
  if (action !== "relayDevice") return denied();
  if (!(await room.registeredDevices({ pc })).some((d) => d.id === enrolled)) return denied("revoked");
  const permitted = await s.pc(pc).permitted({ owner, pc, device: enrolled, renewing: renewing || mode === "renew" });
  if (mode === "renew" && (permitted === "offline" || permitted === null)) return denied("disabled");
  if (permitted === "offline") return denied(renewing ? "choose_pcs" : "offline");
  if (permitted === null) return denied(renewing ? "choose_pcs" : "pending");
  const ticket = await s.keys().issue({ pc, relay: relayId, device: enrolled, ...permitted, exp: now + Math.min(60_000, max) });
  return ticket ? { ok: true, ticket } : denied("disabled");
}
