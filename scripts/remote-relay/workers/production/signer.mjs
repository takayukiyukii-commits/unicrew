// 外部向けの URL は持たない。許可したサービスからの呼び出しだけを受ける。
import { WorkerEntrypoint } from "cloudflare:workers";
import { signer } from "./provider.mjs";

export default class RelaySigner extends WorkerEntrypoint {
  fetch() { return new Response(null, { status: 404 }); }
  jwks() { return signer(this.env).jwks(); }
  currentKid() { return signer(this.env).currentKid(); }
  issue(claims) { return signer(this.env).issue(claims); }
  signOwner(pc, messages) { return signer(this.env).signOwner(pc, messages); }
}
