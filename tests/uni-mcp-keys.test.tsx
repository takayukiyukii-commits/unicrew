// UNI MCP の接続画面に入れた鍵を、PC の保存（localStorage）に残さない。前の版が残した鍵は、開いたときに読んでから消す。値は試験用の作り物。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UniMcpModal } from "@/components/UniMcpModal";
import { addClaudeMcp, addCodexMcp } from "@/lib/tauri";
import { UNI_MCP_ENDPOINTS } from "@/lib/uni-mcp-endpoints";

vi.mock("@/lib/tauri", async (load) => ({
  ...(await load<typeof import("@/lib/tauri")>()),
  isTauri: () => true,
  listClaudeMcp: vi.fn(async () => []), listCodexMcp: vi.fn(async () => []),
  addClaudeMcp: vi.fn(async () => {}), addCodexMcp: vi.fn(async () => ""),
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

it("保存しなくても、接続するときは入れた鍵を CLI の設定へ渡す", async () => {
  await act(async () => root.render(<UniMcpModal open onClose={() => {}} />));
  const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  act(() => type(input, SECRET));
  let row: HTMLElement | null = input.parentElement;
  while (row && !row.querySelector("button:not([disabled])")) row = row.parentElement;
  const connect = row!.querySelector<HTMLButtonElement>("button:not([disabled])")!;
  await act(async () => connect.click());
  const calls = [...vi.mocked(addClaudeMcp).mock.calls, ...vi.mocked(addCodexMcp).mock.calls];
  expect(calls.length).toBeGreaterThan(0);
  for (const [req] of calls) expect(req.headers).toEqual({ Authorization: `Bearer ${SECRET}` });
  expect(stored()).not.toContain(SECRET);
});
