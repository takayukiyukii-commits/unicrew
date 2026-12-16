import { expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { RoutinesModal } from "@/components/RoutinesModal";
import { setLocale } from "@/lib/i18n";
import { saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { targetOf } from "@/lib/routine-target";
import { loadRoutines, saveRoutines } from "@/lib/routines";
import { unaskedNames } from "@/lib/provider-registry";
import messages from "@/lib/messages/ja/common.json";

const checkModules = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ isTauri: () => true, checkModules }));

it.each([false, true])("作業場所の準備失敗時は元に送らず、会話と必要なサブモジュールがそろってから登録（途中の取得 %s）", async (partial) => {
  checkModules.mockReset();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  const source = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/src", now: 1 });
  const next = { ...source, id: "job", workspace: "D:/job",
    ...(partial ? { worktreeStart: { start: "a".repeat(40), sourceBranch: "dev",
      modules: { complete: false, mode: "recursive" as const } } } : {}),
    worktree: { branch: "unicrew/job/routine", root: "D:/job", source: "D:/src" } };
  expect(saveOffices([source])).toBe(true);
  const create = vi.fn().mockResolvedValueOnce("cancelled").mockResolvedValueOnce(null).mockImplementationOnce(async () => {
    if (partial) expect(saveOffices([source, next])).toBe(true);
    return targetOf(next);
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = (open: boolean) => act(async () => {
    root.render(<RoutinesModal open={open} conversationId={source.id} createWorkspace={create} stopWorkflow={() => false} onClose={() => {}} />);
  });
  const button = (label: string) => Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes(label))!;
  const click = (node: HTMLElement) => act(async () => { node.click(); });
  try {
    await render(true);
    await click(button("朝の報告"));
    const select = Array.from(container.querySelectorAll("select")).find((s) => [...s.options].some((o) => o.value === source.id))!;
    await act(async () => {
      select.value = source.id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(container.querySelector<HTMLInputElement>("input[type=checkbox]")!);
    await click(button("別フォルダを作って予定を追加"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(loadRoutines()).toEqual([]);
    await click(button("別フォルダを作って予定を追加"));
    expect(create).toHaveBeenCalledWith(targetOf(source), expect.stringContaining("朝の報告"));
    expect(loadRoutines()).toEqual([]);
    await click(button("別フォルダを作って予定を追加"));
    expect(button("ルーティーンを追加").disabled).toBe(!partial);
    expect(loadRoutines()).toEqual([]);
    expect(checkModules).not.toHaveBeenCalled();
    if (partial) {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("サブモジュール");
      checkModules.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      await click(button("ルーティーンを追加"));
      expect(checkModules).toHaveBeenCalledWith("D:/job", "D:/job", "unicrew/job/routine", "recursive");
      expect(loadRoutines()).toEqual([]);
    }
    await render(false);
    expect(saveOffices([source, next])).toBe(true);
    await render(true);
    await click(button("ルーティーンを追加"));
    expect(create).toHaveBeenCalledTimes(3);
    expect(checkModules).toHaveBeenCalledTimes(partial ? 2 : 0);
    expect(loadRoutines().map((r) => r.target)).toEqual([targetOf(next)]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("許可を求めずに動く AI がいる会話は、名前と理由を出し、裏での実行を新しくオンにできない。オンならオフにできる", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { ...navigator, locks: {} });
  localStorage.clear();
  setLocale("ja");
  const source = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/src", now: 1 });
  const job = { ...source, id: "job", workspace: "D:/job", worktree: { branch: "unicrew/job/routine", root: "D:/job", source: "D:/src" } };
  const mixed = { ...job, staff: job.staff.map((s, i) => i ? s : { ...s, provider: "codex" as const }) };
  const save = (background: boolean) => saveRoutines([{ id: "daily", label: "点検", prompt: "確認", target: targetOf(job)!, enabled: true, background,
    createdAt: 1, schedule: { type: "daily", hour: 1, minute: 0 } }]);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const show = async (office: typeof job, background: boolean) => {
    save(background);
    expect(saveOffices([source, office])).toBe(true);
    for (const open of [false, true]) await act(async () => {
      root.render(<RoutinesModal open={open} conversationId={source.id} createWorkspace={vi.fn()} stopWorkflow={() => false} onClose={() => {}} />);
    });
    const label = [...container.querySelectorAll("label")].find((l) => l.textContent === messages["routines.background"])!;
    return { box: label.querySelector("input")!, text: label.parentElement!.textContent! };
  };
  const reason = messages["routines.backgroundUnasked"].replace("{names}", unaskedNames(mixed.staff).join("・"));
  try {
    const plain = await show(job, false);
    expect(plain.text).toContain(messages["routines.backgroundHint"]);
    expect(plain.box.disabled).toBe(false);
    const off = await show(mixed, false);
    expect(off.text).toContain(reason);
    expect(off.box.disabled).toBe(true);
    const maybe = await show({ ...mixed, staff: mixed.staff.map((s, i) => i ? s : { ...s, provider: "kimi" as const }) }, false);
    expect(maybe.text).toContain(messages["routines.backgroundUnasked"].replace("{names}", "Kimi"));
    expect(maybe.box.disabled).toBe(true);
    const on = await show(mixed, true);
    expect(on.text).toContain(reason);
    expect(on.box.disabled).toBe(false);
    await act(async () => on.box.click());
    expect(loadRoutines()[0].background).not.toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
