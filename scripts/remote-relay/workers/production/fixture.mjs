// 手元試験だけ。実際の環境や保管先からは何も読まない。値はメモリ内でのみ使う。
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { publicJwk } from "../../ticket.mjs";

export const fresh = () => randomBytes(32).toString("base64url");
export const emptyPlan = () => JSON.parse(readFileSync(new URL("./plan.template.json", import.meta.url), "utf8"));

export function pair(kid) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { pub: publicJwk(publicKey, kid), pem: privateKey.export({ type: "pkcs8", format: "pem" }) };
}

export function example() {
  const key = pair("first");
  const plan = { ...emptyPlan(), intake: "open", relayId: "local-proof",
    currentKid: key.pub.kid, publicKeys: [key.pub], monthlyLimitMicroUsd: 1000, maxNewPer10s: 8,
    sourceRateLimit: { namespaceId: "1", limit: 20, period: 60 },
    deviceBundleSha256: "a".repeat(64) };
  for (const k of Object.keys(plan.evidence)) plan.evidence[k] = "sample-" + k;
  const inputs = { pc: [plan.host], hub: [plan.host], bundle: plan.deviceBundleSha256, fixture: true };
  return { key, plan, inputs };
}
