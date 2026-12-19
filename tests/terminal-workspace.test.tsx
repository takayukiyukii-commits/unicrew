import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { SelectTerminal, StaffTerminal } from "@/lib/staff-terminal";
import { TerminalPanes } from "@/components/TerminalPanes";
import { requestResumePane } from "@/lib/office/run-resume";
import { listDirectory, readTextFile, type DirEntry } from "@/lib/tauri";

vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => false, listDirectory: vi.fn(), readTextFile: vi.fn(),
}));
vi.mock("@/components/WorkGuards", () => ({
  useWorkGuards: () => ({ crashedKeys: [] }), CrashBanner: () => null,
}));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));
vi.mock("@/components/InteractiveTerminal", () => ({
  InteractiveTerminal: ({ initialCwd, initialInput }: { initialCwd?: string; initialInput?: string }) =>
    <output data-location={initialCwd}>{initialInput}</output>,
}));

it("作業場所を切り替えると前の候補は戻らず、選んだタスクはその場所に固定する", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  const files = [{ path: "package.json", name: "package.json", is_dir: false }] as DirEntry[];
  let finish!: (files: DirEntry[]) => void;
  vi.mocked(listDirectory).mockResolvedValue(files);
  vi.mocked(readTextFile).mockImplementation(async (path) =>
    JSON.stringify({ scripts: { [path.startsWith("D:/A/") ? "old-task" : "new-task"]: "echo example" } }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (workspace: string) => act(async () => root.render(<TerminalPanes workspace={workspace} />));
  const menu = () => host.querySelector<HTMLButtonElement>('button[aria-label*="実行できるタスク"]')!;
  const row = () => host.querySelector<HTMLButtonElement>('[role="menuitem"]');
  try {
    await render("D:/A");
    vi.mocked(listDirectory).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await act(async () => menu().click());
    expect(menu().getAttribute("aria-pressed")).toBe("true");
    await render("D:/B");
    expect(menu().getAttribute("aria-pressed")).toBe("false");
    await act(async () => menu().click());
    expect(row()?.textContent).toContain("new-task");
    await act(async () => finish(files));
    expect(row()?.textContent).toContain("new-task");
    expect(readTextFile).not.toHaveBeenCalledWith("D:/A/package.json");
    await act(async () => row()!.click());
    await render("D:/C");
    const task = host.querySelector('output[data-location="D:/B"]');
    expect(task?.textContent).toContain("new-task");
    expect(host.querySelectorAll("[data-pane-key]")).toHaveLength(2);
    const expand = host.querySelector<HTMLButtonElement>('button[aria-label*="このターミナルを最大化"]')!;
    await act(async () => expand.click());
    expect(host.querySelectorAll("[data-pane-key][inert]")).toHaveLength(1);
    await act(async () => expand.click());
    expect(host.querySelectorAll("[data-pane-key][inert]")).toHaveLength(0);
    expect(host.querySelector('output[data-location="D:/B"]')).toBe(task);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("担当のページは専用のまま使い、閉じたら直前の通常のページを表示する", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const select = React.createRef<SelectTerminal>();
  const owner: StaffTerminal = {
    staffId: "member", staffName: "試験担当", createdAt: 5,
    target: { id: "chat", name: "試験", workspace: "D:/A", root: null, branch: null },
  };
  const change = (staff: StaffTerminal | null, ok = true) => act(async () => {
    expect(select.current!(staff)).toBe(ok);
  });
  const current = () => host.querySelector<HTMLElement>(".grid > [data-pane-key]")!;
  const pages = () => host.querySelectorAll<HTMLElement>("[data-terminal-page]");
  const stored = () => JSON.parse(localStorage.getItem("unicrew.terminal.layout.v1")!);
  try {
    await act(async () => root.render(<TerminalPanes workspace="D:/original" selectTerminal={select} />));
    const first = current();
    await act(async () => host.querySelector<HTMLButtonElement>('button[title*="新しいターミナルページ"]')!.click());
    const ordinary = current();
    expect(ordinary).not.toBe(first);
    await change(owner);
    const member = current();
    expect(member.dataset.staffShell).toBe("true");
    expect(member.querySelector("output")?.dataset.location).toBe("D:/A");
    expect(member.querySelector("output")?.textContent).toBe("");
    expect(member.querySelector("button[title*='シェル']")).toBeNull();
    expect(host.querySelector("button[aria-label*='実行できるタスク']")).toBeNull();
    await change({ ...owner, target: { ...owner.target, name: "新しい会話名" } });
    expect(current()).toBe(member);
    expect(current().textContent).toContain("新しい会話名");
    await change({ ...owner, staffName: "改名した担当" });
    expect(current()).toBe(member);
    expect(current().textContent).toContain("改名した担当");
    await change({ ...owner, target: { ...owner.target, folderVisit: "back" } });
    expect(current()).not.toBe(member);
    expect(pages()).toHaveLength(4);
    await change({ ...owner, staffId: "third" }, false);
    expect(stored().pages).toHaveLength(2);
    expect(stored().activePageId).toBe(stored().pages[1].id);
    expect(JSON.stringify(stored())).not.toContain("D:/A");
    await change(owner);
    expect(current()).toBe(member);
    // 担当の端末は別の AI に切り替えられない。RUNner の続きは、担当のページではなく通常のページに開く
    expect(ordinary.querySelector('button[aria-haspopup="menu"][aria-expanded]')).not.toBeNull();
    expect(member.querySelector('button[aria-haspopup="menu"][aria-expanded]')).toBeNull();
    const memberPanes = member.parentElement!.querySelectorAll("[data-pane-key]").length;
    await act(async () => { expect(requestResumePane({ cwd: "D:/run", command: "claude --resume x", label: "goal" })).toBe(true); });
    expect(current()).toBe(ordinary);
    expect(ordinary.parentElement!.querySelector('output[data-location="D:/run"]')?.textContent).toContain("claude --resume x");
    expect(member.parentElement!.querySelectorAll("[data-pane-key]")).toHaveLength(memberPanes);
    expect(JSON.stringify(stored())).not.toContain("D:/A");
    await change(owner);
    expect(current()).toBe(member);
    const close = pages()[2].querySelectorAll("button")[1];
    await act(async () => close.click());
    expect(current()).toBe(member);
    await act(async () => close.click());
    expect(current()).toBe(ordinary);
    await change(null);
    expect(current()).toBe(ordinary);
    expect(first.isConnected).toBe(true);
    localStorage.setItem("unicrew.settings.v2", JSON.stringify({confirmTerminalClose:false}));
    const count=pages().length;
    await change(owner);
    expect(pages()).toHaveLength(count+1);
    await act(async () => pages()[count].querySelectorAll("button")[1].click());
    expect(pages()).toHaveLength(count);
    expect(first.isConnected).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("別のペインを最大化していても、RUNner の続きを開いたら元の並びに戻して見せる", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  vi.mocked(listDirectory).mockResolvedValue([]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const resume = (cwd: string) => act(async () => {
    expect(requestResumePane({ cwd, command: "claude --resume x", label: "goal" })).toBe(true);
  });
  try {
    await act(async () => root.render(<TerminalPanes workspace="D:/A" />));
    await resume("D:/first");
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label*="このターミナルを最大化"]')!.click());
    expect(host.querySelectorAll("[data-pane-key][inert]")).toHaveLength(1);
    await resume("D:/second");
    expect(host.querySelectorAll("[data-pane-key]")).toHaveLength(3);
    expect(host.querySelector('output[data-location="D:/second"]')!.closest("[inert]")).toBeNull();
    expect(host.querySelectorAll("[data-pane-key][inert]")).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("端末は区画ごとに閉じる確認を取り、取り消したら作業を残す", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  vi.mocked(listDirectory).mockResolvedValue([]);
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TerminalPanes workspace="D:/A" />));
    await act(async () => {
      expect(requestResumePane({ cwd: "D:/first", command: "claude --resume x", label: "goal" })).toBe(true);
    });
    const buttons = () => host.querySelectorAll<HTMLButtonElement>("[data-close-pane]");
    expect(buttons()).toHaveLength(2);
    const key = buttons()[1].dataset.closePane;
    await act(async () => buttons()[1].click());
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("動いている作業も止まります"));
    expect(buttons()).toHaveLength(2);
    expect(buttons()[1].dataset.closePane).toBe(key);
    await act(async () => buttons()[1].click());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll("[data-pane-key]")).toHaveLength(1);
    expect(buttons()).toHaveLength(0);
    expect(host.querySelector('output[data-location="D:/first"]')).toBeNull();
    localStorage.setItem("unicrew.settings.v2", JSON.stringify({confirmTerminalClose:false}));
    await act(async () => {
      expect(requestResumePane({cwd:"D:/third",command:"claude --resume y",label:"goal"})).toBe(true);
    });
    expect(buttons()).toHaveLength(2);
    await act(async () => buttons()[1].click());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll("[data-pane-key]")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    confirm.mockRestore();
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
