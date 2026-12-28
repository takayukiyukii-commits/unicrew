// @vitest-environment node
import { describe, expect, it } from "vitest";
import { formatBytes, roomProgramOf, shouldUseRoom, tagLabel } from "./ai-guard";

describe("AIの守り：部屋に入れるかの判断", () => {
  it("Claude Code と Codex だけを部屋で動かす（パス・拡張子つきでも読む）", () => {
    expect(roomProgramOf("claude")).toBe("claude");
    expect(roomProgramOf("C:\\Users\\foo\\AppData\\Roaming\\npm\\codex.cmd")).toBe("codex");
    expect(roomProgramOf("gemini")).toBeNull();
    expect(roomProgramOf("pwsh.exe")).toBeNull();
  });

  it("オン・Windows・対象の AI なら部屋に入れる（作業フォルダが無くても PC の上へ逃がさない）", () => {
    const base = { enabled: true, isWindows: true, program: "claude", cwd: "D:\\work" };
    expect(shouldUseRoom(base)).toBe(true);
    expect(shouldUseRoom({ ...base, enabled: false })).toBe(false);
    expect(shouldUseRoom({ ...base, isWindows: false })).toBe(false);
    expect(shouldUseRoom({ ...base, cwd: null })).toBe(true);
    expect(shouldUseRoom({ ...base, cwd: "" })).toBe(true);
    expect(shouldUseRoom({ ...base, program: "pwsh" })).toBe(false);
  });
});

describe("AIの守り：表示", () => {
  it("名札を画面の名前にする", () => {
    expect(tagLabel("claude")).toBe("Claude");
    expect(tagLabel("room-codex")).toBe("Codex（部屋の中）");
    expect(tagLabel("other")).toBe("そのほかの道具");
    expect(tagLabel("room-claude", "en")).toBe("Claude (in room)");
  });

  it("量を読みやすくする", () => {
    expect(formatBytes(10)).toBe("10 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
