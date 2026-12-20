import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommandPalette } from "@/components/CommandPalette";
import { applyAppearance, contrastRatio } from "@/lib/appearance";

it.each(["#202020", "#757575"])("背景 %s で入力、候補、選択行、検索の一致文字の比を 4.5 以上に保つ", async bg => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const oldScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const color = (name: string) => document.documentElement.style.getPropertyValue("--color-" + name);
  try {
    applyAppearance({ preset: "default", bg });
    await act(async () => root.render(<CommandPalette open onClose={vi.fn()} commands={
      ["設定を開く", "設定を探す"].map(label => ({ id: label, label, category: "設定", description: label, run: vi.fn() }))
    } />));
    const input = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "設定");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const panel = host.querySelector("[data-command-palette] > div")!;
    expect(panel.className).toContain("bg-[var(--color-panel,var(--color-bg))]");
    expect(panel.className).toContain("text-[var(--color-text)]");
    expect(input.className).toContain("bg-transparent");
    expect(panel.querySelector("[data-cmd-index='0']")!.className).toContain("bg-[var(--color-picked)]");
    expect(panel.querySelector("[data-cmd-index='1']")!.className).toContain("hover:bg-[var(--color-surface)]");
    expect(panel.querySelector(".font-semibold")!.className).toContain("text-[var(--color-panel-accent)]");
    expect(panel.innerHTML).not.toContain("bg-white");
    for (const fg of ["text", "secondary-text", "panel-accent"]) {
      for (const surface of ["panel", "surface", "picked"]) {
        expect(contrastRatio(color(fg), color(surface))).toBeGreaterThanOrEqual(4.5);
      }
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    HTMLElement.prototype.scrollIntoView = oldScroll;
    applyAppearance(undefined);
    vi.unstubAllGlobals();
  }
});

it("一覧を開いた直後の Esc で閉じる。日本語変換中の確定と取消は入力に任せる", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onClose = vi.fn();
  const run = vi.fn();
  const second = vi.fn();
  const oldScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    await act(async () => root.render(<CommandPalette open onClose={onClose}
      commands={[{ id: "test", label: "試験", category: "設定", run },
        { id: "second", label: "次の項目", category: "設定", run: second }]} />));
    expect(document.activeElement).toBe(host.querySelector("input"));
    const press = (key: string, isComposing: boolean, keyCode = 0) => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, isComposing, keyCode }));
    };
    press("Escape", true);
    press("Enter", true);
    press("Enter", false, 229);
    expect(run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    press("Escape", false);
    expect(onClose).toHaveBeenCalledTimes(1);
    const row = host.querySelectorAll("button")[1];
    await act(async () => row.focus());
    press("Escape", false);
    expect(onClose).toHaveBeenCalledTimes(2);
    // キーボードやタッチでは、マウスが行に乗らないまま実行される。
    await act(async () => host.querySelector("button")!.focus());
    await act(async () => row.click());
    expect(run).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    HTMLElement.prototype.scrollIntoView = oldScroll;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
