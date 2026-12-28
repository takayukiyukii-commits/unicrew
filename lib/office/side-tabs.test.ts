// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SIDE_TABS, firstSideTab, hiddenSideTabs, moveSideTab, showSideTab, sideTabOrder } from "./side-tabs";
import { SETTINGS, APP_SETTINGS_KEYS } from "../settings-registry";

describe("仕事の右欄の項目と順番（追補644）", () => {
  it("何も保存していなければ既定の順番で全部出す", () => {
    expect(sideTabOrder(undefined)).toEqual([...SIDE_TABS]);
    expect(hiddenSideTabs(undefined).size).toBe(0);
    expect(firstSideTab(undefined)).toBe("deliveries");
  });

  it("知らない名前・重なりは捨て、保存に無い欄は既定で隣だった欄の後ろに入る", () => {
    const value = { order: ["inbox", "x", "inbox", "deliveries"] as never };
    expect(sideTabOrder(value)).toEqual(["inbox", "assignments", "threads", "deliveries", "changes", "notices"]);
  });

  it("並べ替えて既定に戻ったら何も保存しない", () => {
    const moved = moveSideTab(undefined, "changes", -1);
    expect(moved).toEqual({ order: ["changes", "deliveries", "notices", "inbox", "assignments", "threads"] });
    expect(moveSideTab(moved, "changes", 1)).toBeUndefined();
    expect(moveSideTab(undefined, "deliveries", -1)).toBeUndefined();
    expect(moveSideTab(undefined, "threads", 1)).toBeUndefined();
  });

  it("隠せるが、最後の1つは隠さない", () => {
    let value = showSideTab(undefined, "deliveries", false);
    expect(value).toEqual({ hidden: ["deliveries"] });
    expect(firstSideTab(value)).toBe("changes");
    for (const id of ["changes", "notices", "inbox", "threads"] as const) value = showSideTab(value, id, false);
    expect(showSideTab(value, "assignments", false)).toEqual(value);
    expect(hiddenSideTabs(value).has("assignments")).toBe(false);
    // 保存が壊れて全部隠れていても、全部見せる
    expect(hiddenSideTabs({ hidden: [...SIDE_TABS] }).size).toBe(0);
    expect(showSideTab(showSideTab(undefined, "inbox", false), "inbox", true)).toBeUndefined();
  });

  it("設定の一覧と検索に載っている", () => {
    const def = SETTINGS.find((s) => s.id === "sideTabs");
    expect(def?.section).toBe("organization");
    expect(APP_SETTINGS_KEYS).toContain("sideTabs");
  });
});
