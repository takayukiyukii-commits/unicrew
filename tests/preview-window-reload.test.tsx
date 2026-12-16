// プレビュー再クリック（同一URL/同一パス）で確実に再読込される修正の回帰テスト。
// バグ: navigate 受信時に reloadKey を進めず、iframe の src/srcDoc 同値で
//       React が要素を再利用 → 内容が更新されず「変わらない」。
// 修正: navigate 受信で reloadKey を bump → iframe の key が変わり強制リマウント。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

// ---- 依存をモック ----
let navigateCb: ((e: { payload: unknown }) => void) | null = null;

vi.mock("next/navigation", () => ({
  // url/file クエリ無しで初期表示（最初は「読み込み中…」）
  useSearchParams: () => ({ get: (_: string) => null }),
}));

vi.mock("@/lib/tauri", () => ({
  isTauri: () => true,
}));

vi.mock("@tauri-apps/api/event", () => ({
  // PreviewWindow が listen() で登録するコールバックを捕捉する
  listen: (_event: string, cb: (e: { payload: unknown }) => void) => {
    navigateCb = cb;
    return Promise.resolve(() => {});
  },
}));

import { PREVIEW_SESSION_KEY, type PreviewSession } from "@/lib/preview-window";
import { SETTINGS_KEY, loadSettings } from "@/lib/storage";
import { applyResets, plannedResets } from "@/lib/settings-registry";
import { PreviewWindow } from "@/components/PreviewWindow";
import { pageDisplay, zoomLabel, zoomLevels } from "@/lib/preview-display";
import { searchSettings } from "@/lib/settings-search";

// @ts-expect-error - React 19 act 環境フラグ
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function getIframeKeySrc(container: HTMLElement) {
  const iframe = container.querySelector("iframe");
  // React は key を DOM に出さないため、src と「要素の同一性」で再マウントを判定する
  return iframe;
}

describe("PreviewWindow 再navigateで強制リロード", () => {
  afterEach(() => {
    navigateCb = null;
    vi.clearAllMocks();
  });

  it("同一URLで2回navigateしても iframe 要素が作り直される（強制リマウント）", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(PreviewWindow));
    });
    // listen 登録（dynamic import）の解決を待つ
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(navigateCb).toBeTypeOf("function");

    const SAME = "http://localhost:3000/";

    // 1回目: 同一URLでnavigate
    await act(async () => {
      navigateCb!({ payload: { url: SAME } });
    });
    const first = getIframeKeySrc(container);
    expect(first).not.toBeNull();
    expect(first!.getAttribute("src")).toBe(SAME);

    // 2回目: まったく同じURLで再navigate（バグ時は同一要素が再利用され変化なし）
    await act(async () => {
      navigateCb!({ payload: { url: SAME } });
    });
    const second = getIframeKeySrc(container);
    expect(second).not.toBeNull();
    expect(second!.getAttribute("src")).toBe(SAME);

    // 修正の核心: key が変わるため iframe は別の DOM 要素に作り直される
    // （= ブラウザが src を読み直す）。バグ版だと first === second になる。
    expect(second).not.toBe(first);

    await act(async () => root.unmount());
    container.remove();
  });

  it("一覧で表示できないファイルから Web ページに切り替えると前の案内が消える", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const selected = "D:/work/sample.bin";
    const session: PreviewSession = {
      title: "テスト", workspace: "D:/work", selected, at: 1,
      items: [
        { target: selected, kind: "other", name: "sample.bin", dir: "D:/work" },
        { target: "about:blank", kind: "web", name: "ページ", dir: "" },
      ],
    };
    try {
      localStorage.setItem(PREVIEW_SESSION_KEY, JSON.stringify(session));
      await act(async () => root.render(<PreviewWindow />));
      await act(async () => navigateCb!({ payload: { session: true } }));
      expect(container.querySelector("iframe")).toBeNull();
      expect(container.textContent).toContain(selected);
      const web = container.querySelector<HTMLButtonElement>('button[title="about:blank"]');
      expect(web).not.toBeNull();
      await act(async () => web!.click());
      expect(container.querySelector("iframe")?.getAttribute("src")).toBe("about:blank");
      expect(container.textContent).not.toContain(selected);
    } finally {
      await act(async () => root.unmount());
      localStorage.removeItem(PREVIEW_SESSION_KEY);
      container.remove();
    }
  });

  it("拡大率と明暗は一覧にある値だけを使い、設定から探して戻せる", () => {
    expect(zoomLevels.map(zoomLabel)).toEqual([
      "25%", "33%", "50%", "67%", "75%", "80%", "90%", "100%", "110%",
      "125%", "150%", "175%", "200%", "250%", "300%", "400%", "500%",
    ]);
    for (const bad of [NaN, 0, 100, -1, "1.5", true, "toString", {}]) {
      expect(pageDisplay({ previewZoom: bad, previewTheme: bad } as never))
        .toEqual({ size: "fit", zoom: 1, theme: "system" });
    }
    const settings = { ...loadSettings(), reviewAuto: true, previewZoom: 1.5 as const, previewTheme: "dark" as const };
    const reset = plannedResets(settings, "preview");
    expect(reset.map((d) => d.id).sort()).toEqual(["previewTheme", "previewZoom"]);
    expect(applyResets(settings, reset)).toEqual({ ...settings, previewZoom: undefined, previewTheme: undefined });
    for (const [q, id] of [["zoom", "previewZoom"], ["ブラウザー 拡大", "previewZoom"],
      ["dark", "previewTheme"], ["ブラウザー 明暗", "previewTheme"]]) {
      expect(searchSettings(q, (d) => [d.id]).some((h) => h.def.id === id)).toBe(true);
    }
  });

  it("別窓から変えたときも一時的な変更は項目ごとに残り、表示中のページを再読込しない", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const change = async (zoom: number, theme: string) => act(async () => {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ previewZoom: zoom, previewTheme: theme }));
      window.dispatchEvent(new StorageEvent("storage", { key: SETTINGS_KEY }));
    });
    const choose = async (property: string, value: string) => act(async () => {
      const el = container.querySelector<HTMLSelectElement>("select[data-preview-" + property + "]")!;
      el.value = value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const frame = () => container.querySelector<HTMLElement>("[data-preview-size]")!;
    try {
      await change(1.25, "dark");
      await act(async () => root.render(<PreviewWindow />));
      await act(async () => navigateCb!({ payload: { url: "about:blank" } }));
      const initial = getIframeKeySrc(container);
      expect(initial).not.toBeNull();
      expect(frame().style.colorScheme).toBe("dark");
      expect(frame().style.transform).toBe("scale(1.25)");
      await choose("zoom", "2");
      await change(1.5, "light");
      expect(frame().style.transform).toBe("scale(2)");
      expect(frame().style.colorScheme).toBe("light");
      await choose("theme", "dark");
      await choose("zoom", "default");
      expect(frame().style.transform).toBe("scale(1.5)");
      expect(frame().style.colorScheme).toBe("dark");
      expect(loadSettings().previewTheme).toBe("light");
      await choose("theme", "default");
      expect(frame().style.colorScheme).toBe("light");
      expect(getIframeKeySrc(container)).toBe(initial);
    } finally {
      await act(async () => root.unmount());
      localStorage.removeItem(SETTINGS_KEY);
      container.remove();
    }
  });

  it("幅を切り替えてもページを読み直さず、窓の指定と保存済みの指定を分ける", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const changeSetting = async (width: unknown) => act(async () => {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ previewWidth: width }));
      window.dispatchEvent(new StorageEvent("storage", { key: SETTINGS_KEY }));
    });
    const size = () => container.querySelector<HTMLElement>("[data-preview-size]")!.style.width;
    const choose = (value: string) => act(async () => {
      const select = container.querySelector("select")!;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    try {
      await changeSetting("phone");
      await act(async () => root.render(<PreviewWindow />));
      await act(async () => navigateCb!({ payload: { url: "about:blank" } }));
      const frame = getIframeKeySrc(container);
      expect(frame).not.toBeNull();
      expect(size()).toBe("390px");
      await choose("desktop");
      expect(size()).toBe("1280px");
      expect(loadSettings().previewWidth).toBe("phone");
      await changeSetting("tablet");
      expect(size()).toBe("1280px");
      await choose("default");
      expect(size()).toBe("768px");
      const settings = { ...loadSettings(), reviewAuto: true };
      const reset = plannedResets(settings, "preview");
      expect(reset.map((item) => item.id)).toEqual(["previewWidth"]);
      expect(applyResets(settings, reset)).toEqual({ ...settings, previewWidth: undefined });
      await changeSetting("0px");
      expect(size()).toBe("100%");
      expect(getIframeKeySrc(container)).toBe(frame);
    } finally {
      await act(async () => root.unmount());
      localStorage.removeItem(SETTINGS_KEY);
      container.remove();
    }
  });
});
