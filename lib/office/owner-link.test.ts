import { expect, it } from "vitest";
import { t } from "../i18n";
import { checkEvery, connectionError, sharingEnded } from "./owner-link";

it("受付休止の間はすぐにやり直すよう勧めず、画面を隠していたときも同じ理由を示す", () => {
  expect(sharingEnded("paused")).toBe(t("devices.paused"));
  expect(sharingEnded("paused")).toBe(connectionError("CONNECTION_PAUSED"));
  expect(sharingEnded("paused")).not.toBe(sharingEnded("ended"));
  expect(sharingEnded("idle")).toBe(t("devices.idle"));
  expect(sharingEnded("policy")).toBe(t("devices.policyEnded"));
  expect(sharingEnded(undefined)).toBe(t("devices.ended"));
});

it("人が待つ間だけ短く確かめ、動きのない時間は手元の許可が切れない範囲で空ける", () => {
  const at = (phase:"new"|"matched"|"paired"|"live", extra={}) => ({ open:false, profile:{ phase, host:"h", grants:[], ...extra } });
  const pending = [{ id:"a", name:"", code:"", access:"view" as const, state:"pending" as const, key:"", expires:"" }];
  expect(checkEvery({ open:true }, 0)).toBe(Infinity);
  for (const phase of ["new","matched"] as const) expect(checkEvery(at(phase), 1e9)).toBe(4000);
  expect(checkEvery(at("live"), 0)).toBe(4000);
  expect(checkEvery(at("live"), 180_000)).toBe(16_000);
  expect(checkEvery(at("live", { grants:pending }), 1e9)).toBe(4000);
  expect(checkEvery({ ...at("live"), retrying:true }, 1e9)).toBe(4000);
  expect(checkEvery(at("paired", { closing:true }), 1e9)).toBe(4000);
  expect(checkEvery(at("paired"), 1e9)).toBe(600_000);
  expect(checkEvery(at("paired"), 1e9, false, true)).toBe(Infinity);
  expect(checkEvery(at("live"), 0, false, true)).toBe(Infinity);
  expect(checkEvery({ ...at("paired"), open:true }, 0)).toBe(20_000);
  expect(checkEvery({ ...at("paired"), open:true }, 1e9)).toBe(600_000);
  expect(checkEvery(at("paired"), 0, true)).toBe(60_000);
  expect(checkEvery(at("paired", { hooks:[{ bound:true }] }), 0)).toBe(60_000);
  expect(checkEvery(at("paired", { hooks:[{ bound:false }] }), 0)).toBe(600_000);
});

it("1日12時間の登録と30分の共有で、PCからの確認は以前の10分の1ほどに収まる", () => {
  const count = (seconds:number, phase:"paired"|"live") => {
    let total = 0;
    for (let t=0; t<seconds*1000; total++) t += checkEvery({ open:false, profile:{ phase, host:"h", grants:[] } }, t);
    return total;
  };
  const before = 11.5*3600/20 + 1800/4;
  expect(count(11.5*3600,"paired") + count(1800,"live")).toBeLessThan(before/10);
});
