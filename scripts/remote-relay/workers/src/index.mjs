// 管理の Worker（入口）。することは次だけ。本文・AI のトークンは通らない（中身は暗号文のまま PC の部屋が運ぶ）。
// - 線の振り分け：/pc/<PC の番号>（PC から）・/ws/<PC の番号>（端末から）を、その PC の部屋（PC 1台に1つ）へ回す
// - 偽の管理の口（HUB_HTTP=1 と HUB_TOKEN があるときだけ）：信頼の一覧と札。道の名前と合い言葉は、手元だけの仮の形
//   （本番では、サインインした本人の登録済みの PC・端末にだけ出すもの。ここでは「だれかが登録した PC か」だけを見る）
// - 試験の操作（DEV_CONTROL=1 と DEV_TOKEN があるときだけ）：時計を止める・何でも札を作る・部屋の中を見る
// - 管理の代わりの操作（DEV_CONTROL=admin と DEV_TOKEN があるときだけ）：外に置いて試すときの、限った口。
//   できるのは、PC の登録と取り消し・鍵の掛け替え・部屋の数を見る・登録済みの PC の札を出す、だけ
//   （札は、この中継・その PC のいまの世代・設定の上限までの期限）。
//   時計を止める・何でも札を作る・形をそのまま PC へ渡す・押し出しをわざと失敗させる、は受けない
// 既定では、線の振り分けのほかは何も開かない。鍵（DEV_KEYS=1）が無ければ、どの札も通らない。
import { ID_RE } from "../../room-core.mjs";
import { sourceKey } from "../production/source.mjs";
import { manage } from "./management.mjs";
import { control, limitOf, production } from "../production/intake.mjs";
import { pageAsset } from "../../device-page/assets.mjs";
import { clockOf, devMode, devState, num, stubs } from "./env.mjs";

export { Keys } from "./keys.mjs";
export { OwnerRoom } from "./owner-room.mjs";
export { PcRoom } from "./pc-room.mjs";

const empty = (status) => new Response(null, { status });
// 受付の開け閉めは、返事の頭（x-uc-intake）でも答える。番号だけでは、故障や Cloudflare が返す 503・429 と見分けられない
const gate = (status, intake, more) => new Response(null, { status, headers: { "x-uc-intake": intake, ...more } });
const limited = (seconds) => gate(429, "open", { "retry-after": String(seconds) });
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
// 合い言葉が設定に無いときは、どの値も通さない（「Bearer undefined」のような値で通る道を作らない）
const bearer = (req, token) => typeof token === "string" && token !== "" && req.headers.get("authorization") === `Bearer ${token}`;

/** 札の中身（偽の UNIHUB＝hub.mjs と同じ並び） */
const pcClaims = (pc, relay, exp) => ({ pc, relay, device: "-", role: "pc", gen: 0, exp });
const deviceClaims = (pc, relay, device, gen, exp) => ({ pc, relay, device, gen, exp });

async function hubHttp(req, env, u) {
  if (req.method !== "GET") return empty(405);
  const s = stubs(env);
  if (u.pathname === "/hub/jwks") return json(await s.keys().jwks());
  if (u.pathname !== "/hub/pc-ticket" && u.pathname !== "/hub/device-ticket") return empty(404);
  if (!bearer(req, env.HUB_TOKEN)) return empty(401);
  const pc = u.searchParams.get("pc") ?? "";
  if (!ID_RE.test(pc)) return empty(400);
  const device = u.searchParams.get("device") ?? "";
  if (u.pathname === "/hub/device-ticket" && !ID_RE.test(device)) return empty(400);
  // だれも登録していない PC の札は出さない
  if (!(await s.pc(pc).ownerOf())) return json({ why: "not_registered" }, 403);
  const now = clockOf(env).now();
  const relay = env.RELAY_ID ?? "relay-0";
  const max = num(env.MAX_TTL_MS, 10 * 60_000);
  const ticket =
    u.pathname === "/hub/pc-ticket"
      ? await s.keys().issue(pcClaims(pc, relay, now + Math.min(num(env.PC_TICKET_TTL_MS, 5 * 60_000), max)))
      : await s.keys().issue(deviceClaims(pc, relay, device, await s.pc(pc).gen({ pc }), now + Math.min(num(env.DEVICE_TICKET_TTL_MS, 60_000), max)));
  return ticket ? json({ ticket }) : empty(503);
}

/** 本人の部屋に対して、試験の操作から呼べる口 */
const OWNER_CALLS = new Set(["info", "setPlan", "addPc", "removePc", "choosePcs", "gate", "revoke", "setLimits", "enroll", "state"]);

/**
 * 管理の代わりの口（DEV_CONTROL=admin）で受ける操作。
 * ここに無い操作（clock・failPush・ticket・raw・signed）は、試験の操作（DEV_CONTROL=1）でだけ受ける
 */
const ADMIN_OPS = new Set(["ping", "kid", "jwks", "rotate", "room", "owner", "ownerOf", "pcTicket", "deviceTicket"]);
const CLOSED = "この置き方では受けない操作";

/** 外に置く口では、部屋の名前になる PC の番号の形を先に見る（形の違う名前の部屋を作らせない） */
const adminShape = (m) =>
  [m.pc, m.args?.pc, ...(Array.isArray(m.args?.pcs) ? m.args.pcs : [])].filter((v) => v !== undefined).every((v) => typeof v === "string" && ID_RE.test(v));

/** 札の期限までの長さ（ms）。頼まれた長さ（正の数。無ければ既定）を、設定の上限で切る */
const ttlOf = (env, asked, fallback) => {
  if (asked !== undefined && !(Number.isFinite(asked) && asked > 0)) throw new Error("期限の長さは正の数");
  return Math.min(asked ?? fallback, num(env.MAX_TTL_MS, 10 * 60_000));
};

/** だれかが登録した PC か（番号の形も見る） */
const registered = async (s, pc) => typeof pc === "string" && ID_RE.test(pc) && Boolean(await s.pc(pc).ownerOf());

/** 操作の口。POST /dev/op に { op, … }。返事は { ok: true, value } か { ok: false, error }。mode＝"full"（試験の操作を全部）か "admin"（管理の代わりだけ） */
async function devOp(env, m, mode) {
  if (mode !== "full") {
    if (!ADMIN_OPS.has(m?.op)) throw new Error(CLOSED);
    if (!adminShape(m)) throw new Error("PC の番号の形が違う");
  }
  const s = stubs(env);
  const clock = clockOf(env);
  const relay = env.RELAY_ID ?? "relay-0";
  switch (m.op) {
    case "ping":
      return true;
    case "pcTicket": {
      // 管理が出すのと同じ決まりの札：登録済みの PC にだけ・この中継・期限は設定の上限まで
      if (!(await registered(s, m.pc))) throw new Error("登録していない PC");
      return s.keys().issue(pcClaims(m.pc, relay, clock.now() + ttlOf(env, m.ttl, num(env.PC_TICKET_TTL_MS, 5 * 60_000))));
    }
    case "deviceTicket": {
      // 中継と世代は選ばせない（この中継・その PC のいまの世代）
      if (m.gen !== undefined || m.relay !== undefined) throw new Error(CLOSED);
      if (typeof m.device !== "string" || !ID_RE.test(m.device)) throw new Error("端末の番号の形が違う");
      if (!(await registered(s, m.pc))) throw new Error("登録していない PC");
      const exp = clock.now() + ttlOf(env, m.ttl, num(env.DEVICE_TICKET_TTL_MS, 60_000));
      return s.keys().issue(deviceClaims(m.pc, relay, m.device, await s.pc(m.pc).gen({ pc: m.pc }), exp));
    }
    case "clock":
      devState.fixed = Number.isFinite(m.now) ? m.now : null;
      return devState.fixed;
    case "failPush":
      devState.failPush = Number.isInteger(m.n) ? m.n : 0;
      return devState.failPush;
    case "ticket": {
      // 何でも札を作る（期限切れ・別の中継・古い世代を試す）
      const exp = clock.now() + m.ttl;
      if (m.role === "pc") return s.keys().issue(pcClaims(m.pc, m.relay ?? relay, exp));
      return s.keys().issue(deviceClaims(m.pc, m.relay ?? relay, m.device, m.gen ?? (await s.pc(m.pc).gen({ pc: m.pc })), exp));
    }
    case "kid":
      return s.keys().currentKid();
    case "jwks":
      return s.keys().jwks();
    case "rotate":
      return s.keys().rotate(m.what);
    case "room":
      return s.pc(m.pc).devInfo({ pc: m.pc });
    case "raw":
      return s.pc(m.pc).devRaw({ pc: m.pc, message: m.message });
    case "signed": {
      const [message] = (await s.keys().signOwner(m.pc, [m.message])) ?? [];
      return s.pc(m.pc).devRaw({ pc: m.pc, message });
    }
    case "owner":
      if (!OWNER_CALLS.has(m.call) || !ID_RE.test(m.owner ?? "")) throw new Error("知らない操作");
      return s.owner(m.owner)[m.call]({ ...(m.args ?? {}), owner: m.owner });
    case "ownerOf":
      return s.pc(m.pc).ownerOf();
    default:
      throw new Error("知らない操作");
  }
}

async function dev(req, env, u, mode) {
  if (!bearer(req, env.DEV_TOKEN)) return empty(401);
  if (req.method !== "POST" || u.pathname !== "/dev/op") return empty(404);
  let m;
  try {
    m = await req.json();
  } catch {
    return empty(400);
  }
  try {
    return json({ ok: true, value: (await devOp(env, m, mode)) ?? null });
  } catch (e) {
    return json({ ok: false, error: String(e?.message ?? e) });
  }
}

const worker = {
  async fetch(req, env) {
    const u = new URL(req.url);
    const [, kind, id, more] = u.pathname.split("/");
    if (u.pathname === "/manage" && env.RELAY_MANAGEMENT === "1" && env.RELAY_MANAGEMENT_TOKEN) {
      if (req.method !== "POST" || u.search || req.headers.has("origin") || req.headers.has("cookie")) return empty(404);
      if (!bearer(req, env.RELAY_MANAGEMENT_TOKEN)) return empty(401);
      if (Number(req.headers.get("content-length")) > 4096) return empty(413);
      let input;
      try {
        input = await req.json();
      } catch {
        return json({ ok: false, reason: "refused" }, 403);
      }
      try {
        const result = await manage(env, input);
        return json(result, result.ok ? 200 : 403);
      } catch {
        return json({ ok: false, reason: "retry" }, 503);
      }
    }
    if (kind === "device" && env.DEVICE_PAGE && u.hostname === "127.0.0.1" && u.port) {
      const asset = pageAsset(req.method, u.pathname, u.port);
      if (!asset) return empty(404);
      const res = await env.DEVICE_PAGE.fetch(new URL("/" + asset.name, u.origin).href);
      return res.status === 200 ? new Response(res.body, { headers: asset.headers }) : empty(404);
    }
    if (kind === "ws" || kind === "pc") {
      if (more !== undefined || !ID_RE.test(id ?? "")) return empty(404);
      if (req.method !== "GET" || req.headers.get("upgrade")?.toLowerCase() !== "websocket") return empty(426);
      if (production(env)) {
        if (env.INTAKE !== "open") return gate(503, "closed");
        if (typeof env.SOURCE_LIMIT?.limit !== "function") return empty(503);
        const key = sourceKey(req.headers.get("cf-connecting-ip"));
        const result = await env.SOURCE_LIMIT.limit({ key });
        if (result?.success === false) return limited(60);
        if (result?.success !== true) return empty(503);
        // 部屋を起こす前に全体の入場枠を取る。名乗りの残り時間には転送時間も含める。
        const at = await control(env).reserve(limitOf(env));
        if (at === null) return limited(10);
        if (!Number.isSafeInteger(at)) return empty(503);
        const forwarded = new Request(req.url, { headers: { upgrade: "websocket" } });
        forwarded.headers.set("x-uc-admitted", String(at));
        return stubs(env).pc(id).fetch(forwarded);
      }
      return stubs(env).pc(id).fetch(req);
    }
    if (kind === "hub") return env.HUB_HTTP === "1" && env.HUB_TOKEN ? hubHttp(req, env, u) : empty(404);
    if (kind === "dev") {
      const mode = devMode(env);
      return mode && env.DEV_TOKEN ? dev(req, env, u, mode) : empty(404);
    }
    return empty(404);
  },
};

export default worker;
