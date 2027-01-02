// UNI MCP の接続画面に入れた鍵を、PC の保存（localStorage）に残さない。前の版が残した鍵は、開いたときに読んでから消す。値は試験用の作り物。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UniMcpModal } from "@/components/UniMcpModal";
import { addClaudeMcp, addCodexMcp, listClaudeMcp, listCodexMcp, removeClaudeMcp, toggleClaudeMcp } from "@/lib/tauri";
import { mcpServerName, UNI_MCP_ENDPOINTS } from "@/lib/uni-mcp-endpoints";

vi.mock("@/lib/tauri", async (load) => ({
  ...(await load<typeof import("@/lib/tauri")>()),
  isTauri: () => true,
  listClaudeMcp: vi.fn(async () => []), listCodexMcp: vi.fn(async () => []),
  addClaudeMcp: vi.fn(async () => true), addCodexMcp: vi.fn(async () => ""), toggleClaudeMcp: vi.fn(async () => {}),
  removeClaudeMcp: vi.fn(async () => {}), removeCodexMcp: vi.fn(async () => ""),
}));

const SECRET = "SYNTHETIC_TEST_VALUE_0001";
const KEY = "unicrew.uni_mcp_keys.v1";
let host: HTMLElement;
let root: Root;

const type = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const stored = () => Object.keys(localStorage).map((k) => localStorage.getItem(k) ?? "").join("\n");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  localStorage.setItem("unicrew.locale", "ja");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("入れた鍵は画面にだけ持ち、PC には保存しない", () => {
  act(() => root.render(<UniMcpModal open onClose={() => {}} />));
  const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(input).not.toBeNull();
  const enabled = () => host.querySelectorAll("button:not([disabled])").length;
  const before = enabled();
  act(() => type(input, SECRET));
  expect(input.value).toBe(SECRET);
  // 画面の状態に入った（接続のボタンが押せるようになった）
  expect(enabled()).toBeGreaterThan(before);
  expect(stored()).not.toContain(SECRET);
});

it("前の版が保存した鍵は、開いたときに画面へ読み込んでから PC から消す", () => {
  const id = UNI_MCP_ENDPOINTS.find((e) => !e.noAuth)!.id;
  localStorage.setItem(KEY, JSON.stringify({ [id]: SECRET }));
  act(() => root.render(<UniMcpModal open onClose={() => {}} />));
  expect([...host.querySelectorAll<HTMLInputElement>('input[type="password"]')].some((i) => i.value === SECRET)).toBe(true);
  expect(localStorage.getItem(KEY)).toBeNull();
  expect(stored()).not.toContain(SECRET);
});

it("前の版の保存が読めない形なら、消さずに残す（元の中身を失わない）", () => {
  for (const broken of ["{壊れた", "[1]", JSON.stringify({ a: SECRET, b: 1 })]) {
    localStorage.setItem(KEY, broken);
    act(() => root.render(<UniMcpModal open onClose={() => {}} />));
    expect(localStorage.getItem(KEY)).toBe(broken);
    act(() => root.render(<></>));
  }
});

/** 鍵を入れて「接続」を押す */
async function connectFirst() {
  await act(async () => root.render(<UniMcpModal open onClose={() => {}} />));
  const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  act(() => type(input, SECRET));
  let row: HTMLElement | null = input.parentElement;
  while (row && !row.querySelector("button:not([disabled])")) row = row.parentElement;
  const connect = row!.querySelector<HTMLButtonElement>("button:not([disabled])")!;
  await act(async () => connect.click());
}

it("前に無効にした製品も、ここで接続したら使えるようにする。無効にしていなければ、設定には触らない", async () => {
  await connectFirst();
  expect(toggleClaudeMcp).not.toHaveBeenCalled();
  await act(async () => root.render(<></>));
  vi.mocked(addClaudeMcp).mockResolvedValueOnce(false);
  await connectFirst();
  const first = UNI_MCP_ENDPOINTS.find((e) => !e.noAuth)!;
  expect(vi.mocked(toggleClaudeMcp).mock.calls).toEqual([[mcpServerName(first.id), true]]);
});

it("保存しなくても、接続するときは入れた鍵を CLI の設定へ渡す", async () => {
  await connectFirst();
  const calls = [...vi.mocked(addClaudeMcp).mock.calls, ...vi.mocked(addCodexMcp).mock.calls];
  expect(calls.length).toBeGreaterThan(0);
  for (const [req] of calls) expect(req.headers).toEqual({ Authorization: `Bearer ${SECRET}` });
  expect(stored()).not.toContain(SECRET);
});

// Claude に登録はあるが「機能の追加」で無効にしてある製品
const first = UNI_MCP_ENDPOINTS.find((e) => !e.noAuth)!, name = mcpServerName(first.id);
const item = (enabled: boolean) => ({ id: name, name, enabled, scope: "user", kind: "mcp", source: "claude" }) as never;
const button = (label: string, within: ParentNode = host) => [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith(label))!;
const row = () => host.querySelector<HTMLElement>("[data-uni-mcp-off]")?.parentElement;
async function openWith(target: "claude" | "codex" | "both", claude: boolean | null, codex: boolean) {
  for (const f of [addClaudeMcp, addCodexMcp, toggleClaudeMcp, removeClaudeMcp]) vi.mocked(f).mockClear();
  localStorage.setItem("unicrew.uni_mcp_target.v1", target);
  vi.mocked(listClaudeMcp).mockResolvedValue(claude === null ? [] : [item(claude)]);
  vi.mocked(listCodexMcp).mockResolvedValue(codex ? [item(true)] : []);
  await act(async () => root.render(<UniMcpModal open onClose={() => {}} />));
}

it.each(["claude", "both"] as const)("登録はあるが無効にしてある製品は「接続中」と出さず、鍵を入れ直さなくても有効に戻せる（%s）", async (target) => {
  await openWith(target, false, true);
  expect(host.textContent).toContain("接続中 0 /");
  expect(row()!.textContent).toContain("いまは無効です");
  const connect = button("接続", row()!);
  expect(connect.disabled).toBe(false);
  vi.mocked(listClaudeMcp).mockResolvedValue([item(true)]);
  await act(async () => connect.click());
  // 登録（鍵）には触らず、有効に戻すだけ
  expect(vi.mocked(toggleClaudeMcp).mock.calls).toEqual([[name, true]]);
  expect(addClaudeMcp).not.toHaveBeenCalled();
  expect(addCodexMcp).not.toHaveBeenCalled();
  expect(host.textContent).toContain("接続中 1 /");
  expect(row()).toBeUndefined();
});

it("Codex にまだ無ければ、鍵を入れて接続したときに、両方で使えるようにする", async () => {
  await openWith("both", false, false);
  expect(button("接続", row()!).disabled).toBe(true);
  // 押せない間は「接続すると」と言わず、鍵を入れずに戻す道と、鍵が要るわけを言う
  expect(row()!.textContent).toContain("接続先を「Claude」にすると、鍵を入れずに戻せます。Codex にも足すときは、鍵を入れて接続してください。");
  await act(async () => button("🟠 Claude").click());
  expect(row()!.textContent).toContain("接続すると、また使えるようになります。");
  expect(button("接続", row()!).disabled).toBe(false);
  await act(async () => button("両方").click());
  act(() => type(row()!.querySelector<HTMLInputElement>('input[type="password"]')!, SECRET));
  expect(row()!.textContent).toContain("接続すると、また使えるようになります。");
  vi.mocked(addClaudeMcp).mockResolvedValueOnce(false);
  await act(async () => button("接続", row()!).click());
  expect(addClaudeMcp).toHaveBeenCalledTimes(1);
  expect(addCodexMcp).toHaveBeenCalledTimes(1);
  expect(vi.mocked(toggleClaudeMcp).mock.calls).toEqual([[name, true]]);
});

// 鍵は、窓を閉じても・対象を切り替えても、窓の中に残る。残った鍵を理由に、本人が無効にした製品を「ついでに」戻さない
const other = UNI_MCP_ENDPOINTS.filter((e) => !e.noAuth)[1];
const fields = () => [...host.querySelectorAll<HTMLInputElement>('input[type="password"]')];
const names = (f: typeof addClaudeMcp | typeof addCodexMcp) => vi.mocked(f as typeof addClaudeMcp).mock.calls.map(([req]) => req.name);
const all = () => act(async () => button("鍵が入っているものを全部接続").click());

it("つないだあとに無効にした製品は、開き直してほかの製品をまとめて接続しても、無効のまま。戻すのは、その行の「接続」だけ", async () => {
  await openWith("claude", null, false);
  act(() => type(fields()[0], SECRET));
  await all();
  expect(names(addClaudeMcp)).toEqual([name]);
  await act(async () => root.render(<UniMcpModal open={false} onClose={() => {}} />));
  await openWith("claude", false, false);
  expect(fields()[0].value).toBe(SECRET);
  expect(button("鍵が入っているものを全部接続").disabled).toBe(true);
  act(() => type(fields()[1], SECRET));
  await all();
  expect([names(addClaudeMcp), vi.mocked(toggleClaudeMcp).mock.calls]).toEqual([[mcpServerName(other.id)], []]);
  vi.mocked(addClaudeMcp).mockResolvedValueOnce(false);
  await act(async () => button("接続", row()!).click());
  expect(vi.mocked(toggleClaudeMcp).mock.calls).toEqual([[name, true]]);
});

it.each(["🟠 Claude", "両方"])("Codex のために打った鍵で、無効にした Claude の側を戻さない（対象を「%s」に切り替えたあと）", async (label) => {
  await openWith("codex", false, false);
  act(() => type(fields()[0], SECRET));
  vi.mocked(listCodexMcp).mockResolvedValue([item(true)]);
  await act(async () => button("接続").click());
  expect([names(addCodexMcp), names(addClaudeMcp)]).toEqual([[name], []]);
  await act(async () => button(label).click());
  act(() => type(fields()[1], SECRET));
  await all();
  expect([names(addClaudeMcp), vi.mocked(toggleClaudeMcp).mock.calls]).toEqual([[mcpServerName(other.id)], []]);
  expect(row()!.textContent).toContain("いまは無効です");
});

it("両方をまとめて接続するとき、Claude で無効の製品は、Codex の側だけを足す。消したあとに拒む印だけが残っている製品も、無効は解かない", async () => {
  await openWith("both", false, false);
  act(() => type(fields()[0], SECRET));
  await all();
  expect([names(addCodexMcp), names(addClaudeMcp), vi.mocked(toggleClaudeMcp).mock.calls]).toEqual([[name], [], []]);
  await act(async () => root.render(<></>));
  await openWith("claude", null, false);
  act(() => type(fields()[0], SECRET));
  vi.mocked(addClaudeMcp).mockResolvedValueOnce(false);
  await all();
  expect([names(addClaudeMcp), vi.mocked(toggleClaudeMcp).mock.calls]).toEqual([[name], []]);
});

it("まとめて接続では、本人が無効にした製品を戻さない。全切断では、無効の製品の登録も消す。Codex だけを選んだときは、Claude の無効を出さない", async () => {
  await openWith("claude", false, false);
  expect(button("鍵が入っているものを全部接続").disabled).toBe(true);
  await act(async () => button("全切断").click());
  expect(vi.mocked(removeClaudeMcp).mock.calls).toEqual([[name]]);
  await act(async () => root.render(<></>));
  await openWith("codex", false, true);
  expect(row()).toBeUndefined();
  expect(host.textContent).toContain("接続中 1 /");
});
