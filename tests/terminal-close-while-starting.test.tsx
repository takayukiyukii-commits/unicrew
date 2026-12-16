import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InteractiveTerminal } from "@/components/InteractiveTerminal";
import { ptyKill, ptyOpen } from "@/lib/pty";

const calls = vi.hoisted(() => ({ log: [] as { cmd: string; args: Record<string, unknown> }[], answer: {} as Record<string, () => unknown> }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.log.push({ cmd, args });
    return calls.answer[cmd]?.();
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows", version: () => "10.0.26200" }));
vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => true, pathExists: async () => true, defaultWorkspacePath: async () => "D:/work",
}));
// 端末の描画は試さない。呼ばれた物には、片付けだけできる物を返す
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    unicode = {};
    parser = { registerCsiHandler: () => ({ dispose() {} }) };
    buffer = { active: { type: "normal", length: 0, viewportY: 0, baseY: 0, cursorX: 0, cursorY: 0, getLine: () => undefined }, onBufferChange: () => ({ dispose() {} }) };
    constructor() {
      return new Proxy(this, { get: (self, key) => key in self ? self[key as keyof typeof self] : key === "textarea" ? undefined : () => ({ dispose() {} }) });
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} proposeDimensions() { return { cols: 80, rows: 24 }; } } }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { constructor() { throw new Error("試験では使わない"); } } }));

const of = (cmd: string) => calls.log.filter((c) => c.cmd === cmd);
const later = () => {
  let finish!: (value: unknown) => void;
  return { wait: new Promise((resolve) => { finish = resolve; }), finish: (value: unknown) => finish(value) };
};
const spec = { program: "wsl.exe", args: ["-d", "room"], work_dir: "/work" };
const start = { id: "term-a", program: "claude", cwd: "D:/work", cols: 80, rows: 24 };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0)");
  localStorage.setItem("unicrew.aiRoom.enabled.v1", "1");
  calls.log = [];
  calls.answer = { room_prepare: () => spec, pty_open: () => 7 };
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("WSL の中で動く道具は、AI 専用の部屋ではなく、利用者の WSL を名指しして起動する", async () => {
  const muse = { ...start, program: "wsl.exe", args: ["-e", "bash", "-lic", "muse"] };
  calls.answer.wsl_user_distro = () => "Ubuntu";
  await ptyOpen(muse);
  expect(of("pty_open")[0].args).toMatchObject({ program: "wsl.exe", args: ["-d", "Ubuntu", "-e", "bash", "-lic", "muse"], cwd: "D:/work" });
  calls.answer.wsl_user_distro = () => { throw "WSL に Ubuntu などが入っていません"; };
  await expect(ptyOpen(muse)).rejects.toContain("WSL に Ubuntu など");
  expect(of("pty_open")).toHaveLength(1);
  // 部屋の起動は、部屋の名前をもう持っている
  await ptyOpen(start);
  expect(of("pty_open")[1].args.args).toEqual(["-d", "room"]);
});

it("部屋の準備を待つ間に閉じたら、端末を起動しない", async () => {
  const room = later();
  calls.answer.room_prepare = () => room.wait;
  let closed = false;
  const opening = ptyOpen({ ...start, closed: () => closed });
  await vi.waitFor(() => expect(of("room_prepare")).toHaveLength(1));
  closed = true;
  room.finish(spec);
  expect(await opening).toBeNull();
  expect(of("pty_open")).toHaveLength(0);
  // 閉じていなければ、部屋の中で起動して回の番号を返す
  expect(await ptyOpen({ ...start, closed: () => false })).toBe(7);
  expect(of("pty_open")[0].args).toMatchObject({ program: "wsl.exe", cwd: null, folder: "D:/work" });
  expect(of("pty_open")[0].args).not.toHaveProperty("closed");
  await ptyKill("term-a", 7);
  expect(of("pty_kill")[0].args).toEqual({ id: "term-a", generation: 7 });
});

it("起動の返事より先に閉じたペインの端末は、その回だけを止める。同じペインで開き直した方は止めない", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
  const first = later();
  calls.answer.pty_open = () => first.wait;
  const pane = <InteractiveTerminal workspace="D:/work" paneKey="a" kind="claude" />;
  const old = createRoot(host);
  await act(async () => old.render(pane));
  await act(async () => { await vi.waitFor(() => expect(of("pty_open")).toHaveLength(1), 4000); });
  await act(async () => old.unmount());
  expect(of("pty_kill")).toHaveLength(0);

  calls.answer.pty_open = () => 8;
  const next = createRoot(host);
  await act(async () => next.render(pane));
  await act(async () => { await vi.waitFor(() => expect(of("pty_open")).toHaveLength(2), 4000); });
  await act(async () => { first.finish(7); await vi.waitFor(() => expect(of("pty_kill")).toHaveLength(1)); });
  expect(of("pty_kill")[0].args).toEqual({ id: "term-a", generation: 7 });

  await act(async () => next.unmount());
  await vi.waitFor(() => expect(of("pty_kill")).toHaveLength(2));
  expect(of("pty_kill")[1].args).toEqual({ id: "term-a", generation: 8 });
  host.remove();
});
