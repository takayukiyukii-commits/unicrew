import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PaletteSettings } from "@/components/PaletteSettings";
import { applyAppearance, isStandardChat, presetVars, resolveVars, type AppearanceSettings } from "@/lib/appearance";
import { setLocale } from "@/lib/i18n";
import { saveChanges } from "@/lib/settings-store";
import { loadSettings } from "@/lib/storage";
import type { AppSettings } from "@/lib/types";

let host: HTMLDivElement;
let root: Root;
const key = "unicrew.settings.v2";
const saved = () => (JSON.parse(localStorage.getItem(key)!) as AppSettings).appearance;
const input = (name: string) => host.querySelector<HTMLInputElement>(`[data-swatch="${name}"]`)!;
const pressed = () => host.querySelector('[data-color-preset][aria-pressed="true"]')?.getAttribute("data-color-preset");
const restore = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}を元の色に戻す"]`);
const click = (button: HTMLButtonElement) => act(async () => button.click());
const choose = (name: string, value: string) => act(async () => {
  const field = input(name);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});

function render(settings: AppSettings) {
  applyAppearance(settings.appearance, settings.colorThemes);
  root.render(<PaletteSettings settings={settings} onSave={(next) => {
    const result = saveChanges(settings, next);
    if (result.ok) render(result.settings);
    return result.ok;
  }} />);
}

const open = async (appearance?: AppearanceSettings, colorThemes?: AppSettings["colorThemes"]) => {
  localStorage.setItem(key, JSON.stringify({ appearance, colorThemes }));
  await act(async () => render(loadSettings()));
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
  applyAppearance(undefined);
});

it.each(["背景色", "アクセント色"])("%sから1回ずつ戻すと、押した色だけが保存から消える", async (first) => {
  const initial = { preset: "default", textScale: 1.1, motion: "reduce" } as const;
  await open(initial);
  const original = resolveVars(saved(), false);
  expect(pressed()).toBe("default");
  expect(host.textContent).not.toContain("元の色に戻す");
  expect(input("canvas").value).toBe("#f3f7f4");
  expect(input("accent").value).toBe("#256147");
  const sample = host.querySelector<HTMLElement>('[data-color-preset="default"] span')!.style.background;
  expect(sample).toContain(input("canvas").value);
  expect(sample).toContain(input("accent").value);

  const accent = "#901343";
  const bg = "#1e3a8a";
  await choose("accent", accent);
  expect(pressed()).toBeUndefined();
  expect(restore("背景色")).toBeNull();
  expect(restore("アクセント色")?.textContent).toBe("元の色に戻す");
  expect(isStandardChat(saved())).toBe(true);
  await choose("canvas", bg);
  expect(pressed()).toBeUndefined();
  expect(saved()).toEqual({ ...initial, bg, accent });
  expect(restore("背景色")?.textContent).toBe("元の色に戻す");

  await click(restore(first)!);
  const backgroundFirst = first === "背景色";
  expect(saved()).toEqual(backgroundFirst ? { ...initial, accent } : { ...initial, bg });
  expect(restore(first)).toBeNull();
  expect(pressed()).toBeUndefined();
  expect(input("canvas").value).toBe(backgroundFirst ? "#f3f7f4" : bg);
  expect(input("accent").value).toBe(backgroundFirst ? accent : "#256147");
  await click(restore(backgroundFirst ? "アクセント色" : "背景色")!);
  expect(saved()).toEqual(initial);
  expect(resolveVars(saved(), false)).toEqual(original);
  expect(isStandardChat(saved())).toBe(isStandardChat(initial));
  expect(pressed()).toBe("default");
  expect(host.textContent).not.toContain("元の色に戻す");
});

it("初期状態から1色だけ変えた場合も、英語のボタン1回で外観の上書きが消える", async () => {
  setLocale("en");
  await open();
  await choose("canvas", "#808080");
  const button = host.querySelector<HTMLButtonElement>('[aria-label="Restore original background color"]')!;
  expect(button.textContent).toBe("Restore original color");
  await click(button);
  expect(saved()).toBeUndefined();
  expect(pressed()).toBe("default");
  expect(isStandardChat(saved())).toBe(true);
});

it("プリセットを選ぶと両方の色が戻り、保存した配色には色の欄を出さない", async () => {
  const colors = { canvas: "#123456", accent: "#f0ebde" };
  const theme = { id: "one", name: "海", variants: { light: colors, dark: colors } };
  await open({ themeId: theme.id, bg: "#555555", accent: "#222222" }, [theme]);
  expect(input("canvas")).toBeNull();
  expect(input("accent")).toBeNull();
  expect(host.textContent).not.toContain("元の色に戻す");
  expect(pressed()).toBeUndefined();
  await click(host.querySelector<HTMLButtonElement>('[data-color-preset="mint"]')!);
  expect(saved()).toEqual({ preset: "mint" });
  expect(pressed()).toBe("mint");
  expect(input("canvas").value).toBe(presetVars("mint").bg);
  expect(input("accent").value).toBe(presetVars("mint").accent);
});

it("端末の明暗が変わると、開いている設定の見本も切り替わる", async () => {
  const media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal("matchMedia", () => media);
  await open({ mode: "system", preset: "warm" });
  expect(pressed()).toBeUndefined();
  expect(input("canvas").value).toBe(presetVars("dark").bg);
  await act(async () => {
    media.matches = false;
    media.dispatchEvent(new Event("change"));
  });
  expect(input("canvas").value).toBe(presetVars("default").bg);
  expect(input("accent").value).toBe(presetVars("default").accent);
});

it("文字をくっきり見せるときの配色の見本と保存後の色が一致する", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const colors = { canvas: "#808080", accent: "#ffffff", accentSoft: "#000000" };
  const theme = { id: "sample", name: "見本", variants: { light: colors, dark: colors } };
  await open({ themeId: theme.id, contrast: "high" }, [theme]);
  const value = (key: string) => document.documentElement.style.getPropertyValue("--color-" + key);
  const sample = host.querySelector<HTMLElement>('[data-use-side="light"] span')!.style.background;
  expect(sample).toContain(value("panel"));
  expect(sample).toContain(value("accent"));
  await click([...host.querySelectorAll("button")].find((b) => b.textContent === "配色を編集")!);
  const preview = host.querySelector<HTMLElement>('[data-variant="light"] > div')!;
  const check = (node: HTMLElement, key: string) => {
    const target = document.createElement("div");
    target.style.backgroundColor = value(key);
    expect(node.style.backgroundColor).toBe(target.style.backgroundColor);
  };
  check(preview, "panel");
  check(preview.querySelector("span")!, "accent");
  check(preview.querySelector("span:nth-child(2)")!, "picked");
});
