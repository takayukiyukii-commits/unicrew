import { expect, it, vi } from "vitest";
const open = vi.hoisted(() => vi.fn(async (_name: string, _args: { url: string }) => {}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: open }));
vi.mock("./tauri", () => ({ isTauri: () => true }));
const told = vi.hoisted(() => vi.fn());
vi.mock("./toast", () => ({ showToast: told }));
const shell = vi.hoisted(() => vi.fn(async (_target: string) => {}));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: shell }));
import { openExternal } from "./preview-window";
import { setLocale } from "./i18n";
import { mailLink, openMail, openSystemPage } from "./web-view";

it("ブラウザで開くときは、通信の中継を引き継がせない口を通る", async () => {
  await openExternal("https://example.com/a?b=1");
  await openSystemPage("https://example.com/");
  expect(open.mock.calls).toEqual([["open_web_page", { url: "https://example.com/a?b=1" }], ["open_web_page", { url: "https://example.com/" }]]);
  open.mockClear();
});

it("メールのリンクは宛先だけのものを開き、件名や本文を仕込んだものは開かない", async () => {
  expect(mailLink("mailto:a@example.com")).toBe(true);
  await openMail("mailto:a@example.com");
  expect(open.mock.calls).toEqual([["open_web_page", { url: "mailto:a@example.com" }]]);
  for (const bad of [undefined, "", "mailto:", "mailto:a@example.com?body=x", "mailto:a@example.com b", "https://example.com/", "file:///a"]) {
    expect(mailLink(bad), bad).toBe(false);
    await expect(openMail(bad ?? "")).rejects.toThrow("WEB_URL");
  }
  expect(open).toHaveBeenCalledTimes(1);
});

it("外で開けなかったときは、ページかファイルかに合わせて知らせる", async () => {
  setLocale("ja");
  await openExternal("https://example.com/");
  expect(told).not.toHaveBeenCalled();
  vi.spyOn(console, "error").mockImplementation(() => {});
  open.mockRejectedValueOnce(new Error("ブラウザが無い"));
  await openExternal("https://example.com/");
  shell.mockRejectedValueOnce(new Error("開く相手が無い"));
  await openExternal("D:/sample/index.html");
  expect(told.mock.calls).toEqual([["ページを開けませんでした。", "error"], ["ファイルを開けませんでした。保存場所と選んだアプリを確認してください。", "error"]]);
});
