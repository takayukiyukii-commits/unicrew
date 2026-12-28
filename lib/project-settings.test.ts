// @vitest-environment node
import { describe, expect, it } from "vitest";
import { clampToParent, parseProjectOverrides, projectKey, resolvePermission } from "./project-settings";

describe("権限のプロジェクト別", () => {
  it("何も指定が無ければ「毎回聞く」", () => {
    expect(resolvePermission({})).toEqual({ level: "ask", from: "default" });
  });
  it("決める順：今回 → プロジェクト → 共通", () => {
    expect(resolvePermission({ once: "fullAuto", project: "mostlyAuto", global: "ask" }).from).toBe("once");
    expect(resolvePermission({ project: "mostlyAuto", global: "fullAuto" })).toEqual({ level: "mostlyAuto", from: "project" });
    expect(resolvePermission({ global: "mostlyAuto" })).toEqual({ level: "mostlyAuto", from: "global" });
  });
  it("上限より広くできない", () => {
    expect(clampToParent("fullAuto", "mostlyAuto")).toBe("mostlyAuto");
    expect(clampToParent("ask", "fullAuto")).toBe("ask");
    expect(resolvePermission({ once: "fullAuto", ceiling: "ask" }).level).toBe("ask");
  });
  it("パスの鍵をそろえる", () => {
    expect(projectKey("C:\\Work\\app\\")).toBe("c:/Work/app");
    expect(projectKey("c:/Work//app")).toBe("c:/Work/app");
    expect(projectKey("/home/u/app/")).toBe("/home/u/app");
    expect(projectKey("C:\\Work\\App", { caseInsensitive: true })).toBe("c:/work/app");
  });
  it("壊れた保存は読み飛ばす", () => {
    expect(parseProjectOverrides('{"a":"fullAuto","b":"sudo","c":1}')).toEqual({ a: "fullAuto" });
    expect(parseProjectOverrides("[1]")).toEqual({});
    expect(parseProjectOverrides("{oops")).toEqual({});
  });
});
