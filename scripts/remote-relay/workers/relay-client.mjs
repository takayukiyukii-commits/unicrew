// Workers の形の中継を「どう置くか」と「操作の口（/dev/op）をどう呼ぶか」の、置き場所によらない部分。
// 手元の wrangler dev（driver.mjs）と、外に置いた中継（remote.mjs）が同じものを使う＝同じ置き方・同じ操作・同じ返事。
// ここは何も起こさない・どこへもつながない（つなぐのは、呼び手が渡した入口だけ）。
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { issueWith } from "../ticket.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 置く設定（wrangler.jsonc）を読む。入口の台本は絶対の道にする（wrangler は作業の場所へ移って動くため） */
export function baseConfig() {
  const config = JSON.parse(
    readFileSync(join(HERE, "wrangler.jsonc"), "utf8")
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n"),
  );
  config.main = join(HERE, config.main);
  return config;
}

/**
 * 置くときに渡す値（vars）のうち、口を開ける値を除いたもの：中継の番号と、上限の数（指定したものだけ）。
 * 口を開ける値（DEV_CONTROL・DEV_TOKEN・DEV_KEYS・HUB_HTTP・HUB_TOKEN）は、呼び手が自分の置き方に合わせて足す
 * @param {{ perSec?: number, maxPerPc?: number, perDay?: number, keep?: number, maxTtlMs?: number, helloWaitMs?: number, maxWaiting?: number,
 *   hubTicketTtl?: number, hubDeviceTicketTtl?: number }} o
 * @param {string} relayId
 */
export function limitVars(o, relayId) {
  const vars = { RELAY_ID: relayId };
  for (const [name, v] of [
    ["PER_SEC", o.perSec],
    ["MAX_PER_PC", o.maxPerPc],
    ["PER_DAY", o.perDay],
    ["KEEP", o.keep],
    ["MAX_TTL_MS", o.maxTtlMs],
    ["HELLO_WAIT_MS", o.helloWaitMs],
    ["MAX_WAITING", o.maxWaiting],
    ["PC_TICKET_TTL_MS", o.hubTicketTtl],
    ["DEVICE_TICKET_TTL_MS", o.hubDeviceTicketTtl],
  ])
    if (Number.isFinite(v)) vars[name] = String(v);
  return vars;
}

/**
 * 操作の口を呼ぶ道具。
 * @param {{ base: string, devToken: string, relayId: string, admin?: boolean, owner?: string, now?: number }} c
 *   base＝中継の入口（例 http://127.0.0.1:8787・https://<名前>）。devToken＝操作の口の合い言葉。
 *   admin＝管理の代わりの口（DEV_CONTROL=admin）か。now＝時計を止めて始める値（全部の操作を受ける口だけ）
 * @returns op＝操作を1つ頼む／prepare＝口が開いたあとの支度／api＝試験が使う操作（backend.mjs の形）
 */
export function relayClient(c) {
  const admin = c.admin === true;
  const relayId = c.relayId;
  const OWNER = c.owner ?? "o-dev";
  let fixed = Number.isFinite(c.now) ? c.now : null;
  if (admin && fixed !== null) throw new Error("管理の代わりの口では時計を止められない（now を渡さない）");
  /** この起動で触った PC（記録を集めるときに使う） */
  const seen = new Set();
  let registered = new Set();

  async function op(m) {
    const r = await fetch(`${c.base}/dev/op`, {
      method: "POST",
      headers: { authorization: `Bearer ${c.devToken}`, "content-type": "application/json" },
      body: JSON.stringify(m),
    });
    if (r.status !== 200) throw new Error(`試験の操作が通らない（${r.status}）`);
    const v = await r.json();
    if (!v.ok) throw new Error(v.error);
    return v.value;
  }

  const ownerCall = (owner, call, args = {}) => op({ op: "owner", owner, call, args });

  /** 口が開いたあとの支度：止めた時計を入れ、試験の既定の本人を台数の上限なしにし、登録済みの PC を覚える */
  async function prepare() {
    if (fixed !== null) await op({ op: "clock", now: fixed });
    // 試験の既定の本人（o-dev）は、台数の上限なし（台数の試験は、別の本人を作って確かめる）
    await ownerCall(OWNER, "setPlan", { plan: "runner" });
    registered = new Set((await ownerCall(OWNER, "info")).pcs);
  }

  const ensure = async (pc) => {
    seen.add(pc);
    if (registered.has(pc)) return;
    const r = await ownerCall(OWNER, "addPc", { pc });
    if (!r.ok) throw new Error(`PC を登録できない（${r.why}）`);
    registered.add(pc);
  };
  const now = () => fixed ?? Date.now();
  const room = (pc) => op({ op: "room", pc });
  const write = (call) => async (m) => {
    await ensure(m.pc);
    return ownerCall(OWNER, call, m);
  };

  const api = {
    now,
    /** 止めた時計を進める */
    async advance(ms) {
      if (fixed === null) throw new Error("時計を止めて始めていない（now を渡す）");
      fixed += ms;
      await op({ op: "clock", now: fixed });
    },
    /** その PC を、試験の既定の本人に登録する（偽の管理の口は、登録した PC にだけ札を出す） */
    registerPc: ensure,
    /** 開けている口："full"＝試験の操作を全部／"admin"＝管理の代わりの操作だけ */
    control: admin ? "admin" : "full",
    pcTicket: async ({ pc, ttl = 5 * 60_000 }) => {
      await ensure(pc);
      return admin ? op({ op: "pcTicket", pc, ttl }) : op({ op: "ticket", role: "pc", pc, ttl });
    },
    deviceTicket: ({ pc, device, ttl = 60_000, gen, relay }) => {
      seen.add(pc);
      // 管理の代わりの口は、中継と世代を選ばせない（渡せば、口の側が断る）
      return op({ op: admin ? "deviceTicket" : "ticket", pc, device, ttl, gen, relay });
    },
    /** いまの kid を名乗るが、別の鍵で署名した札（偽物） */
    forgedTicket: async ({ pc, device }) =>
      issueWith(generateKeyPairSync("ed25519").privateKey, await op({ op: "kid" }), { pc, relay: relayId, device, gen: 0, exp: now() + 60_000 }),
    conns: async (pc) => (await room(pc)).conns,
    ownerRevoke: ({ pc, device = null }) => write("revoke")({ pc, device }),
    ownerState: async ({ pc }) => ({ seq: (await ownerCall(OWNER, "state", { pc })).seq, ...(await room(pc)).obs }),
    ownerRaw: ({ pc, message }) => op({ op: "raw", pc, message }),
    ownerSigned: ({ pc, message }) => op({ op: "signed", pc, message }),
    logLines: async () => {
      const out = [];
      for (const pc of seen) out.push(...(await room(pc)).log);
      return out;
    },
    counts: async () => {
      const sum = { forwarded: 0, refused: 0 };
      for (const pc of seen) {
        const k = (await room(pc)).counts;
        sum.forwarded += k.forwarded;
        sum.refused += k.refused;
      }
      return sum;
    },
    hub: {
      jwks: () => op({ op: "jwks" }),
      rotate: {
        prepare: () => op({ op: "rotate", what: "prepare" }),
        promote: () => op({ op: "rotate", what: "promote" }),
        prune: () => op({ op: "rotate", what: "prune" }),
        currentKid: () => op({ op: "kid" }),
      },
      revoke: write("revoke"),
      setLimits: write("setLimits"),
      enroll: write("enroll"),
      state: (pc) => ownerCall(OWNER, "state", { pc }),
    },
    /** 本人の部屋をそのまま呼ぶ（台数・区分・PC を外す、を確かめる） */
    owner: (id) => ({
      info: () => ownerCall(id, "info"),
      setPlan: (plan) => ownerCall(id, "setPlan", { plan }),
      addPc: (pc) => (seen.add(pc), ownerCall(id, "addPc", { pc })),
      choosePcs: (pcs) => ownerCall(id, "choosePcs", { pcs }),
      gate: (pc) => ownerCall(id, "gate", { pc }),
      // 試験の既定の本人の PC を外したら、次に札を作るときに登録し直せるよう、覚えも消す
      removePc: (pc) => (id === OWNER && registered.delete(pc), ownerCall(id, "removePc", { pc })),
      revoke: (m) => ownerCall(id, "revoke", m),
      state: (pc) => ownerCall(id, "state", { pc }),
    }),
    /** PC の部屋の中（つながっている数・記録・起きた時刻）。試験だけ */
    room,
    op,
  };
  return { op, prepare, api };
}
