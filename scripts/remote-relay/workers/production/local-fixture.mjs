// 配置経路を持たない、ループバック専用の試験環境。外向きの呼び出しは数だけを記録して拒否する。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { configuration } from "./preflight.mjs";
import { fresh, example } from "./fixture.mjs";

export const fingerprint = (key) => createHash("sha256").update(Buffer.from(key, "base64url")).digest("base64url");

export function exchange(socket, message, type, receiver = socket) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(null), 5000);
    const read = (event) => {
      const data = JSON.parse(event.data);
      if (data.t === type) finish(data);
    };
    function finish(data) {
      receiver.removeEventListener("message", read);
      clearTimeout(timeout);
      if (data) resolve(data);
      else reject(new Error("模擬接続の応答が時間内にありません"));
    }
    receiver.addEventListener("message", read);
    socket.send(JSON.stringify(message));
  });
}

export async function localRelay(limit = 8, { inspect = false, loopback = false, noRate = false, budget = 1000, closed = false, unset = false } = {}) {
  if (![8, 40, 60, 600].includes(limit)) throw new Error("手元試験の入場数が不正です");
  let outbound = 0;
  function block() {
    outbound += 1;
    return new Response(null, { status: 503 });
  }
  const require = createRequire(process.env.UC_WRANGLER);
  const { Miniflare, convertV4MiniflareOptions, Log, LogLevel } = require("miniflare");
  const { build } = require("esbuild");
  const { plan, inputs, key } = example();
  plan.maxNewPer10s = limit;
  plan.monthlyLimitMicroUsd = budget;
  if (closed) plan.intake = "closed";
  const { relay, signer } = configuration(plan, inputs);
  const compile = async (main) => (await build({
    entryPoints: [fileURLToPath(new URL(main, import.meta.url))], bundle: true, platform: "node", format: "esm",
    external: ["cloudflare:*"], write: false, logLevel: "silent",
  })).outputFiles[0].text;
  const base = { outboundService: block, compatibilityDate: relay.compatibility_date, compatibilityFlags: relay.compatibility_flags, modules: true };
  // 結合時だけ、両端で同じ合成値を作る。単体試験には毎回別の値を使う。
  const management = loopback ? Buffer.alloc(32).toString("base64url") : fresh();
  const main = loopback ? "loopback.fixture.mjs" : inspect ? "local-entry.fixture.mjs" : relay.main;
  const isolated = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", port: 0, cf: false, log: new Log(LogLevel.NONE),
    workers: [
      { ...base, name: relay.name, script: await compile(main),
        ratelimits: noRate ? {} : Object.fromEntries(relay.ratelimits.map(({ name, ...value }) => [name, value])),
        serviceBindings: { SIGNER: signer.name },
        durableObjects: Object.fromEntries(relay.durable_objects.bindings.map((b) =>
          [b.name, { className: b.class_name, useSQLite: true }])),
        bindings: { ...relay.vars, ...(unset ? {} : { INTAKE: plan.intake }), MONTHLY_LIMIT_MICRO_USD: String(budget),
          RELAY_MANAGEMENT_TOKEN: management } },
      { ...base, name: signer.name, script: await compile(signer.main),
        bindings: { ...signer.vars, RELAY_SIGNING_PEM: key.pem } },
    ],
  }));

  try {
    const previous = new Map();
    const host = loopback ? (await isolated.ready).origin : "https://" + plan.host;
    if (loopback && new URL(host).hostname !== "127.0.0.1") throw new Error("手元の専用アドレスが必要です");
    const owner = fresh();
    const post = (body, authorized = true) => isolated.dispatchFetch(host + "/manage", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + (authorized ? management : fresh()) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const call = async (action, data, subject = owner) => {
      const res = await post({ owner: subject, runner: false, remote: "control", action, ...data });
      assert.ok([200, 403].includes(res.status), "管理の応答 " + res.status);
      return res.json();
    };
    const usage = async (spent) => (await post({ action: "relayUsage", reading: spent === null ? null :
      { month: new Date().toISOString().slice(0, 7), spent } })).json();
    const noticed = async (event) => (await post({ action: "relayNoticed", event })).json();
    const open = (path, ip) => isolated.dispatchFetch(host + path, {
      headers: { upgrade: "websocket", ...(ip ? { "cf-connecting-ip": ip } : {}) },
    });
    async function room(binding, id) {
      const ns = await isolated.getDurableObjectNamespace(binding, relay.name);
      return ns.get(ns.idFromName(id));
    }
    return {
      plan, owner, post, usage, noticed, call, open, room, origin: loopback ? host : null,
      async count(name) { return (await isolated.listDurableObjectIds(name, relay.name)).length; },
      async sampleTicket(pc) {
        return (await room("PC_ROOM", pc)).sampleTicket(pc);
      },
      clean(value) { return !value.includes(management) && !value.includes(key.pem); },
      dispatch: (path) => isolated.dispatchFetch(host + path),
      // 端末を含む通しでは、実際に保存された部屋を数える。識別子はこの場所以外へ出さない。
      async checkRooms(pcs) {
        const names = relay.durable_objects.bindings.map((binding) => binding.class_name);
        assert.deepEqual(names.sort(), ["Admission", "OwnerRoom", "PcRoom"]);
        for (const name of names) {
          const ids = new Set(await isolated.listDurableObjectIds(name, relay.name));
          assert.equal(ids.size, name === "Admission" ? 1 : pcs, name + " の部屋数");
          for (const id of previous.get(name) ?? []) assert.ok(ids.has(id), "既存の部屋が変わりました");
          previous.set(name, ids);
        }
        return 2 * pcs + 1;
      },
      async dispose() {
        await isolated.dispose();
        assert.equal(outbound, 0, "手元試験で外向きの要求を検出しました");
      },
    };
  } catch (error) {
    await isolated.dispose();
    throw error;
  }
}
