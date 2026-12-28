// @vitest-environment node
import { describe, expect, it } from "vitest";
import { hostCwd } from "@/lib/host-path";

describe("ターミナルから届いた作業フォルダを Windows の形に直す（監査 第5回）", () => {
  it("Git Bash と WSL の形を直す", () => {
    expect(hostCwd("/d/work/A/sub", true)).toBe("D:/work/A/sub");
    expect(hostCwd("/mnt/c/proj/me", true)).toBe("C:/proj/me");
    expect(hostCwd("/d", true)).toBe("D:/");
  });
  it("名前の空白を削らない（全角空白だけのフォルダをドライブ全体に広げない・監査 第6回）", () => {
    expect(hostCwd("/d/\u3000", true)).toBe("D:/\u3000");
    expect(hostCwd("/mnt/d/ a ", true)).toBe("D:/ a ");
  });
  it("直せない形・Windows 以外はそのまま", () => {
    expect(hostCwd("/home/me/proj", true)).toBe("/home/me/proj");
    expect(hostCwd("D:/work/A", true)).toBe("D:/work/A");
    expect(hostCwd("/d/work/A", false)).toBe("/d/work/A");
  });
});
