import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationAutomation } from "@/components/ConversationAutomation";
import { useUnicrewUpdate } from "@/lib/use-unicrew-update";
import { checkUnicrewUpdate, downloadAndInstallUnicrewUpdate } from "@/lib/tauri";
import { setLocale } from "@/lib/i18n";
import { unaskedNames } from "@/lib/provider-registry";
import { searchSettings } from "@/lib/settings-search";
import { SETTINGS } from "@/lib/settings-registry";
import ja from "@/lib/messages/ja/chat.json";
import en from "@/lib/messages/en/chat.json";

vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(),
  checkUnicrewUpdate: vi.fn(), downloadAndInstallUnicrewUpdate: vi.fn(),
}));

const check = vi.mocked(checkUnicrewUpdate);
const install = vi.mocked(downloadAndInstallUnicrewUpdate);
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  host = document.createElement("div");
  root = createRoot(host);
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("日英の旧操作名から設定を探せる。自動化は一括でリセットしない", () => {
  const first = (s: string) => searchSettings(s, (d) => [d.id])[0]?.def.id;
  for (const messages of [ja, en]) {
    for (const k of ["auto.title", "auto.level.ask", "auto.level.tools", "auto.level.full"] as const) {
      expect(first(messages[k]), messages[k]).toBe("automation");
    }
  }
  for (const q of ["アップデートを確認", "最新版を確認", "Check for updates", "Check for latest"]) {
    expect(first(q), q).toBe("selfUpdate");
  }
  expect(SETTINGS.find((d) => d.id === "automation")).toMatchObject({ scope: "conversation", bulkResettable: false });
});

it.each(["ja", "en"] as const)("範囲と注意点を確認し、取り消しと保存失敗のときは有効に見せない %s", async (lang) => {
  setLocale(lang);
  const messages = lang === "ja" ? ja : en;
  const approve = vi.spyOn(window, "confirm").mockReturnValue(false);
  const change = vi.fn(() => false);
  const target = { id: "a", name: "Notes", workspace: "D:/samples", level: "ask" as const, staff: [], change };
  await act(async () => root.render(<ConversationAutomation target={target} />));
  const [ask, tools, full] = host.querySelectorAll("button");
  expect(ask.getAttribute("aria-pressed")).toBe("true");
  await act(async () => { ask.click(); tools.click(); full.click(); });
  expect(change).not.toHaveBeenCalled();
  expect(approve).toHaveBeenCalledTimes(2);
  for (const [i, level] of (["tools", "full"] as const).entries()) {
    const text = approve.mock.calls[i][0];
    for (const word of ["Notes", target.workspace, messages[`auto.desc.${level}`], messages["auto.warn"]]) expect(text).toContain(word);
  }
  approve.mockReturnValue(true);
  await act(async () => full.click());
  expect(change).toHaveBeenCalledWith("full");
  expect(host.querySelector("[role=alert]")).toBeTruthy();
  expect(full.getAttribute("aria-pressed")).toBe("false");
  await act(async () => root.render(<ConversationAutomation target={{ ...target, level: "full" }} />));
  expect(host.textContent).toContain(messages["auto.warn"]);
  await act(async () => ask.click());
  expect(approve).toHaveBeenCalledTimes(3);
  expect(change).toHaveBeenLastCalledWith("ask");
  await act(async () => root.render(<ConversationAutomation target={null} />));
  expect(host.querySelector("button")).toBeNull();
});

function Updates() {
  const app = useUnicrewUpdate();
  return <button onClick={app.onCheck}>{app.checkFailed || app.info?.version || app.progress}</button>;
}

it("起動直後に版を一度だけ確認し、自動で適用しない。手動確認失敗時に古い版を出さない", async () => {
  check.mockResolvedValueOnce({ available: true, version: "1.2.3", body: "", __token: 8 }).mockResolvedValue(null);
  await act(async () => root.render(<React.StrictMode><Updates /></React.StrictMode>));
  await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
  expect(check).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe("1.2.3");
  await act(async () => host.querySelector("button")!.click());
  expect(check).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("更新の確認に失敗");
  expect(install).not.toHaveBeenCalled();
});

it("先に手動確認した場合は裏で二重に確認しない", async () => {
  check.mockResolvedValue({ available: false, version: "", body: "", __token: 0 });
  await act(async () => root.render(<Updates />));
  await act(async () => {
    host.querySelector("button")!.click();
    host.querySelector("button")!.click();
    await vi.advanceTimersByTimeAsync(4_000);
  });
  expect(check).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toBe("");
  expect(install).not.toHaveBeenCalled();
});

it.each(["ja", "en"] as const)("「毎回聞く」のときだけ、許可を求めずに動く AI の名前を出す %s", async (lang) => {
  setLocale(lang);
  const messages = lang === "ja" ? ja : en;
  const target = { id: "a", name: "Notes", workspace: "D:/samples", level: "ask" as const, change: () => true,
    staff: [{ provider: "claude" }, { provider: "codex" }, { provider: "kiro" }] };
  const note = messages["auto.unaskedSometimes"].replace("{names}", unaskedNames(target.staff).join(lang === "ja" ? "・" : ", "));
  const show = (next: typeof target | (Omit<typeof target, "level"> & { level: "full" })) =>
    act(async () => root.render(<ConversationAutomation target={next} />));
  await show(target);
  expect(host.textContent).toContain(note);
  const [always, sometimes] = [messages["auto.unasked"], messages["auto.unaskedSometimes"]].map((text) => text.split("{names}")[1]);
  expect(host.textContent).not.toContain(always);
  await show({ ...target, staff: [{ provider: "kimi" }] });
  expect(host.textContent).toContain("Kimi" + sometimes);
  expect(host.textContent).not.toContain(always);
  // OpenCode の通常の編集は確認を求める。独自の拡張などを含めて無条件とは表示しない。
  await show({ ...target, staff: [{ provider: "kimi" }, { provider: "opencode" }] });
  expect(host.textContent).toContain(["OpenCode","Kimi"].join(lang === "ja" ? "・" : ", ") + sometimes);
  expect(host.textContent).not.toContain(always);
  await show({ ...target, staff: [{ provider: "claude" }, { provider: "gemini" }] });
  expect(host.textContent).not.toContain(always);
  expect(host.textContent).not.toContain(sometimes);
  await show({ ...target, level: "full" });
  expect(host.textContent).not.toContain(note);
});
