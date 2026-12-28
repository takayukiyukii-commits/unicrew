// @vitest-environment node
import { expect, it } from "vitest";
import { applyResets, plannedResets } from "../settings-registry";
import { searchSettings } from "../settings-search";
import { composerEnter, composerRequiresModifier, sendKeyAria, sendMode, sendModifier, type SendSetting } from "./composer-enter";

const enter = { key: "Enter", code: "Enter", defaultPrevented: false, altKey: false, shiftKey: false,
  ctrlKey: false, metaKey: false, keyCode: 13, isComposing: false, repeat: false };

it("旧設定、改行、末尾の空行を見分ける。長い一行の折り返しでは変えない", () => {
  for (const value of ["", "単行".repeat(400), "one\ntwo", "one\r\ntwo", "\n", "one\r", "one\n"]) {
    const multiple = value.includes("\n") || value.includes("\r");
    for (const mode of [true, false, undefined, "multiline"] as const) {
      const needs = mode === true || mode === "multiline" && multiple;
      expect(composerRequiresModifier(mode, value)).toBe(needs);
      expect(composerEnter(enter, mode, value)).toBe(needs ? undefined : "send");
      for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
        expect(composerEnter({ ...enter, ...mod }, mode, value)).toBe("send");
        expect(composerEnter({ ...enter, ...mod, repeat: true }, mode, value)).toBe("ignore");
      }
      expect(sendKeyAria(mode, value, "pc")).toBe(needs ? "Control+Enter" : "Enter");
      expect(sendKeyAria(mode, value, "mac")).toBe(needs ? "Meta+Enter" : "Enter");
    }
  }
  expect(sendMode("other" as SendSetting)).toBe("ctrl");
  expect(sendModifier("mac")).toBe("Cmd+Enter");
});

it("変換、Shift、Alt、入力候補の選択、画面キーボードの改行で送らない", () => {
  for (const flag of [{ isComposing: true }, { keyCode: 229 }, { altKey: true }, { shiftKey: true },
    { defaultPrevented: true }, { key: "a" }]) {
    expect(composerEnter({ ...enter, ...flag, ctrlKey: true }, true, "A\nB")).toBeUndefined();
  }
  expect(composerEnter({ ...enter, code: "" }, undefined, "A")).toBeUndefined();
  expect(composerEnter({ ...enter, code: "NumpadEnter" }, undefined, "A")).toBe("send");
});

it("複数行の送信キーを検索して初期化しても作業場所の設定はそのまま", () => {
  const settings = { authMode: "subscription", showActivity: false, keepWorkspaceVisible: true, ctrlEnterToSend: "multiline" } as const;
  const items = plannedResets(settings).filter((item) => item.id === "sendKey");
  expect(items).toHaveLength(1);
  expect(applyResets(settings, items)).toEqual({ authMode: "subscription", showActivity: false, keepWorkspaceVisible: true });
  for (const word of ["複数行 送信", "multiline enter", "Cmd Enter"]) {
    expect(searchSettings(word, (d) => [d.id]).some(({ def }) => def.id === "sendKey")).toBe(true);
  }
});
