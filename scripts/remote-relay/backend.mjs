// 試験と開発で使う「中継の相手」を選ぶ道具。同じ操作の形で、3つの相手のどれかを動かす。
// - node（既定）：手元の中継（relay.mjs）と偽の UNIHUB（hub.mjs）を、このプロセスの中で動かす
// - workers：Workers＋Durable Objects の形の中継を、手元の wrangler dev で起こす（workers/driver.mjs。UC_WRANGLER が要る）
// - remote：外に置いた Workers の形の中継（workers/remote.mjs。置く・消すは UC_REMOTE_PROVIDER の「置く役」に頼む。
//   fake なら手元の偽の相手＝127.0.0.1 だけ・費用 0）。管理の代わりの口だけを使う＝時計を止める・何でも札・形のまま渡す操作は無い
// 選び方：環境変数 UC_RELAY_BACKEND（node／workers／remote）。node と workers は 127.0.0.1 だけ・費用 0。鍵は、どれも合成の値。
// 操作はどれも Promise で返す（Workers の側は、別のプロセスに頼むため）。
import { createHub } from "./hub.mjs";
import { hashId } from "./log.mjs";
import { startRelay } from "./relay.mjs";

const WANT = process.env.UC_RELAY_BACKEND || "node";
if (WANT !== "node" && WANT !== "workers" && WANT !== "remote") throw new Error(`UC_RELAY_BACKEND は node・workers・remote のどれか（いまの値は使えない）`);
/** @type {"node" | "workers" | "remote"} */
export const BACKEND = WANT;

/**
 * 記録の行から、その接続が閉じた理由を引く（いちばん新しいもの）。記録の番号は短いハッシュなので、同じ計算で引く。閉じた跡が無ければ null
 * @param {string[]} lines
 * @param {string} conn
 */
function closeResult(lines, conn) {
  const id = hashId(conn);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const r = JSON.parse(lines[i]);
    if (r.kind === "close" && r.id === id) return r.result ?? null;
  }
  return null;
}

/**
 * 中継を1つ起こす。
 * @param {{ port?: number, relayId?: string, now?: number, perSec?: number, maxPerPc?: number, perDay?: number, keep?: number,
 *   helloWaitMs?: number, maxWaiting?: number, maxTtlMs?: number, hubHttp?: boolean, hubToken?: string, hubTicketTtl?: number, hubDeviceTicketTtl?: number,
 *   storePath?: string, pageDir?: string, persist?: string, lagMs?: number }} [o]
 *   now＝時計を止めて始める値（advance で進める）。storePath は node だけ、persist は workers だけ。pageDir は手元の両方
 *   lagMs（node だけ・試験だけ）＝中継と偽の UNIHUB の時計を、その分だけ遅らせる（PC の時計とのずれを作って、札の期限の境目を再現する）
 */
export async function startBackend(o = {}) {
  const b = await start(o);
  // その接続が閉じた理由（どちらの相手でも、記録の行から同じ引き方をする）。閉じたことだけでなく「なぜ閉じたか」を試験が確かめるのに使う
  if (b.logLines) b.closeOf = async (conn) => closeResult(await b.logLines(), conn);
  return b;
}

async function start(o) {
  const lag = Number.isFinite(o.lagMs) ? o.lagMs : 0;
  // Workers の形には時計を遅らせる口が無い。黙って無視すると「遅らせても通った」と読み違えるので、止める
  if (BACKEND !== "node" && lag !== 0) throw new Error("lagMs（UC_CLOCK_LAG_MS）は node の中継だけ");
  if (BACKEND === "workers") return (await import("./workers/driver.mjs")).startWorkers(o);
  if (BACKEND === "remote") return (await import("./workers/remote.mjs")).startRemote(o);
  let fixed = Number.isFinite(o.now) ? o.now : null;
  const clock = { now: () => (fixed ?? Date.now()) - lag };
  const hub = createHub({ clock, storePath: o.storePath, perDay: o.perDay, keep: o.keep, maxTtlMs: o.maxTtlMs });
  const relay = await startRelay({
    clock,
    hub,
    port: o.port,
    relayId: o.relayId,
    perSec: o.perSec,
    maxPerPc: o.maxPerPc,
    helloWaitMs: o.helloWaitMs,
    maxWaiting: o.maxWaiting,
    hubHttp: o.hubHttp,
    hubToken: o.hubToken,
    hubTicketTtl: o.hubTicketTtl,
    hubDeviceTicketTtl: o.hubDeviceTicketTtl,
    pageDir: o.pageDir,
  });
  return {
    backend: "node",
    port: relay.port,
    relayId: relay.relayId,
    pid: process.pid,
    /** 待っている番地（node だけ。workers は別のプロセスなので、試験が OS に聞く） */
    address: () => relay.address(),
    now: () => clock.now(),
    /** 止めた時計を進める */
    async advance(ms) {
      if (fixed === null) throw new Error("時計を止めて始めていない（now を渡す）");
      fixed += ms;
    },
    /** その PC を登録する（workers だけの操作。node の偽の UNIHUB は、どの PC にも札を出す） */
    registerPc: async () => {},
    pcTicket: async (m) => relay.pcTicket(m),
    deviceTicket: async (m) => relay.deviceTicket(m),
    forgedTicket: async (m) => relay.forgedTicket(m),
    conns: async (pc) => relay.conns(pc),
    ownerRevoke: async (m) => relay.ownerRevoke(m),
    ownerState: async (m) => relay.ownerState(m),
    ownerRaw: async (m) => relay.ownerRaw(m),
    ownerSigned: async (m) => relay.ownerSigned(m),
    logLines: async () => [...relay.log.lines],
    counts: async () => ({ ...relay.counts }),
    hub: {
      jwks: async () => hub.jwks(),
      rotate: {
        prepare: async () => hub.rotate.prepare(),
        promote: async () => hub.rotate.promote(),
        prune: async () => hub.rotate.prune(),
        currentKid: async () => hub.rotate.currentKid(),
      },
      revoke: async (m) => hub.revoke(m),
      setLimits: async (m) => hub.setLimits(m),
      enroll: async (m) => hub.enroll(m),
      state: async (pc) => hub.state(pc),
    },
    close: () => relay.close(),
  };
}
