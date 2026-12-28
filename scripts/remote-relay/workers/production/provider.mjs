// 署名だけを行う非公開のサービスから使う。ここでは鍵を作らず、試験用の部屋にも保存しない。
import { createPrivateKey, createPublicKey } from "node:crypto";
import { issueWith, OWNER_TYP, publicJwk, signJws, trustFrom } from "../../ticket.mjs";

const label = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const invalid = () => { throw new Error("署名の設定を確認してください"); };
const id = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{43}$/.test(s);
export const PC_LIFETIME = 300_000;
export const DEVICE_LIFETIME = 60_000;

export function signer(env, now = Date.now) {
  try {
    const { RELAY_ID: relay, CURRENT_KID: kid, TRUSTED_JWKS: jwks } = env;
    if (env.RELAY_STAGE !== "production" || !label(relay) || !label(kid) || env.DEV_KEYS !== undefined ||
        env.DEV_CONTROL !== undefined || env.DEV_TOKEN !== undefined || !Array.isArray(jwks?.keys)) invalid();
    // 公開情報は公開鍵から組み直す。署名用の値はこのサービスの Secret にだけ置く。
    if (!jwks.keys.length || jwks.keys.some((key) => !label(key?.kid) || key.d !== undefined)) invalid();
    const trust = trustFrom(jwks);
    if (trust.size !== jwks.keys.length || !trust.has(kid)) invalid();
    const key = createPrivateKey(env.RELAY_SIGNING_PEM);
    if (key.asymmetricKeyType !== "ed25519" ||
        publicJwk(createPublicKey(key), kid).x !== publicJwk(trust.get(kid), kid).x) invalid();
    return {
      currentKid: () => kid,
      jwks: () => ({ keys: [...trust].map(([name, pub]) => publicJwk(pub, name)) }),
      issue(claims) {
        const { pc, device, role, gen, exp, registration } = claims ?? {};
        const isPc = role === "pc";
        const at = now();
        if ((registration !== undefined && !label(registration)) || claims?.relay !== relay || !id(pc) || !Number.isSafeInteger(gen) || gen < 0 ||
            !Number.isSafeInteger(exp) || exp <= at ||
            (isPc ? device !== "-" || gen !== 0 : role !== undefined || !id(device))) return null;
        return issueWith(key, kid, { pc, relay, device, registration, ...(isPc ? { role } : {}), gen,
          exp: Math.min(exp, at + (isPc ? PC_LIFETIME : DEVICE_LIFETIME)) });
      },
      signOwner(pc, messages) {
        if (!id(pc) || !Array.isArray(messages)) return null;
        return messages.map((m) => ({ ...m, jws: signJws(key, kid, OWNER_TYP, { ...m, pc }) }));
      },
    };
  } catch {
    // 読み込み失敗の原因や元の値を RPC の返事やログへ出さない。
    invalid();
  }
}

// 通常の入れ替え。発行を切り替える前に新旧を共有し、旧通知の処理も終わるまで旧公開情報を残す。
export function rotationReady(before, after, proof, now) {
  const prev = trustFrom(before.TRUSTED_JWKS);
  const next = trustFrom(after.TRUSTED_JWKS);
  const old = before.CURRENT_KID, current = after.CURRENT_KID;
  if (!prev.has(old) || !next.has(current) || before.RELAY_ID !== after.RELAY_ID ||
      prev.size !== before.TRUSTED_JWKS.keys.length || next.size !== after.TRUSTED_JWKS.keys.length) return false;
  for (const [name, key] of prev) {
    if (next.has(name) && publicJwk(key, name).x !== publicJwk(next.get(name), name).x) return false;
  }
  const removed = [...prev.keys()].filter((k) => !next.has(k));
  const added = [...next.keys()].filter((k) => !prev.has(k));
  if (old !== current) return !added.length && !removed.length && proof?.distributed === current;
  if (removed.length === 0) return added.length === 1;
  return !added.length && removed.length === 1 && proof?.retired === removed[0] &&
    proof.pendingCleared === true && proof.clientsUpdated === true &&
    Number.isSafeInteger(proof.lastIssuedAt) && proof.lastIssuedAt > 0 && Number.isSafeInteger(now) &&
    now > proof.lastIssuedAt + PC_LIFETIME + 30_000;
}
