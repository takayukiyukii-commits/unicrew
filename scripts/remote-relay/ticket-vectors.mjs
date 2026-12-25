// 札の共通の試験ベクトル（Node が作り、Node の試験と Rust の試験の両方が読む）。鍵は公開してよい試験専用の固定値。
// 作り直し: node scripts/remote-relay/ticket-vectors.mjs --write （Ed25519 の署名は決まった値になるので、何度作っても同じ）
import { createPrivateKey, createPublicKey } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { issueWith, OWNER_TYP, publicJwk, signJws } from "./ticket.mjs";

/** 試験専用の固定の種（秘密ではない。本番では使わない） */
const SEED = Buffer.alloc(32, 7);
const OTHER_SEED = Buffer.alloc(32, 9);
const key = (seed) =>
  createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });

export const NOW = 1_800_000_000_000;

export function vectors() {
  const k = key(SEED);
  const other = key(OTHER_SEED);
  const kid = "vec-1";
  const base = { pc: "pc-1", relay: "relay-0", device: "dev-a", gen: 2, exp: NOW + 60_000 };
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const good = issueWith(k, kid, base);
  const [h, body, sig] = good.split(".");
  const flip = (s) => (s[0] === "A" ? "B" : "A") + s.slice(1);
  const cases = [
    { name: "ok", ticket: good, want: "ok" },
    { name: "pc_ticket", ticket: issueWith(k, kid, { ...base, device: "-", role: "pc" }), want: "ok", role: "pc" },
    // 管理の PC 用の札。端末の試験の世代 2 では古い。PC 自身の登録は世代 0 で確かめる。
    { name: "pc_register", ticket: issueWith(k, kid, { ...base, gen: 0, device: "-", role: "pc" }), want: "old_gen" },
    { name: "expired", ticket: issueWith(k, kid, { ...base, exp: NOW }), want: "expired" },
    { name: "wrong_relay", ticket: issueWith(k, kid, { ...base, relay: "relay-9" }), want: "wrong_relay" },
    { name: "old_gen", ticket: issueWith(k, kid, { ...base, gen: 1 }), want: "old_gen" },
    { name: "bad_sig", ticket: `${h}.${body}.${flip(sig)}`, want: "bad_ticket" },
    { name: "other_key", ticket: issueWith(other, kid, base), want: "bad_ticket" },
    { name: "unknown_kid", ticket: issueWith(k, "vec-9", base), want: "bad_ticket" },
    { name: "alg_none", ticket: `${b64({ alg: "none", kid, typ: "uc-ticket" })}.${body}.${sig}`, want: "bad_ticket" },
    { name: "alg_hs256", ticket: `${b64({ alg: "HS256", kid, typ: "uc-ticket" })}.${body}.${sig}`, want: "bad_ticket" },
    { name: "typ_jwt", ticket: `${b64({ alg: "EdDSA", kid, typ: "JWT" })}.${body}.${sig}`, want: "bad_ticket" },
    { name: "two_parts", ticket: `${h}.${body}`, want: "bad_ticket" },
    { name: "body_swapped", ticket: `${h}.${b64({ ...base, device: "dev-b" })}.${sig}`, want: "bad_ticket" },
    { name: "gen_not_integer", ticket: issueWith(k, kid, { ...base, gen: 2.5 }), want: "bad_ticket" },
    { name: "missing_device", ticket: issueWith(k, kid, { pc: "pc-1", relay: "relay-0", gen: 2, exp: NOW + 60_000 }), want: "bad_ticket" },
    { name: "too_long", ticket: `${h}.${b64({ ...base, pad: "x".repeat(2100) })}.${sig}`, want: "bad_ticket" },
  ];
  // 本人の部屋の知らせ（PC は署名の中身だけを使う。pc が自分でない・札の型・署名の無いものは受けない）
  const own = (payload, typ = OWNER_TYP, signer = k) => signJws(signer, kid, typ, payload);
  const rv = { pc: "pc-1", t: "revoke", seq: 3, device: "dev-a" };
  const [oh, ob, os] = own(rv).split(".");
  const owner = [
    { name: "revoke", jws: own(rv), want: "ok" },
    { name: "limits", jws: own({ pc: "pc-1", t: "limits", seq: 4, remote: true, control: false }), want: "ok" },
    { name: "enroll", jws: own({ pc: "pc-1", t: "enroll", seq: 5, public: Buffer.alloc(32, 1).toString("base64url"), access: "view" }), want: "ok" },
    { name: "ticket_as_owner", jws: issueWith(k, kid, { ...rv }), want: "bad" },
    { name: "other_key", jws: own(rv, OWNER_TYP, other), want: "bad" },
    { name: "tampered", jws: `${oh}.${b64({ ...rv, device: null })}.${os}`, want: "bad" },
    { name: "alg_none", jws: `${b64({ alg: "none", kid, typ: OWNER_TYP })}.${ob}.${os}`, want: "bad" },
  ];
  return {
    note: "試験専用の固定の鍵で作った札と知らせ。本番の鍵ではない。",
    owner,
    now: NOW,
    relay: "relay-0",
    gen: 2,
    jwks: { keys: [publicJwk(createPublicKey(k), kid)] },
    cases,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  writeFileSync(new URL("./ticket-vectors.json", import.meta.url), JSON.stringify(vectors(), null, 2) + "\n");
  console.log("書いた: scripts/remote-relay/ticket-vectors.json");
}
