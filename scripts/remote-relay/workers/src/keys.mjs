// 鍵の部屋（1つだけ）。札と、本人の部屋の知らせに署名する鍵の束（ticket.mjs の makeKeyRing）を持つ。
// 開発用：DEV_KEYS=1 のときだけ、合成の鍵を作って、この部屋の保存場所（手元のディスク）に残す。
// DEV_KEYS が無ければ鍵は無い＝信頼の一覧は空で、札は1枚も出せず、どの札も通らない（閉じた側）。
// 本番の鍵の作り方・置き場所・取り替えの運用は、ここでは決めていない（別に承認を取る行為）。
import { DurableObject } from "cloudflare:workers";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { makeKeyRing } from "../../ticket.mjs";
import { clockOf, num } from "./env.mjs";

export class Keys extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ring = null;
    this.snapshot = null;
    ctx.blockConcurrencyWhile(async () => {
      if (env.DEV_KEYS !== "1") return;
      const saved = await ctx.storage.get("ring");
      let restore;
      try {
        restore = Array.isArray(saved)
          ? saved.map((k) => ({
              kid: k.kid,
              state: k.state,
              retiredAt: k.retiredAt,
              privateKey: createPrivateKey({ key: k.jwk, format: "jwk" }),
              publicKey: createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: k.jwk.x }, format: "jwk" }),
            }))
          : undefined;
      } catch {
        // 読めない束は使わない（作り直す＝前の札は通らなくなる）
        restore = undefined;
      }
      this.ring = makeKeyRing({
        clock: clockOf(env),
        maxTtlMs: num(env.MAX_TTL_MS, 10 * 60_000),
        restore,
        onChange: (keys) => {
          this.snapshot = keys.map((k) => ({ kid: k.kid, state: k.state, retiredAt: k.retiredAt, jwk: k.privateKey.export({ format: "jwk" }) }));
        },
      });
      await this.flush();
    });
  }

  async flush() {
    if (!this.snapshot) return;
    const s = this.snapshot;
    this.snapshot = null;
    await this.ctx.storage.put("ring", s);
  }

  /** 信頼の一覧（公開鍵だけ） */
  async jwks() {
    return this.ring ? this.ring.jwks() : { keys: [] };
  }

  async currentKid() {
    return this.ring ? this.ring.currentKid() : null;
  }

  /** 札に署名する（期限は最長の期限で切り詰める）。鍵が無ければ null */
  async issue(claims) {
    return this.ring ? this.ring.issue(claims) : null;
  }

  /** 本人の部屋の知らせ（署名の前の形）に署名を付けて返す。鍵が無ければ null */
  async signOwner(pc, messages) {
    if (!this.ring) return null;
    return messages.map((m) => ({ ...m, jws: this.ring.signOwner({ pc, ...m }) }));
  }

  /** 鍵の取り替え（約束は ticket.mjs の makeKeyRing）。試験の操作からだけ呼ぶ */
  async rotate(what) {
    if (!this.ring) throw new Error("鍵が無い");
    let out;
    if (what === "prepare") out = this.ring.prepare();
    else if (what === "promote") out = this.ring.promote();
    else if (what === "prune") {
      this.ring.prune();
      out = this.ring.jwks().keys.length;
    } else throw new Error("知らない操作");
    await this.flush();
    return out;
  }
}
