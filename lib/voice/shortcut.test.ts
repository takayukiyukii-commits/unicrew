import { afterEach, expect, it, vi } from "vitest";
import { checkBindings, defaultBindings, matchShortcut, resolveBindings } from "../shortcuts";
import { captureVoiceHold, finishOnRelease } from "./shortcut";
import { micId, micOrder, moveMic, preferredInput, remainingInputs } from "./microphones";

afterEach(() => vi.restoreAllMocks());

it("録音キーは会話の入力欄に限り、利用者のキー割り当ては追加で書き換えない", () => {
  const ctrl = new KeyboardEvent("keydown", { key: "D", ctrlKey: true, shiftKey: true });
  const cmd = new KeyboardEvent("keydown", { key: "D", metaKey: true, shiftKey: true });
  expect(matchShortcut(defaultBindings("pc"), ctrl, "office", "pc")).toBe("dictation");
  expect(matchShortcut(defaultBindings("mac"), cmd, "office", "mac")).toBe("dictation");
  expect(matchShortcut(defaultBindings("pc"), ctrl, "terminal", "pc")).toBeUndefined();
  expect(matchShortcut(resolveBindings("[]", null, "pc"), ctrl, "office", "pc")).toBeUndefined();
  expect(checkBindings([{ action: "dictation", key: "Ctrl+Shift+D", when: "all" }], "pc")?.reason).toBe("reserved");
});

it("押す時間の境は300ミリ秒。別のキーを離したときや次の録音には波及しない", () => {
  expect(finishOnRelease("auto", 299)).toBe(false);
  expect(finishOnRelease("auto", 300)).toBe(true);
  expect(finishOnRelease("hold", 0)).toBe(true);
  expect(finishOnRelease("toggle", 9999)).toBe(false);
  const event = new KeyboardEvent("keydown", { code: "KeyD", ctrlKey: true, shiftKey: true });
  const first = captureVoiceHold(event, "hold");
  first.clear();
  const next = captureVoiceHold(event, "hold");
  window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyF" }));
  expect(next.signal.aborted).toBe(false);
  window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", code: "ControlLeft" }));
  expect(next.signal.aborted).toBe(true);
  expect(first.signal.aborted).toBe(false);
  const last = captureVoiceHold(event, "hold");
  window.dispatchEvent(new Event("blur"));
  expect(last.signal.aborted).toBe(true);
});

it("標準マイクの別名と重複を省く。最初に接続中の機器を選び、許可前は保存済みの先頭を維持", () => {
  const device = (deviceId: string) => ({ kind: "device", label: "Mic " + deviceId, deviceId });
  const choices = micOrder([device("default"), device("communications"), null, device("A"), device("A"), device("B")]);
  expect(choices.map(micId)).toEqual(["A", "B", ""]);
  expect(micId(preferredInput(choices, [device("B"), device("A")]))).toBe("A");
  expect(micId(preferredInput(choices, [device("B")]))).toBe("B");
  expect(micId(preferredInput(choices, [device("")]))).toBe("A");
  expect(micId(preferredInput(choices, [device("C")]))).toBe("");
  expect(moveMic(choices, 2, -5).map(micId)).toEqual(["", "A", "B"]);
  expect(moveMic(choices, -1, 1)).toBe(choices);
  expect(remainingInputs(choices, ["", "default", "A", "C", "C"].map(device))).toEqual([device("C")]);
  expect(micOrder("bad")).toEqual([{ kind: "default" }]);
});
