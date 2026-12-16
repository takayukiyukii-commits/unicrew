import { afterEach, describe, expect, it } from "vitest";
import { applyReading, editorOptions, fontSize, fontStack, localFontName } from "./reading";
import { applyResets, plannedResets } from "./settings-registry";
import { saveChanges, syncLiveSettings, updateSettings } from "./settings-store";
import { loadSettings, saveSettings } from "./storage";

describe("表示の書体と大きさ", () => {
  afterEach(() => localStorage.clear());

  it("標準の見え方を保ち、役割に応じて大きさを制限する", () => {
    for (const [key, min, normal, max] of [
      ["interface", 12, 16, 20], ["chat", 12, 14, 20], ["code", 10, 13, 18], ["terminal", 9, 13, 24],
    ] as const) {
      for (const value of [null, NaN, true, "17", undefined, Infinity]) expect(fontSize(key, value)).toBe(normal);
      expect(fontSize(key, -1)).toBe(min);
      expect(fontSize(key, 250)).toBe(max);
      expect(fontSize(key, 15.6)).toBe(16);
    }
  });

  it("端末の書体名を一つだけ受け取る。別のスタイルや外部の場所は指定できない", () => {
    for (const name of ["游明朝", "BIZ UDGothic", "SF-Mono", "Cascadia Mono", "Font_1.1"]) {
      expect(localFontName(" " + name + " ")).toBe(name);
      expect(fontStack("terminal", name)).toContain('"' + name + '", ui-monospace');
    }
    for (const value of [[], {}, "A\nB", "a,b", "X; width: 9px", "url(https://example.org)", "X\u202eY", "var(--fake)", '"A"', "a".repeat(81)]) {
      expect(localFontName(value)).toBe("");
      expect(fontStack("chat", value)).toBe(fontStack("chat", undefined));
    }
  });

  it("会話・コード・画面は別々に調整して戻せる。外観の色は保つ", () => {
    const root = document.createElement("div");
    root.style.setProperty("--color-bg", "#ffffff");
    applyReading(root, { chatFont: "Meiryo UI", interfaceFont: "Arial", codeFont: "Consolas",
      chatSize: 18, codeSize: 12, interfaceSize: 19, fontSmoothing: false, wordWrap: false });
    expect(editorOptions({ codeFont: "Consolas", codeSize: 12, wordWrap: false })).toMatchObject({
      fontSize: 12, wordWrap: "off", fontFamily: expect.stringMatching(/^"Consolas",/),
    });
    expect(editorOptions({})).toMatchObject({ fontSize: 13, wordWrap: "on" });
    expect(root.style.fontSize).toBe("19px");
    expect(root.style.getPropertyValue("--font-size-prompt")).toBe("18px");
    expect(root.style.getPropertyValue("--font-size-code")).toBe("12px");
    expect(root.style.getPropertyValue("--font-mono")).toMatch(/^"Consolas",/);
    expect(root.style.getPropertyValue("--font-sans")).toMatch(/^"Arial",/);
    expect(root.style.getPropertyValue("--font-composer")).toMatch(/^"Meiryo UI",/);
    expect(root.style.getPropertyValue("--font-smoothing")).toBe("auto");
    expect(root.dataset.wrapCode).toBe("false");
    applyReading(root, {});
    expect(root.dataset.wrapCode).toBe("true");
    expect(root.style.fontSize).toBe("");
    expect(root.style.getPropertyValue("--font-smoothing")).toBe("antialiased");
    expect(root.style.getPropertyValue("--color-bg")).toBe("#ffffff");
    for (const key of ["--font-sans", "--font-mono", "--font-composer", "--reading-ui"]) {
      expect(root.style.getPropertyValue(key)).toBe("");
    }
  });

  it("旧サイズを引き継ぎ、戻した後は古い値を再適用しない", () => {
    localStorage.setItem("unicrew.terminal.fontSize.v1", "22");
    const old = loadSettings();
    expect(old.terminalSize).toBe(22);
    expect(updateSettings({ terminalFont: "Menlo", chatWidth: "wide", codeSize: 12 }).ok).toBe(true);
    const before = loadSettings();
    expect(before.terminalSize).toBe(22);
    const resets = plannedResets(before, "appearance");
    expect(resets.map((r) => r.id).sort()).toEqual(["chatWidth", "codeSize", "terminalFont", "terminalSize"]);
    const after = applyResets(before, resets);
    expect(saveChanges(before, after).ok).toBe(true);
    expect(loadSettings().terminalSize).toBe(13);
    expect(plannedResets(loadSettings(), "appearance")).toEqual([]);
    // 前の版は旧キーだけを読む。戻したあとの大きさも同じ値で渡す
    expect(localStorage.getItem("unicrew.terminal.fontSize.v1")).toBe("13");
  });

  it("ターミナルの大きさを変えたら、前の版が読む旧キーにも同じ値を書く。ほかの設定だけなら旧キーを作らない", () => {
    const old = "unicrew.terminal.fontSize.v1";
    expect(updateSettings({ codeSize: 12 }).ok).toBe(true);
    expect(localStorage.getItem(old)).toBeNull();
    localStorage.setItem(old, "16");
    expect(updateSettings({ terminalSize: 20 }).ok).toBe(true);
    expect(localStorage.getItem(old)).toBe("20");
    saveSettings({ ...loadSettings(), terminalSize: 11 });
    expect(localStorage.getItem(old)).toBe("11");
    expect(loadSettings().terminalSize).toBe(11);
  });

  it("別窓の変更を残し、文字の指定はどちらの窓にも伝える", () => {
    const old = loadSettings();
    expect(updateSettings({ chatFont: "Arial", codeSize: 17, terminalSize: 24, wordWrap: false }).ok).toBe(true);
    const changes = { chatSize: 15, interfaceSize: 18, fontSmoothing: false, terminalFont: "Menlo" };
    expect(saveChanges(old, { ...old, ...changes }).ok).toBe(true);
    expect(syncLiveSettings(old, loadSettings())).toMatchObject({ ...changes, chatFont: "Arial", codeSize: 17, terminalSize: 24, wordWrap: false });
  });
});
