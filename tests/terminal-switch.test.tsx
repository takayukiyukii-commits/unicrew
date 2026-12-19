import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const output = vi.hoisted(() => new Map<string, ((text: string) => void) | undefined>());
// ターミナル本体は重いので、渡された起動の中身だけを見せる偽物にする
vi.mock("@/components/InteractiveTerminal", () => ({
  InteractiveTerminal: (p: { paneKey: string; command?: { program: string; args?: string[] }; initialCwd?: string | null; cliId?: string; onWorkOutput?: (text: string) => void }) => (
    <div
      ref={() => { output.set(p.paneKey, p.onWorkOutput); }}
      data-testid="term"
      data-key={p.paneKey}
      data-program={p.command?.program ?? ""}
      data-args={(p.command?.args ?? []).join(" ")}
      data-cwd={p.initialCwd ?? ""}
      data-cli={p.cliId ?? ""}
    ><textarea className="xterm-helper-textarea" /></div>
  ),
}));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: (p: { saySend?: boolean }) => <i data-testid="mic" data-say-send={String(!!p.saySend)} /> }));
vi.mock("@/components/RunPane", () => ({ default: () => null }));

import { TerminalPanes } from "@/components/TerminalPanes";
import { setLocale } from "@/lib/i18n";
import { workingClis } from "@/lib/pane-work-state";
import { currentPttTarget, focusPtt, resetPttTargetsForTest } from "@/lib/push-to-talk";
import { availableTerminalClis, terminalLaunchDef } from "@/lib/terminal-clis";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ターミナルの AI の一覧（2026-12-06 Antigravity と Muse を追加）", () => {
  it("Windows の Muse は以前の WSL とこの PC を区別し、fx は WSL で開く", () => {
    expect(terminalLaunchDef("antigravity", true)).toEqual({ program: "agy", args: undefined });
    expect(terminalLaunchDef("muse", false)).toEqual({ program: "muse", args: undefined });
    expect(terminalLaunchDef("muse", true)).toEqual({ program: "wsl.exe", args: ["-e", "bash", "-lic", "muse"] });
    const win = availableTerminalClis(true).map((c) => c.label);
    expect(win).toContain("Antigravity CLI");
    expect(win).toContain("Muse Code (WSL)");
    expect(win).toContain("Muse Code (Windows)");
    expect(terminalLaunchDef("muse-pc", true)).toEqual({ program:"muse", args:undefined });
    expect(terminalLaunchDef("muse-pc", false)).toBeUndefined();
    expect(terminalLaunchDef("fx", true)).toEqual({program:"wsl.exe",args:["-e","bash","-lic","fx"]});
    expect(terminalLaunchDef("fx", false)).toEqual({program:"fx",args:undefined});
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

  const switcher = () => {
    const b = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-expanded]');
    expect(b?.textContent).toContain("Claude");
    expect(b?.textContent).not.toContain("Claude Code");
    return b!;
  };

  it("どの CLI が作業中かを、ターミナルの外からも聞ける", () => {
    act(() => root.render(<TerminalPanes workspace="D:/work/site" />));
    act(() => switcher().click());
    act(() => buttonByText("Codex").click());
    expect(workingClis()).toEqual([]);
    act(() => output.get(terms()[0].dataset.key!)!("working"));
    expect(workingClis()).toEqual(["codex"]);
    act(() => root.render(null));
    expect(workingClis()).toEqual([]);
  });

  it("名前のボタンから選ぶと、ペインは増えずに同じ場所で選んだ AI に開き直す", () => {
    act(() => root.render(<TerminalPanes workspace="D:/work/site" />));
    expect(terms()).toHaveLength(1);
    const before = terms()[0].dataset.key;
    // ペインの名前（最初は Claude）を押してメニューを開く
    act(() => switcher().click());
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

  it("マイクのボタンは「送信」と言うと送れる、と案内する", () => {
    act(() => root.render(<TerminalPanes workspace="D:/work/site" />));
    expect(host.querySelector<HTMLElement>('[data-testid="mic"]')!.dataset.saySend).toBe("true");
  });

  it("右Alt の短押しは端末にカーソルを置く。AI が許可の確認を待っている間は置かない（話した「はい」が答えになる）", () => {
    resetPttTargetsForTest();
    vi.stubGlobal("CSS", { escape: (value: string) => value }); // jsdom には無い
    act(() => root.render(<TerminalPanes workspace="D:/work/site" />));
    const id = currentPttTarget()!.id;
    expect(focusPtt(id)).toBe(true);
    const box = terms()[0].querySelector("textarea")!;
    expect(document.activeElement).toBe(box);
    box.blur();
    act(() => output.get(terms()[0].dataset.key!)!("Do you want to proceed?\n❯ 1. Yes\n  2. No"));
    expect(focusPtt(id)).toBe("waiting");
    expect(document.activeElement).not.toBe(box);
    vi.unstubAllGlobals();
  });

  it("いま使っている AI はメニューで選べない", () => {
    act(() => root.render(<TerminalPanes workspace="D:/work/site" />));
    act(() => switcher().click());
    const items = [...host.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];
    const current = items.find((b) => b.textContent?.startsWith("Claude"));
    expect(current?.disabled).toBe(true);
    expect(current?.textContent).toContain("使用中");
  });
});
