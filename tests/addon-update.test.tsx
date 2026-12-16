import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AddonsSection } from "@/components/AddonsSection";
import { applyAddonUpdate, checkAddonUpdates, type AddonUpdateSummary } from "@/lib/tauri";
import { setLocale } from "@/lib/i18n";
import { SETTINGS_KEY } from "@/lib/storage";

vi.mock("@/lib/tauri", async (original) => {
  const empty = async () => [];
  return {
    ...await original<typeof import("@/lib/tauri")>(),
    listClaudePlugins: empty, listClaudeSkills: empty, listClaudeMcp: empty, listCodexPlugins: empty,
    listCodexSkills: empty, listCodexMcp: empty, listClaudeMarketplaceCatalog: empty, listCodexMarketplaceCatalog: empty,
    checkAddonUpdates: vi.fn(), applyAddonUpdate: vi.fn(),
  };
});

const check = vi.mocked(checkAddonUpdates);
const apply = vi.mocked(applyAddonUpdate);
const lastKey = "unicrew.addons.updates.lastCheckedAt";
const result = (): AddonUpdateSummary => ({
  checked_at: Date.now(),
  items: ["one", "two", "one", "current"].map((id) => ({
    kind: "skill", id, name: id, current: "1", latest: "2", detail: null, has_update: id !== "current",
  })),
});
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
const save = (enabled: boolean) => localStorage.setItem(SETTINGS_KEY, JSON.stringify({ autoApplyAddonUpdates: enabled }));
const render = (enabled?: boolean, daily = true) => act(async () => {
  root.render(<React.StrictMode><AddonsSection autoCheckAddonUpdates={daily} autoApplyAddonUpdates={enabled} /></React.StrictMode>);
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.removeItem(lastKey);
  localStorage.removeItem(SETTINGS_KEY);
  setLocale("ja");
  check.mockResolvedValue(result());
  apply.mockResolvedValue("ok");
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  localStorage.removeItem(lastKey);
  localStorage.removeItem(SETTINGS_KEY);
});

it("既定は確認だけ。自動適用を後から選んでも古い一覧は適用しない", async () => {
  await render();
  expect(check).toHaveBeenCalledTimes(1);
  save(true);
  await render(true);
  expect(check).toHaveBeenCalledTimes(1);
  expect(apply).not.toHaveBeenCalled();
  const all = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "すべて更新");
  await act(async () => { all!.click(); });
  expect(apply.mock.calls).toEqual([["skill", "one"], ["skill", "two"]]);
});

it("明示的にオンなら今回検出した更新だけを重複なく適用する", async () => {
  save(true);
  await render(true);
  expect(check).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls).toEqual([["skill", "one"], ["skill", "two"]]);
});

it("自動確認を切ったときは手動で確認しても勝手に入れない", async () => {
  save(true);
  await render(true, false);
  expect(check).not.toHaveBeenCalled();
  const button = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "アップデート確認");
  await act(async () => { button!.click(); });
  expect(check).toHaveBeenCalledTimes(1);
  expect(apply).not.toHaveBeenCalled();
});

it.each(["closed", "disabled", "otherWindow"])("確認待ちで中止したら適用しない %s", async (reason) => {
  let complete!: (value: AddonUpdateSummary) => void;
  check.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
  save(true);
  await render(true);
  if (reason === "closed") act(() => root.render(null));
  if (reason === "disabled") await render(false);
  if (reason === "otherWindow") save(false);
  await act(async () => { complete(result()); });
  expect(apply).not.toHaveBeenCalled();
});

it("途中で自動適用を切ったら次の項目を入れない", async () => {
  save(true);
  apply.mockImplementationOnce(async () => { save(false); return "ok"; });
  await render(true);
  expect(apply.mock.calls).toEqual([["skill", "one"]]);
  expect(host.textContent).toContain("1 件のアップデートがあります");
});
