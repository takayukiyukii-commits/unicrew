import { vi, beforeEach, describe, expect, it } from "vitest";
import { diffSettings, saveChanges, subscribeSettings, syncLiveSettings, updateAppearance, updateSettings } from "./settings-store";
import type { AppSettings } from "./types";

const KEY = "unicrew.settings.v2";

function ensureLocalStorage() {
  if (typeof globalThis.localStorage !== "undefined") return;
  const store = new Map<string, string>();
  (globalThis as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as Storage;
}

const saved = () => JSON.parse(localStorage.getItem(KEY) ?? "{}");

describe("設定の即時保存", () => {
  it("別窓の外観変更と初期化を適用し、確認中の接続方式を切り替えない", () => {
    const before: AppSettings = { authMode: "subscription", showActivity: false };
    const latest: AppSettings = { ...before, authMode: "apikey", appearance: { preset: "dark", contrast: "high" } };
    expect(syncLiveSettings(before, latest)).toEqual({ ...before, appearance: latest.appearance });
    expect(syncLiveSettings(latest, before)).toEqual({ ...before, authMode: "apikey" });
    expect(syncLiveSettings(latest, { ...latest, appearance: { ...latest.appearance! } })).toBe(latest);
  });

  it("別窓で変えた片付けの条件は保ち、全体を戻すときだけまとめて消す", () => {
    const base = {} as AppSettings;
    const a = saveChanges(base, { ...base, worktreeCleanup: { removed: true } }).settings;
    saveChanges(base, { ...base, worktreeCleanup: { merged: true, idleDays: 14 } });
    expect(saved().worktreeCleanup).toEqual({ removed: true, merged: true, idleDays: 14 });
    saveChanges(a, { ...a, worktreeCleanup: { removed: undefined } });
    expect(saved().worktreeCleanup).toEqual({ merged: true, idleDays: 14 });
    saveChanges(a, { ...a, worktreeCleanup: undefined });
    expect(saved().worktreeCleanup).toBeUndefined();
  });
  beforeEach(() => {
    ensureLocalStorage();
    localStorage.clear();
  });

  it("別の所で変えた値を、古い値に戻さない（R1）", () => {
    updateSettings({ notifyOnDone: true });
    // 別の窓が trayResident を変えた
    localStorage.setItem(KEY, JSON.stringify({ ...saved(), trayResident: true }));
    // この画面は autoPreview だけ変える
    updateSettings({ autoPreview: true });
    expect(saved()).toMatchObject({ notifyOnDone: true, trayResident: true, autoPreview: true });
  });

  it("外観は中の項目を重ねる（preset・bg を消さない）", () => {
    updateAppearance({ preset: "warm", bg: "#ffffff" });
    updateAppearance({ accent: "#ff0000" });
    expect(saved().appearance).toEqual({ preset: "warm", bg: "#ffffff", accent: "#ff0000" });
  });

  it("undefined の項目は保存から消える（既定に戻る）", () => {
    updateSettings({ userDisplayName: "ゆうき" });
    updateSettings({ userDisplayName: undefined });
    expect("userDisplayName" in saved()).toBe(false);
  });

  it("外観の全体を updateSettings で渡すと止まる（毒味）", () => {
    expect(() => updateSettings({ appearance: { preset: "x" } } as never)).toThrow();
  });

  it("書けなかったら ok:false で、保存は変わらない", () => {
    updateSettings({ notifyOnDone: true });
    // jsdom では localStorage.setItem への代入が効かないので、Storage の元を差し替える
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceeded");
    });
    try {
      const r = updateSettings({ autoPreview: true });
      expect(r.ok).toBe(false);
      expect(r.settings.autoPreview).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    expect(saved().autoPreview).toBeUndefined();
  });

  it("保存したら知らせが届き、止めたら届かない", () => {
    const seen: boolean[] = [];
    const stop = subscribeSettings((s) => seen.push(!!s.notifyOnDone));
    updateSettings({ notifyOnDone: true });
    stop();
    updateSettings({ notifyOnDone: false });
    expect(seen).toEqual([true]);
  });
});

describe("全体を返す古い画面の保存（diffSettings・saveChanges）", () => {
  beforeEach(() => {
    ensureLocalStorage();
    localStorage.clear();
  });
  const base: AppSettings = { authMode: "subscription", showActivity: false, appearance: { preset: "warm" } };

  it("変わった項目だけを取り出す", () => {
    const next: AppSettings = { ...base, authMode: "apikey" as AppSettings["authMode"], appearance: { preset: "warm", accent: "#f00" } };
    expect(diffSettings(base, next)).toEqual({ patch: { authMode: "apikey" }, appearance: { accent: "#f00" } });
    expect(diffSettings(base, base)).toEqual({ patch: {}, appearance: null });
  });

  it("画面を開いた後に別の所で変わった値を、古い画面の保存で戻さない", () => {
    localStorage.setItem(KEY, JSON.stringify({ ...base, trayResident: true, appearance: { preset: "warm", bg: "#111111" } }));
    // 画面は base（trayResident も bg も知らない）から、notifyOnDone だけ変えて全体を返す
    saveChanges(base, { ...base, notifyOnDone: true });
    expect(saved()).toMatchObject({ trayResident: true, notifyOnDone: true, appearance: { preset: "warm", bg: "#111111" } });
  });

  it("外観とそれ以外は1回で保存する：書けなければどちらも残らず、元に戻して保存し直しても前半が残らない", () => {
    localStorage.setItem(KEY, JSON.stringify(base));
    const changed: AppSettings = { ...base, authMode: "apikey" as AppSettings["authMode"], appearance: { preset: "warm", contrast: "high" } };
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceeded");
    });
    try {
      expect(saveChanges(base, changed).ok).toBe(false);
    } finally {
      spy.mockRestore();
    }
    expect(saved().authMode).toBe("subscription");
    expect(saved().appearance).toEqual({ preset: "warm" });
    // 方式だけ元に戻して保存し直す
    expect(saveChanges(base, { ...changed, authMode: "subscription" }).ok).toBe(true);
    expect(saved().authMode).toBe("subscription");
    expect(saved().appearance).toEqual({ preset: "warm", contrast: "high" });
  });
});
