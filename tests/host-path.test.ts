import { describe, expect, it } from "vitest";
import { hostCwd } from "@/lib/host-path";

describe("ターミナルから届いた作業フォルダを Windows の形に直す（監査 第5回）", () => {
  it("Git Bash と WSL の形を直す", () => {
    expect(hostCwd("/d/work/A/sub", true)).toBe("D:/work/A/sub");
    expect(hostCwd("/mnt/c/Users/me", true)).toBe("C:/Users/me");
    expect(hostCwd("/d", true)).toBe("D:/");
  });
  it("直せない形・Windows 以外はそのまま", () => {
    expect(hostCwd("/home/me/proj", true)).toBe("/home/me/proj");
    expect(hostCwd("D:/work/A", true)).toBe("D:/work/A");
    expect(hostCwd("/d/work/A", false)).toBe("/d/work/A");
  });
});
