// @vitest-environment node
import { describe, expect, it } from "vitest";
import { INFER_MS, PaneWorkState } from "./pane-work-state";

describe("ペインごとの作業中", () => {
  it("Claude はタイトルの合図で決まり、出力では変わらない", () => {
    const s = new PaneWorkState();
    s.titleStart("a");
    expect(s.isWorking("a", 0)).toBe(true);
    s.titleStop("a");
    s.output("a", 10);
    expect(s.isWorking("a", 11)).toBe(false);
  });

  it("他の AI は最後の出力から少しの間だけ作業中と読む（推定）", () => {
    const s = new PaneWorkState();
    s.output("b", 1000);
    expect(s.isWorking("b", 1000 + INFER_MS - 1)).toBe(true);
    expect(s.isWorking("b", 1000 + INFER_MS)).toBe(false);
  });

  it("タイトルの合図が来ると分かったペインは、出力で作業中にならない", () => {
    const s = new PaneWorkState();
    s.markTitleAware("c");
    s.output("c", 5);
    expect(s.isWorking("c", 6)).toBe(false);
  });

  it("作業中のペインを並べ、閉じたペインは忘れる", () => {
    const s = new PaneWorkState();
    s.titleStart("a");
    s.output("b", 100);
    expect(s.workingKeys(101).sort()).toEqual(["a", "b"]);
    s.forget("a");
    expect(s.workingKeys(101)).toEqual(["b"]);
    expect(s.anyWorking(100 + INFER_MS)).toBe(false);
  });
});
