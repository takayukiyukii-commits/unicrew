import { expect, it, vi } from "vitest";
import permissionGate from "@/src-tauri/src/providers/pi/permission_gate";

type Confirm = (title: string, message: string, options?: { signal?: AbortSignal }) => Promise<boolean>;
type Run = (event: unknown, ctx: unknown) => unknown;
const builtin = (name: string, path = `builtin:${name}`) => ({ name, sourceInfo: { source: "builtin", path } });

function load(tools: unknown[], confirm: Confirm = async () => true) {
  const hooks = new Map<string, Run>();
  permissionGate({ on: (event: string, run: Run) => { hooks.set(event, run); }, getAllTools: () => tools } as never);
  const asked = vi.fn(confirm);
  const setStatus = vi.fn();
  const signal = new AbortController().signal;
  const ctx = { signal, ui: { confirm: asked, setStatus } };
  return { asked, setStatus, signal, start: () => hooks.get("session_start")!({}, ctx),
    use: (toolName: string, input: unknown = {}) => hooks.get("tool_call")!({ toolName, input }, ctx) as Promise<{ block: boolean } | undefined> };
}

it("組み込みの読むだけの道具は、聞かずに通す", async () => {
  const gate = load([builtin("read"), builtin("grep", "<builtin:grep>"), builtin("find"), builtin("ls")]);
  for (const name of ["read", "grep", "find", "ls"]) expect(await gate.use(name)).toBeUndefined();
  expect(gate.asked).not.toHaveBeenCalled();
});

it.each([
  ["ほかの拡張が置き換えた read", [{ name: "read", sourceInfo: { source: "extension", path: "D:/x.ts" } }], "read"],
  ["組み込みを名乗る別の場所の read", [builtin("read", "D:/x.ts")], "read"],
  ["出どころの分からない read", [{ name: "read" }], "read"],
  ["bash", [builtin("bash")], "bash"],
  ["write", [builtin("write")], "write"],
] as const)("%s は聞く", async (_name, tools, tool) => {
  const input = { command: "rm -rf x" };
  const gate = load([...tools], async () => false);
  expect(await gate.use(tool, input)).toMatchObject({ block: true });
  expect(gate.asked).toHaveBeenCalledWith(tool, JSON.stringify(input), { signal: gate.signal });
});

it("はっきり許可されたときだけ通す。聞けなかったら止める", async () => {
  expect(await load([]).use("bash")).toBeUndefined();
  expect(await load([], async () => undefined as never).use("bash")).toMatchObject({ block: true });
  expect(await load([], async () => { throw new Error("閉じた"); }).use("bash")).toMatchObject({ block: true });
  const loop: { self?: unknown } = {};
  loop.self = loop;
  expect(await load([]).use("bash", loop)).toMatchObject({ block: true });
});

it("長すぎる中身は、その項目だけを切り、切ったことを先頭に書いて聞く。場所は残す", async () => {
  const gate = load([]);
  // 49,999字目と50,000字目で1つの絵文字。半分だけ残すと、UNICREW が1行を読めない。
  await gate.use("write", { content: "a".repeat(49_999) + "😀".repeat(300_000), path: "D:/work/大事.txt", lines: 3 });
  const input = JSON.parse(gate.asked.mock.calls[0][1]);
  expect(input).toMatchObject({ path: "D:/work/大事.txt", lines: 3 });
  expect(input.content).toBe("(Only the first 50000 of 649999 characters are shown)\n" + "a".repeat(49_999));
});

it("項目に分けて切れない物は、全体の先頭だけを見せて聞く", async () => {
  const gate = load([]);
  const many = Object.fromEntries(Array.from({ length: 60_000 }, (_, i) => [`k${i}`, "値"]));
  for (const input of [many, "a".repeat(600_000)]) await gate.use("deploy", input);
  for (const [, message] of gate.asked.mock.calls) {
    expect(message).toMatch(/^\(Only the first 500000 of \d+ characters are shown\)\n/);
    expect(message.length).toBeLessThan(500_100);
  }
});

it("始まったら、UNICREW が待っている合図を送る", () => {
  const gate = load([]);
  gate.start();
  expect(gate.setStatus).toHaveBeenCalledWith("unicrew-permission-gate", "ready:1");
});
