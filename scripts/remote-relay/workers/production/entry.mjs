// 受付と署名は分離し、計測と配信確認は UNIHUB 専用の /manage で受ける。
import { DurableObject } from "cloudflare:workers";
import relay from "../src/index.mjs";
import { deploymentMatches, Intake } from "./intake.mjs";

export { PcRoom, OwnerRoom } from "../src/index.mjs";

export class Admission extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.intake = new Intake(ctx.storage, env);
  }
  async mode(limit) { return this.intake.mode(limit); }
  async reserve(limit) { return this.intake.reserve(limit); }
  async usage(reading, limit) { return this.intake.usage(reading, limit); }
  async state(limit) { return this.intake.state(limit); }
  async acknowledge(event) { return this.intake.acknowledge(event); }
}

// intake＝値や設定がそろっていなくて、だれも受け付けていないときだけ付ける印。予期しない失敗には付けない
const unavailable = (url, intake) => url.pathname === "/manage"
  ? Response.json({ ok: false, reason: "retry", intake }, { status: 503, headers: { "cache-control": "no-store" } })
  : new Response(null, { status: 503, headers: intake ? { "x-uc-intake": intake } : {} });

const worker = {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!deploymentMatches(env, url)) return unavailable(url, "unset");
    if (url.pathname !== "/manage" && !/^\/(pc|ws)\//.test(url.pathname))
      return new Response(null, { status: 404 });
    try {
      return await relay.fetch(req, env);
    } catch {
      return unavailable(url);
    }
  },
};

export default worker;
