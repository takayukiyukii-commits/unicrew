import { expect, it, vi } from "vitest";

const pty = vi.hoisted(() => ({ opened: null as ((n: number) => void) | null, kill: vi.fn(async () => {}), closed: (): boolean => false }));
vi.mock("./tauri", () => ({ isTauri: () => true }));
vi.mock("./pty", () => ({
  onPtyData: async () => () => {},
  onPtyExit: async () => () => {},
  ptyOpen: (p: { closed: () => boolean }) => { pty.closed = p.closed; return new Promise<number>((done) => { pty.opened = done; }); },
  ptyKill: pty.kill,
}));
import { runCodexRc } from "./codex-remote";

it("待つのをやめた後に起動が終わったら、その回だけを止める", async () => {
  await runCodexRc("status", { timeoutMs: 20 });
  expect(pty.closed()).toBe(true);
  pty.kill.mockClear();
  pty.opened!(7);
  await vi.waitFor(() => expect(pty.kill).toHaveBeenCalledWith(expect.any(String), 7));
});
