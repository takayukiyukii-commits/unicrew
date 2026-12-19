import { expect, it } from "vitest";
import { createLeaveAsks } from "./classic-asks";

const clean = () => false;

it("聞かれた依頼を返し（印を付ける）、許したときだけ、印を外す依頼を返す", () => {
  const asks = createLeaveAsks();
  asks.assign("a::oc", "req-1");
  expect(asks.ask("a::oc", "1", clean)).toBe("req-1");
  expect(asks.answer("a::oc", "1", false)).toBe("req-1");
  // 断ったら印を残す。断った依頼は、あとで別の確認を許しても印を外さない。
  expect(asks.ask("a::oc", "2", () => false)).toBe("req-1");
  expect(asks.answer("a::oc", "2", true)).toBeNull();
  expect(asks.ask("a::oc", "3", () => true)).toBe("req-1");
  expect(asks.answer("a::oc", "3", false)).toBeNull();
  // 聞かれていない確認に答えても、何も返さない。
  expect(asks.answer("a::codex", "9", false)).toBeNull();
});

it("答えないまま AI を止めた依頼は、断ったものとして扱う。あとで許しても印を外さない", () => {
  const asks = createLeaveAsks();
  asks.assign("a::p1", "req-1");
  asks.ask("a::p1", "1", clean);
  asks.close("a::p1");
  // 起動し直した AI が同じ番号で同じ依頼を聞いてきた。印は付いたまま。
  expect(asks.ask("a::p1", "1", () => true)).toBe("req-1");
  expect(asks.answer("a::p1", "1", false)).toBeNull();
});

it("前回の起動で印が付いたままの依頼は、今回許しても印を外さない", () => {
  const asks = createLeaveAsks();
  asks.assign("a::oc", "req-1");
  expect(asks.ask("a::oc", "1", () => true)).toBe("req-1");
  expect(asks.answer("a::oc", "1", false)).toBeNull();
});

it("答える前に同じ AI が次の依頼を受け取っても、確認は聞いた時点の依頼に結び付く", () => {
  const asks = createLeaveAsks();
  asks.assign("a::p1", "req-1");
  asks.ask("a::p1", "1", clean);
  asks.assign("a::p1", "req-2");
  expect(asks.ask("a::p1", "2", clean)).toBe("req-2");
  expect(asks.answer("a::p1", "1", true)).toBeNull();
  expect(asks.answer("a::p1", "2", false)).toBe("req-2");
});

it("同じ依頼で二度聞かれたら、両方を許すまで印を外さない。1つでも断ったら外さない", () => {
  const asks = createLeaveAsks();
  asks.assign("a::oc", "req-1");
  asks.ask("a::oc", "1", clean);
  // 2つめの確認の時点では、1つめの確認で付けた印がある。前に断った依頼とは数えない。
  asks.ask("a::oc", "2", () => true);
  expect(asks.answer("a::oc", "1", false)).toBeNull();
  expect(asks.answer("a::oc", "2", false)).toBe("req-1");
  asks.assign("a::oc", "req-2");
  asks.ask("a::oc", "3", clean);
  asks.ask("a::oc", "4", () => true);
  expect(asks.answer("a::oc", "3", false)).toBeNull();
  expect(asks.answer("a::oc", "4", true)).toBeNull();
});

it("同じ確認がもう一度届いても、聞き直しとは数えない（答える前も、答えを届けている途中も）", () => {
  const asks = createLeaveAsks();
  asks.assign("a::oc", "req-1");
  expect(asks.ask("a::oc", "1", clean)).toBe("req-1");
  asks.assign("a::oc", "req-2");
  expect(asks.ask("a::oc", "1", clean)).toBeNull();
  expect(asks.answer("a::oc", "1", false)).toBe("req-1");
  // 答えを AI に届けている途中に、同じ確認がもう一度届いた。
  expect(asks.ask("a::oc", "1", clean)).toBeNull();
  asks.settled("a::oc", "1");
  // 届け終えたあとに同じ番号で届いたものは、新しい確認として数える（起動し直した AI は同じ番号を使う）。
  expect(asks.ask("a::oc", "1", clean)).toBe("req-2");
});

it("会議の続きや審判への依頼のように、対応する発言が無い依頼では何も返さない", () => {
  const asks = createLeaveAsks();
  asks.assign("a::oc", "req-1");
  asks.assign("a::oc", null);
  expect(asks.ask("a::oc", "1", clean)).toBeNull();
  expect(asks.answer("a::oc", "1", true)).toBeNull();
  expect(asks.ask("a::oc", "2", clean)).toBeNull();
  expect(asks.answer("a::oc", "2", false)).toBeNull();
});

it("答えていない確認があるかを、接続ごとに答える", () => {
  const asks = createLeaveAsks();
  asks.assign("a::oc", "req-1");
  expect(asks.waiting("a::oc")).toBe(false);
  asks.ask("a::oc", "1", clean);
  expect(asks.waiting("a::oc")).toBe(true);
  expect(asks.waiting("b::oc")).toBe(false);
  asks.answer("a::oc", "1", false);
  expect(asks.waiting("a::oc")).toBe(false);
  asks.ask("a::oc", "2", clean);
  asks.close("a::oc");
  expect(asks.waiting("a::oc")).toBe(false);
});
