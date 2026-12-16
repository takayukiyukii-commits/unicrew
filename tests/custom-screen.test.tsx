import { readFileSync } from "node:fs";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CustomScreenSettings } from "@/components/CustomScreenSettings";
import { screenError, screenStatus, type ScreenStatus } from "@/lib/custom-screen";
import { setLocale } from "@/lib/i18n";
import { searchSettings } from "@/lib/settings-search";
import { UNICREW_VERSION } from "@/lib/whatsnew";
import en from "@/lib/messages/en/common.json";
import ja from "@/lib/messages/ja/common.json";

const fake = vi.hoisted(() => ({ tauri: true, invoke: vi.fn() }));
vi.mock("@/lib/tauri", async (original) => ({ ...await original<typeof import("@/lib/tauri")>(), isTauri: () => fake.tauri }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fake.invoke }));

const status = (over: Partial<ScreenStatus> = {}): ScreenStatus => ({ supported: true, active: false, saved: "none", source: "", ...over });
const READY = status({ saved: "ready", source: "D:/unicrew/out" });
type Key = keyof typeof ja;
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  fake.tauri = true;
  fake.invoke.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const open = async (first: ScreenStatus | Error) => {
  if (first instanceof Error) fake.invoke.mockRejectedValueOnce(first);
  else fake.invoke.mockResolvedValueOnce(first);
  act(() => root.render(<CustomScreenSettings />));
  await act(async () => { await vi.waitFor(() => expect(fake.invoke).toHaveBeenCalled()); });
};
const button = (key: Key) => [...host.querySelectorAll("button")].find((b) => b.textContent === ja[key]);
const has = (key: Key) => host.textContent!.includes(ja[key]);
const calls = () => fake.invoke.mock.calls.map(([name]) => name);

it("状態ごとに、いまの様子と押せるものを出す", async () => {
  for (const [now, shown, hidden, buttons] of [
    [status(), [], ["customScreen.ready", "customScreen.stale", "customScreen.active", "customScreen.removed", "customScreen.recover"], ["customScreen.choose"]],
    [READY, ["customScreen.ready", "customScreen.recover", "customScreen.copyNote"], ["customScreen.active", "customScreen.stale"], ["customScreen.change", "customScreen.remove"]],
    [status({ saved: "stale", source: "D:/unicrew/out" }), ["customScreen.stale"], ["customScreen.ready", "customScreen.recover"], ["customScreen.change", "customScreen.remove"]],
    [status({ active: true, saved: "ready" }), ["customScreen.active", "customScreen.ready", "customScreen.recover"], ["customScreen.removed"], ["customScreen.change", "customScreen.remove"]],
    [status({ active: true }), ["customScreen.active", "customScreen.removed", "customScreen.recover"], ["customScreen.ready"], ["customScreen.choose"]],
  ] as [ScreenStatus, Key[], Key[], Key[]][]) {
    await open(now);
    expect(has("customScreen.warn")).toBe(true);
    for (const key of shown) expect(has(key), `${JSON.stringify(now)} ${key}`).toBe(true);
    for (const key of hidden) expect(has(key), `${JSON.stringify(now)} ${key}`).toBe(false);
    expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual(buttons.map((key) => ja[key]));
    if (now.source) expect(host.textContent).toContain(now.source);
    act(() => root.unmount());
    root = createRoot(host);
    fake.invoke.mockReset();
  }
});

it("使えない版・ブラウザ・確かめられないときは、ボタンを出さない", async () => {
  await open(status({ supported: false }));
  expect(has("customScreen.unsupported")).toBe(true);
  expect(host.querySelector("button")).toBeNull();
  act(() => root.unmount());
  root = createRoot(host);
  await open(new Error("gone"));
  expect(has("cliCommand.unread")).toBe(true);
  expect(host.querySelector("button")).toBeNull();
  fake.invoke.mockClear();
  fake.tauri = false;
  expect(await screenStatus()).toEqual(status({ supported: false }));
  expect(fake.invoke).not.toHaveBeenCalled();
});

it("続けて押しても命令は1回だけ。場所は渡さず、終わると次に開くときの案内が出る", async () => {
  await open(status());
  let finish!: (s: ScreenStatus) => void;
  fake.invoke.mockReturnValueOnce(new Promise((done) => { finish = done; }));
  const choose = button("customScreen.choose")!;
  await act(async () => { choose.click(); choose.click(); });
  await act(async () => { choose.click(); });
  expect(calls()).toEqual(["custom_screen_status", "custom_screen_choose"]);
  expect(fake.invoke.mock.calls[1][1]).toEqual({ english: false });
  expect(has("customScreen.working")).toBe(true);
  expect(choose.getAttribute("aria-disabled")).toBe("true");
  await act(async () => finish(READY));
  expect(has("customScreen.working")).toBe(false);
  expect(has("customScreen.ready")).toBe(true);
  expect(button("customScreen.change")!.getAttribute("aria-disabled")).toBe("false");
});

it("調べている間に設定を閉じて開き直しても、続きを見せて終わりを受け取る", async () => {
  await open(status());
  let finish!: (s: ScreenStatus) => void;
  fake.invoke.mockReturnValueOnce(new Promise((done) => { finish = done; }));
  await act(async () => button("customScreen.choose")!.click());
  act(() => root.render(null));
  fake.invoke.mockResolvedValueOnce(status());
  await act(async () => root.render(<CustomScreenSettings />));
  await act(async () => { await vi.waitFor(() => expect(host.textContent).toContain(ja["customScreen.working"])); });
  await act(async () => button("customScreen.choose")!.click());
  expect(calls()).toEqual(["custom_screen_status", "custom_screen_choose", "custom_screen_status"]);
  await act(async () => finish(READY));
  expect(has("customScreen.working")).toBe(false);
  expect(has("customScreen.ready")).toBe(true);
  fake.invoke.mockResolvedValueOnce(status());
  await act(async () => button("customScreen.remove")!.click());
  expect(calls().at(-1)).toBe("custom_screen_remove");
});

it("やめると次から元の画面になると伝え、キーボードの位置は残るボタンへ移る", async () => {
  await open(READY);
  fake.invoke.mockResolvedValueOnce(status());
  const remove = button("customScreen.remove")!;
  remove.focus();
  await act(async () => remove.click());
  expect(calls().at(-1)).toBe("custom_screen_remove");
  expect(has("customScreen.removed")).toBe(true);
  expect(document.activeElement).toBe(button("customScreen.choose"));
});

it("失敗の種類ごとに理由を出し、前の状態は変えない", async () => {
  await open(READY);
  for (const [code, key] of [
    ["noIndex", "noIndex"], ["mark", "mark"], ["link", "link"], ["outside", "outside"], ["own", "own"], ["size", "size"], ["read", "read"], ["busy", "busy"], ["version:", "read"],
  ]) {
    fake.invoke.mockRejectedValueOnce(code);
    await act(async () => button("customScreen.change")!.click());
    expect(host.querySelector("[role=alert]")!.textContent, code).toBe(ja[`customScreen.error.${key}` as Key]);
    expect(has("customScreen.ready")).toBe(true);
  }
  fake.invoke.mockRejectedValueOnce("version:0.9.0");
  await act(async () => button("customScreen.change")!.click());
  const said = host.querySelector("[role=alert]")!.textContent!;
  expect(said).toContain("0.9.0");
  expect(said).toContain(UNICREW_VERSION);
  expect(said).not.toContain("{");
  fake.invoke.mockResolvedValueOnce(READY);
  await act(async () => button("customScreen.change")!.click());
  expect(host.querySelector("[role=alert]")).toBeNull();
});

it("Rust が返す符号は、全部画面の文になる。日英の鍵はそろっている", () => {
  const rust = readFileSync("src-tauri/src/custom_screen.rs", "utf8");
  const codes = [...rust.split("fn code(")[1].split("\n}")[0].matchAll(/=> "([a-zA-Z]+)"/g)].map((m) => m[1]);
  expect(codes.length).toBeGreaterThan(6);
  for (const code of codes) expect(screenError(code).key, code).toBe(`customScreen.error.${code}`);
  const keys = (messages: object) => Object.keys(messages).filter((key) => key.startsWith("customScreen.")).sort();
  expect(keys(ja)).toEqual(keys(en));
  for (const code of codes) expect(keys(ja)).toContain(`customScreen.error.${code}`);
});

it("設定を探す欄から見つかる", () => {
  for (const word of ["自分で作った画面", "元の画面", "custom screen"]) {
    expect(searchSettings(word, (d) => [ja[d.labelKey as Key]]).map((hit) => hit.def.id), word).toContain("customScreen");
  }
});

// ここから下は、起動の順番を Rust の文字で確かめる。窓を出さずに確かめる方法が無く、入れ替わると戻る道がなくなるため。
const code = (file: string) => readFileSync(`src-tauri/src/${file}`, "utf8").replace(/\r\n/g, "\n").replace(/^\s*\/\/.*$/gm, "");
const inOrder = (text: string, ...parts: string[]) => {
  const at = parts.map((part) => text.indexOf(part));
  return at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1]));
};

it("聞くのは .setup の中で、窓を作る前。依頼はその前に預かる", () => {
  const setup = code("lib.rs").split(".setup(|app| {")[1].split(".on_window_event(")[0];
  expect(inOrder(setup, "cli_command::on_start(", "custom_screen::ask_on_start(", "conversation_window::create_main(", "attention::mark_own_screen(")).toBe(true);
  const run = code("lib.rs").split("pub fn run() {")[1];
  expect(inOrder(run, "conversation_window::prepare(&mut context)", "custom_screen::install(&mut context)", ".plugin(custom_screen::guard())", ".setup(|app| {", ".build(context)")).toBe(true);
});

it("聞いている間の2回目の起動は、依頼を預けるだけで窓を作らない", () => {
  const second = code("cli_command.rs").split("pub fn second_launch(")[1].split("\n}\n")[0];
  expect(inOrder(second, "keep(app, request)", "custom_screen::asking()", "return;", "create_main(")).toBe(true);
});

it("小窓の部品は Windows の中だけで使い、×を許可と読む小窓を使わない", () => {
  const rust = code("custom_screen.rs");
  const parts = rust.split("rfd::");
  expect(parts).toHaveLength(2);
  expect(parts[0].trimEnd().endsWith("use")).toBe(true);
  expect(parts[0].slice(parts[0].lastIndexOf("#[cfg("))).toMatch(/^#\[cfg\(windows\)\]\nfn question\(/);
  expect(rust).not.toContain(".message(");
  const cargo = readFileSync("src-tauri/Cargo.toml", "utf8").replace(/\r\n/g, "\n");
  expect(inOrder(cargo, "[target.'cfg(windows)'.dependencies]", "\nrfd = ", "[target.'cfg(windows)'.dev-dependencies]")).toBe(true);
});
