// @vitest-environment node
import { describe, expect, it } from "vitest";
import { startFailure } from "./terminal-start-error";

const t = (key: string, vars?: Record<string, string | number>) => (vars ? `${key}|${vars.reason}` : key);

describe("ターミナルを起動できなかった理由", () => {
  it("記号は決めた文に置きかえ、読める文は理由として見せる", () => {
    expect(startFailure("PTY_BUSY", false, t)).toBe("terminalDock.startBusy");
    expect(startFailure("PTY_DIRECTORY", false, t)).toBe("terminalDock.startError");
    expect(startFailure("PTY_DIRECTORY", true, t)).toBe("terminal.taskFolderMissing");
    expect(startFailure(new Error("部屋が古いか準備の途中です"), false, t)).toBe("terminalDock.startErrorReason|部屋が古いか準備の途中です");
    expect(startFailure("", false, t)).toBe("terminalDock.startError");
  });
});
