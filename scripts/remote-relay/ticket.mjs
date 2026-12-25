// 接続の札。管理（本番では UNIHUB の側）が署名し、中継と PC が確かめる。
// 形は JWS compact（RFC 7515）＋ EdDSA/Ed25519（RFC 8037）。署名と検証は node:crypto だけを使い、暗号の方式は自分で作らない。
// - header：{ alg: "EdDSA", kid, typ: "uc-ticket" }。alg は "EdDSA" だけを受ける（"none"・HMAC などへのすり替えを断る）
// - 信頼する鍵の一覧は JWKS（kty "OKP"・crv "Ed25519"・kid・x）。中継と PC は同じ一覧を受ける
// - 鍵の取り替え（rotation）の約束は makeKeyRing の説明のとおり
// 本番の鍵の生成・配り方・置き場所は、この試作では決めない（鍵はメモリにだけ置き、起動のたびに作る）。
import { createPublicKey, generateKeyPairSync, randomBytes, sign as edSign, verify as edVerify } from "node:crypto";

export const TYP = "uc-ticket";
/** 本人の部屋（UNIHUB）から PC へ渡す知らせ（取り消し・組織の制限・端末の登録）。中継が書き換え・偽造できないように署名する */
export const OWNER_TYP = "uc-owner";
export const ALG = "EdDSA";
/** 札の文字数の上限（形を確かめる前に断る） */
export const MAX_TICKET = 2048;

const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
const unb64json = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

/** JWS compact で署名する（管理の側だけが呼ぶ）。 */
export function signJws(privateKey, kid, typ, payload) {
  const input = `${b64({ alg: ALG, kid, typ })}.${b64(payload)}`;
  return `${input}.${edSign(null, Buffer.from(input, "ascii"), privateKey).toString("base64url")}`;
}

/** 秘密鍵と kid で札に署名する（管理の側だけが呼ぶ）。 */
export function issueWith(privateKey, kid, claims) {
  return signJws(privateKey, kid, TYP, claims);
}

/** 公開鍵を JWK（RFC 8037 の OKP）にする。秘密の値は入らない。 */
export function publicJwk(publicKey, kid) {
  const { x } = publicKey.export({ format: "jwk" });
  return { kty: "OKP", crv: "Ed25519", alg: ALG, use: "sig", kid, x };
}

/**
 * JWKS から、確かめに使う鍵の表（kid → 公開鍵）を作る。形の違う鍵（OKP/Ed25519 でない・kid が無い・同じ kid が2つ）は入れない。
 * @returns {Map<string, import("node:crypto").KeyObject>}
 */
export function trustFrom(jwks) {
  const out = new Map();
  const seen = new Set();
  for (const k of Array.isArray(jwks?.keys) ? jwks.keys : []) {
    if (k?.kty !== "OKP" || k.crv !== "Ed25519" || typeof k.kid !== "string" || !k.kid || typeof k.x !== "string") continue;
    if (k.alg !== undefined && k.alg !== ALG) continue;
    if (seen.has(k.kid)) {
      // 同じ kid が2つ：どちらを信じるか決められないので、その kid は使わない
      out.delete(k.kid);
      continue;
    }
    seen.add(k.kid);
    try {
      const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: k.x }, format: "jwk" });
      if (key.asymmetricKeyType === "ed25519") out.set(k.kid, key);
    } catch {
      // 読めない鍵は入れない
    }
  }
  return out;
}

/**
 * 鍵の束（管理の側）。取り替えの約束：
 * 1. prepare()：新しい鍵を next として作り、信頼の一覧（jwks）に先に載せる。署名にはまだ使わない
 * 2. 確かめる側（中継・PC）が新しい一覧を受け取ってから promote()：next を current にし、前の current を retired にする
 * 3. retired の鍵は「retired にした時刻＋札の最長の期限＋時計のずれ」まで一覧に残す。prune() でそれより古いものを外す
 * 一覧に載っていない kid の札・外した kid の札は通らない。
 * 鍵はメモリにだけ置く。残したい側（Workers の開発用の鍵の部屋）は、restore で前の鍵の束を渡し、onChange で変わった束を受け取る
 * （どちらも鍵のオブジェクトのまま。ここでは秘密鍵を外へ出す形にしない）。
 * @param {{ clock?: { now: () => number }, maxTtlMs?: number, skewMs?: number,
 *   restore?: { kid: string, privateKey: any, publicKey: any, state: "next" | "current" | "retired", retiredAt?: number }[],
 *   onChange?: (keys: { kid: string, privateKey: any, publicKey: any, state: string, retiredAt?: number }[]) => void }} [o]
 */
export function makeKeyRing(o = {}) {
  const clock = o.clock ?? { now: () => Date.now() };
  const maxTtlMs = o.maxTtlMs ?? 10 * 60_000;
  const skewMs = o.skewMs ?? 30_000;
  /** @type {{ kid: string, privateKey: any, publicKey: any, state: "next" | "current" | "retired", retiredAt?: number }[]} */
  const keys = [];
  const changed = () => o.onChange?.(keys);
  const fresh = (state) => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const k = { kid: randomBytes(9).toString("base64url"), privateKey, publicKey, state };
    keys.push(k);
    changed();
    return k;
  };
  // 前の束は、署名に使う鍵（current）がちょうど1つあるときだけ使う。そうでなければ作り直す
  if (Array.isArray(o.restore) && o.restore.filter((k) => k.state === "current").length === 1) keys.push(...o.restore);
  else fresh("current");
  const current = () => keys.find((k) => k.state === "current");
  return {
    maxTtlMs,
    /** 署名に使う鍵の kid */
    currentKid: () => current().kid,
    prepare() {
      const next = keys.find((k) => k.state === "next") ?? fresh("next");
      return next.kid;
    },
    promote() {
      const next = keys.find((k) => k.state === "next");
      if (!next) throw new Error("先に prepare() で次の鍵を一覧に載せる");
      const cur = current();
      cur.state = "retired";
      cur.retiredAt = clock.now();
      next.state = "current";
      changed();
      return next.kid;
    },
    prune() {
      const now = clock.now();
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const k = keys[i];
        if (k.state === "retired" && now > (k.retiredAt ?? 0) + maxTtlMs + skewMs) keys.splice(i, 1);
      }
      changed();
    },
    jwks() {
      return { keys: keys.map((k) => publicJwk(k.publicKey, k.kid)) };
    },
    /** 本人の部屋の知らせに署名する（期限は付けない。番号で流し直しを見分ける） */
    signOwner(payload) {
      const k = current();
      return signJws(k.privateKey, k.kid, OWNER_TYP, payload);
    },
    /** 札の期限は maxTtlMs までに切り詰める（retired の鍵を外す時刻の約束を守るため） */
    issue(claims) {
      const exp = Math.min(claims.exp, clock.now() + maxTtlMs);
      const k = current();
      return issueWith(k.privateKey, k.kid, { ...claims, exp });
    },
  };
}

function parts(ticket) {
  if (typeof ticket !== "string" || ticket.length > MAX_TICKET) return null;
  const p = ticket.split(".");
  if (p.length !== 3 || !p[0] || !p[1] || !p[2]) return null;
  return p;
}

/** 札から PC の番号だけを読む（署名は確かめない。部屋を探すためだけに使う）。 */
export function peekPc(ticket) {
  const p = parts(ticket);
  if (!p) return undefined;
  try {
    const c = unb64json(p[1]);
    return typeof c?.pc === "string" ? c.pc : undefined;
  } catch {
    return undefined;
  }
}

/**
 * JWS compact の署名を確かめ、中身を返す。alg は EdDSA だけ・typ は決めた値だけ・kid は信頼の一覧にあるものだけ。
 * @returns {{ ok: true, payload: any, kid: string } | { ok: false }}
 */
export function verifyJws(trust, token, typ) {
  const p = parts(token);
  if (!p) return { ok: false };
  let header;
  let payload;
  try {
    header = unb64json(p[0]);
    payload = unb64json(p[1]);
  } catch {
    return { ok: false };
  }
  if (header?.alg !== ALG || header.typ !== typ || typeof header.kid !== "string") return { ok: false };
  const key = trust.get(header.kid);
  if (!key) return { ok: false };
  const sig = Buffer.from(p[2], "base64url");
  if (sig.length !== 64 || sig.toString("base64url") !== p[2]) return { ok: false };
  if (!edVerify(null, Buffer.from(`${p[0]}.${p[1]}`, "ascii"), key, sig)) return { ok: false };
  return { ok: true, payload, kid: header.kid };
}

/**
 * @param {Map<string, import("node:crypto").KeyObject>} trust trustFrom で作った表
 * @returns {{ ok: true, claims: any, kid: string } | { ok: false, why: string }}
 * why: bad_ticket（形・署名・知らない kid・alg が違う）／wrong_relay／expired／old_gen
 */
export function verifyTicket(trust, ticket, { now, relay, gen }) {
  const j = verifyJws(trust, ticket, TYP);
  if (!j.ok) return { ok: false, why: "bad_ticket" };
  const claims = j.payload;
  const header = { kid: j.kid };
  if (
    !claims ||
    typeof claims !== "object" ||
    typeof claims.pc !== "string" ||
    typeof claims.device !== "string" ||
    typeof claims.relay !== "string" ||
    !Number.isSafeInteger(claims.gen) ||
    claims.gen < 0 ||
    !Number.isSafeInteger(claims.exp)
  ) {
    return { ok: false, why: "bad_ticket" };
  }
  if (claims.relay !== relay) return { ok: false, why: "wrong_relay" };
  if (claims.exp <= now) return { ok: false, why: "expired" };
  if (claims.gen < gen) return { ok: false, why: "old_gen" };
  return { ok: true, claims, kid: header.kid };
}
