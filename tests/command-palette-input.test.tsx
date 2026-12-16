import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommandPalette } from "@/components/CommandPalette";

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
