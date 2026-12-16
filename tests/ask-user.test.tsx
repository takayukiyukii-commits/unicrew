import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { askUser } from "@/lib/ask-user";
import { setLocale } from "@/lib/i18n";

const native = vi.hoisted(() => ({ desktop: true, confirm: vi.fn() }));
vi.mock("@/lib/tauri", async (load) => ({ ...await load<object>(), isTauri: () => native.desktop }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: native.confirm }));

beforeEach(() => { native.desktop = true; native.confirm.mockReset(); setLocale("ja"); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("「はい」の答えが来るまで待ち、取り消しと失敗では実行しない", async () => {
  // デスクトップ版と同じ形に差し替える（答えを待たずに Promise を返す）
  const replaced = vi.fn(async () => true);
  vi.stubGlobal("confirm", replaced);
  let answer!: (yes: boolean) => void;
  native.confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => { answer = resolve; }));
  let result: boolean | undefined;
  const asked = askUser("消しますか").then((yes) => { result = yes; });
  await vi.waitFor(() => expect(native.confirm).toHaveBeenCalledOnce());
  expect(result).toBeUndefined();
  answer(true);
  await asked;
  expect(result).toBe(true);
  native.confirm.mockResolvedValueOnce(false);
  expect(await askUser("消しますか")).toBe(false);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  native.confirm.mockRejectedValueOnce(new Error("試験"));
  expect(await askUser("消しますか")).toBe(false);
  expect(replaced).not.toHaveBeenCalled();
});

it("続けて押しても、同じ確認の窓は1つだけ出す。終われば次の確認を出せる", async () => {
  let answer!: (yes: boolean) => void;
  native.confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => { answer = resolve; })).mockResolvedValue(true);
  const first = askUser("止めますか");
  expect(await askUser("止めますか")).toBe(false);
  await vi.waitFor(() => expect(native.confirm).toHaveBeenCalledOnce());
  answer(true);
  expect(await first).toBe(true);
  expect(await askUser("止めますか")).toBe(true);
  expect(native.confirm).toHaveBeenCalledTimes(2);
});

it("ボタンの文は表示言語に合わせる", async () => {
  native.confirm.mockResolvedValue(true);
  await askUser("a");
  expect(native.confirm).toHaveBeenLastCalledWith("a", expect.objectContaining({ okLabel: "OK", cancelLabel: "キャンセル" }));
  setLocale("en");
  await askUser("b", { ok: "Quit", cancel: "Stay" });
  expect(native.confirm).toHaveBeenLastCalledWith("b", expect.objectContaining({ okLabel: "Quit", cancelLabel: "Stay" }));
});

it("画面のコードは、答えを待たない window.confirm を直接使わない", () => {
  const found: string[] = [];
  let read = 0;
  const visit = (folder: string) => {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, item.name);
      if (item.isDirectory()) { visit(path); continue; }
      if (!/\.tsx?$/.test(item.name) || /\.test\.tsx?$/.test(item.name) || path === join("lib", "ask-user.ts")) continue;
      read++;
      const code = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
      // 窓を変数や式で受けて呼ぶ形（defaultView?.confirm( や `?? window).confirm(`）も拾う。
      if (/(?<![\w.$"'`])(?:window|globalThis|self|[\w.]*[vV]iew|win)\s*\)?\s*(?:\?\.|\.)\s*confirm\b|\)\s*(?:\?\.|\.)\s*confirm\s*\(|(?<![\w.$"'`])confirm\s*\((?!\))/.test(code)) found.push(path);
    }
  };
  for (const folder of ["app", "components", "lib"]) visit(folder);
  expect(read).toBeGreaterThan(200);
  expect(found).toEqual([]);
});
