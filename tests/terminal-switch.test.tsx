import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ターミナル本体は重いので、渡された起動の中身だけを見せる偽物にする
vi.mock("@/components/InteractiveTerminal", () => ({
  InteractiveTerminal: (p: { paneKey: string; command?: { program: string; args?: string[] }; initialCwd?: string | null; cliId?: string }) => (
    <div
      data-testid="term"
      data-key={p.paneKey}
      data-program={p.command?.program ?? ""}
      data-args={(p.command?.args ?? []).join(" ")}
      data-cwd={p.initialCwd ?? ""}
      data-cli={p.cliId ?? ""}
    />
  ),
}));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));
vi.mock("@/components/RunPane", () => ({ default: () => null }));

import { TerminalPanes } from "@/components/TerminalPanes";
import { setLocale } from "@/lib/i18n";
import { availableTerminalClis, terminalLaunchDef } from "@/lib/terminal-clis";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ターミナルの AI の一覧（2026-12-06 Antigravity と Muse を追加）", () => {
  it("Antigravity CLI は agy、Muse Code は muse で開き、Windows の Muse は WSL の中で開く", () => {
    expect(terminalLaunchDef("antigravity", true)).toEqual({ program: "agy", args: undefined });
    expect(terminalLaunchDef("muse", false)).toEqual({ program: "muse", args: undefined });
    expect(terminalLaunchDef("muse", true)).toEqual({ program: "wsl.exe", args: ["-e", "bash", "-lic", "muse"] });
    const win = availableTerminalClis(true).map((c) => c.label);
    expect(win).toContain("Antigravity CLI");
    expect(win).toContain("Muse Code");
  });
});

describe("開いているペインの中で AI を切り替える", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    localStorage.clear();
    setLocale("ja");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const terms = () => [...host.querySelectorAll<HTMLElement>('[data-testid="term"]')];
  const buttonByText = (text: string) => {
    const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.startsWith(text));
    expect(b, text).toBeDefined();
    return b as HTMLButtonElement;
  };

  it("名前のボタンから選ぶと、ペインは増えずに同じ場所で選んだ AI に開き直す", () => {
    act(() => root.render(<TerminalPanes workspace="D:/work/site" />));
    expect(terms()).toHaveLength(1);
    const before = terms()[0].dataset.key;
    // ペインの名前（最初は Claude Code）を押してメニューを開く
    act(() => buttonByText("Claude Code").click());
    expect(host.textContent).toContain("このペインで切り替える");
    act(() => buttonByText("Antigravity CLI").click());
    expect(terms()).toHaveLength(1);
    const after = terms()[0];
    expect(after.dataset.key).not.toBe(before);
    expect(after.dataset.program).toBe("agy");
    expect(after.dataset.cli).toBe("antigravity");
    // メニューは閉じる。名前は新しい AI になる
    expect(host.textContent).not.toContain("このペインで切り替える");
    expect(buttonByText("Antigravity CLI")).toBeTruthy();
    // シェルにも戻せる
    act(() => buttonByText("Antigravity CLI").click());
    act(() => buttonByText("シェル").click());
    expect(terms()).toHaveLength(1);
    expect(terms()[0].dataset.program).toBe("");
    expect(terms()[0].dataset.cli).toBe("");
  });

  it("いま使っている AI はメニューで選べない", () => {
    act(() => root.render(<TerminalPanes workspace="D:/work/site" />));
    act(() => buttonByText("Claude Code").click());
    const items = [...host.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];
    const current = items.find((b) => b.textContent?.startsWith("Claude Code"));
    expect(current?.disabled).toBe(true);
    expect(current?.textContent).toContain("使用中");
  });
});
