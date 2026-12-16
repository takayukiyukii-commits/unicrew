import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), known: vi.fn() }));
vi.mock("@/lib/tauri", async (original) => ({ ...(await original<typeof import("@/lib/tauri")>()), acpSessionsList: fake.list, acpSessionRead: fake.read }));
vi.mock("@/lib/office/native-import", () => ({ hasNativeSession: fake.known }));

import { AcpSessions } from "@/components/AcpSessions";
import { setLocale } from "@/lib/i18n";
import type { Provider } from "@/lib/types";

let host: HTMLDivElement;
let root: Root;
const add = vi.fn(() => "saved" as const);
const row = (id: string, title: string | null = id, updated_at: string | null = null) => ({ id, title, updated_at });
const draw = (folder: string | null = "D:\\work", provider: Provider = "opencode") => act(async () => root.render(<AcpSessions provider={provider} folder={folder} add={add} />));
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.includes(name));
const click = (name: string) => act(async () => button(name)!.click());
/** 押して、終わるまで待つ（印を作る計算は、すぐには終わらない）。 */
const press = async (name: string) => {
  await click(name);
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(button("探す")!.disabled).toBe(false);
  });
};
const unfold = (open: boolean) => act(async () => {
  const details = host.querySelector("details")!;
  details.open = open;
  details.dispatchEvent(new Event("toggle"));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", webcrypto);
  setLocale("ja");
  fake.known.mockReturnValue(false);
  fake.list.mockResolvedValue({ rows: [row("a", "前の話", "2026-12-01T00:00:00Z"), row("b", null, "変な時刻")], next_cursor: "p2" });
  fake.read.mockResolvedValue({ lines: [{ role: "user", text: "直して" }], truncated: false });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("開いただけでは何も起動しない。作業フォルダが無ければ押せない", async () => {
  await draw();
  await unfold(true);
  expect(fake.list).not.toHaveBeenCalled();
  expect(fake.read).not.toHaveBeenCalled();
  expect(host.textContent).toContain("D:\\work");
  await draw(null);
  expect(button("探す")!.disabled).toBe(true);
  expect(host.textContent).toContain("先に作業フォルダを選んでください。");
});

it("探す→発言を確かめる→取り込む、の順に進む", async () => {
  await draw();
  await unfold(true);
  await press("探す");
  expect(fake.list).toHaveBeenCalledWith("opencode", "D:\\work", null);
  expect(host.textContent).toMatch(/2026/);
  expect(host.textContent).toContain("題のない会話");
  expect(host.textContent).not.toContain("変な時刻");
  expect(fake.read).not.toHaveBeenCalled();

  await press("前の話");
  expect(fake.read).toHaveBeenCalledWith("opencode", "D:\\work", "a");
  expect(host.textContent).toContain("直して");
  expect(host.querySelector("time")).toBeNull();
  expect(add).not.toHaveBeenCalled();
  await press("この会話を取り込む");
  expect(add).toHaveBeenCalledWith({ provider: "opencode", id: "a", title: "前の話", folder: "D:\\work",
    chat: { key: expect.stringMatching(/^[0-9a-f]{64}$/), messages: [{ role: "user", text: "直して" }], session: "a" } });
  expect(host.textContent).toContain("取り込みました。");
  expect(button("この会話を取り込む")).toBeUndefined();
});

it("OpenCode の会話は、送る前に、ネットの AI へ送ることがあると知らせる", async () => {
  const told = "新しい会話としてネットの AI へ送ることがあります";
  await draw();
  await press("探す");
  await press("前の話");
  expect(host.textContent).toContain(told);
  await press("この会話を取り込む");
  expect(host.textContent).toContain(told);
  fake.known.mockReturnValueOnce(true);
  await press("題のない会話");
  expect(host.textContent).not.toContain(told);
  // ほかの AI では言わない
  await draw("D:\\work", "kimi");
  await press("前の話");
  expect(host.textContent).toContain("直して");
  expect(host.textContent).not.toContain(told);
});

it("もうある会話は、起動せずに知らせる。途中で増えた場合も取り込んだとは言わない", async () => {
  await draw();
  await press("探す");
  fake.known.mockReturnValueOnce(true);
  await press("前の話");
  expect(host.textContent).toContain("この会話は、もう UNICREW にあります。");
  expect(fake.read).not.toHaveBeenCalled();
  await press("題のない会話");
  add.mockReturnValueOnce("already" as never);
  await press("この会話を取り込む");
  expect(add).toHaveBeenLastCalledWith(expect.objectContaining({ id: "b", title: "題のない会話" }));
  expect(host.textContent).not.toContain("取り込みました。");
  await press("題のない会話");
  await press("題のない会話");
  add.mockReturnValueOnce("failed" as never);
  await press("この会話を取り込む");
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("取り込めませんでした");
  expect(button("この会話を取り込む")).toBeDefined();
});

it("過去の発言が無い・長い会話は、その旨を示す", async () => {
  await draw();
  await press("探す");
  fake.read.mockResolvedValueOnce({ lines: [], truncated: false });
  await press("前の話");
  expect(host.textContent).toContain("過去の発言は読み込めませんが、続きから話せます。");
  expect(button("この会話を取り込む")).toBeDefined();
  fake.read.mockResolvedValueOnce({ lines: [{ role: "user", text: "x" }], truncated: true });
  await press("題のない会話");
  expect(host.textContent).toContain("新しい方だけを表示しています");
});

it("続きは重ねずに足し、終わったら「さらに表示」を消す", async () => {
  await draw();
  await press("探す");
  fake.list.mockResolvedValueOnce({ rows: [row("a", "前の話"), row("c", "3つ目")], next_cursor: null });
  await press("さらに表示");
  expect(fake.list).toHaveBeenLastCalledWith("opencode", "D:\\work", "p2");
  expect(host.querySelectorAll("[data-acp-session]")).toHaveLength(3);
  expect(button("さらに表示")).toBeUndefined();
  fake.list.mockResolvedValueOnce({ rows: [], next_cursor: null });
  await press("探す");
  expect(host.textContent).toContain("このフォルダの会話は見つかりませんでした。");
  // まだ続きがあるのに「無かった」とは言わない
  fake.list.mockResolvedValueOnce({ rows: [], next_cursor: "p2" });
  await press("探す");
  expect(host.textContent).not.toContain("見つかりませんでした");
  expect(host.textContent).toContain("「さらに表示」で続きを探せます");
  expect(button("さらに表示")).toBeTruthy();
});

it("失敗は決まった言葉だけで知らせ、相手の文は出さない", async () => {
  await draw();
  for (const [mark, text] of [["UNSUPPORTED", "入っている版では"], ["LOGIN", "ログインしてください"], ["TIMEOUT", "時間がかかりすぎた"], ["secret text", "会話を読み込めませんでした。"]]) {
    fake.list.mockRejectedValueOnce(mark);
    await press("探す");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain(text);
    expect(host.textContent).not.toContain("secret");
  }
});

it("閉じた後に届いた結果は使わない", async () => {
  let finish!: (value: unknown) => void;
  fake.list.mockReturnValueOnce(new Promise((done) => { finish = done; }));
  await draw();
  await unfold(true);
  await click("探す");
  expect(host.querySelector('[role="status"]')!.textContent).toBe("探しています…");
  await unfold(false);
  await act(async () => {
    finish({ rows: [row("late")], next_cursor: null });
    await new Promise((done) => setTimeout(done));
  });
  expect(host.textContent).not.toContain("late");
  expect(button("探す")!.disabled).toBe(false);
});
