// @vitest-environment node
import { describe, expect, it } from "vitest";
import { applyResets, plannedResets } from "./settings-registry";
import { searchSettings } from "./settings-search";
import { syncLiveSettings } from "./settings-store";
import type { AppSettings } from "./types";
import { engineKey, linkTarget, profileKey, resolveAddress, searchEngines, validTemplate, webUrl } from "./web-address";

const link = new URL("https://example.org/abc");
const pull = new URL("https://github.com/test/repo/pull/88/files#L3");

describe("人が開くウェブページ", () => {
  it("会話とGitHubのPRを個別に選べる。修飾キーと中央ボタンは常に外へ", () => {
    const settings = { browserLinkTarget: "app", browserPulls: true } as const;
    for (const url of [link, pull]) {
      expect(linkTarget(url, {}, {}, true)).toBe("system");
      expect(linkTarget(url, {}, settings, false)).toBe("system");
      expect(linkTarget(url, {}, settings, true)).toBe("app");
      for (const e of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
        expect(linkTarget(url, e, settings, true)).toBe("system");
      }
    }
    expect(linkTarget(link, {}, { browserPulls: true }, true)).toBe("system");
    expect(linkTarget(pull, {}, { browserLinkTarget: "app" }, true)).toBe("system");
    expect(linkTarget(pull, {}, { browserPulls: true }, true)).toBe("app");
    expect(linkTarget(new URL("https://github.com/test/repo/issues/42"), {}, { browserLinkTarget: "app" }, true)).toBe("app");
  });

  it.each([
    [" https://example.org/a b ", "https://example.org/a%20b"],
    ["example.org", "https://example.org/"],
    ["example.org/a b", "https://example.org/a%20b"],
    ["//example.org/docs", "https://example.org/docs"],
    ["localhost:1420", "http://localhost:1420/"],
    ["localhost:1420/a b", "http://localhost:1420/a%20b"],
    ["a.localhost:42", "http://a.localhost:42/"],
    ["[::1]:3012", "http://[::1]:3012/"],
    ["127.0.0.1:80/日本語", "http://127.0.0.1/%E6%97%A5%E6%9C%AC%E8%AA%9E"],
    ["例え.テスト", "https://xn--r8jz45g.xn--zckzah/"],
  ])("アドレス %s をそのまま開く", (text, url) => {
    expect(resolveAddress(text, {})).toEqual({ kind: "url", url });
  });

  it("ページ内のリンクを検索にせず、端末内のパスやアプリの宛先も送らない", () => {
    for (const text of ["", "file:///x.txt", "javascript:void(0)", "javascript:123", "http://user@localhost",
      "http://a:b@example.org", "https:///host", "chrome://settings", "https:\\example.org", "https://a.org/a\nb",
      "/folder/name", "D:/work/test", "D:\\notes", "../notes", "~/.config", "a@example.org", "mailto:a@example.org",
      "tauri://localhost", "https://tauri.localhost.", "ipc.localhost", "http://asset.localhost", "https://@example.org",
      "ftp://example.org/", "https://example.org/a\u202eb", "https://example.org/" + "あ".repeat(4000)]) {
      expect(webUrl(text), text).toBeUndefined();
      expect(resolveAddress(text, {}), text).toEqual({ kind: "invalid" });
    }
    expect(webUrl("example.org")).toBeUndefined();
    expect(profileKey("other")).toBe("default");
    expect(profileKey("private")).toBe("private");
  });

  it("本人が選んだ検索先に限る。指定ミスで他のサービスに切り替えない", () => {
    expect(resolveAddress("日本語", {})).toEqual({ kind: "search", url: "https://duckduckgo.com/?q=%E6%97%A5%E6%9C%AC%E8%AA%9E" });
    for (const [key, [, template]] of Object.entries(searchEngines)) {
      expect(resolveAddress("C++ & TS", { browserSearchEngine: engineKey(key) })).toEqual({
        kind: "search", url: template.replace("%s", "C%2B%2B%20%26%20TS"),
      });
    }
    const custom = { browserSearchEngine: "custom" } as const;
    for (const value of [undefined, "https://search.example", "https://%s.org/", "https://user@site.org/a/%s",
      "https://a.org/#%s", "https://a.org/%s/../drop", "file:///%s", "https://site.org:123%s/"]) {
      expect(validTemplate(value), String(value)).toBe(false);
      expect(resolveAddress("search me", { ...custom, browserCustomSearchUrl: value })).toEqual({ kind: "template" });
    }
    expect(resolveAddress("hello", { browserSearchEngine: "__proto__" as never })).toEqual({ kind: "template" });
    expect(resolveAddress("a & b", { ...custom, browserCustomSearchUrl: "https://search.example/p/%s?alt=%s" }))
      .toEqual({ kind: "search", url: "https://search.example/p/a%20%26%20b?alt=a%20%26%20b" });
    expect(resolveAddress(link.href, custom)).toEqual({ kind: "url", url: link.href });
  });

  it("別窓にも設定を伝え、初期化する。承認や接続の設定を変えない", () => {
    const base: AppSettings = { authMode: "subscription", showActivity: false };
    const saved: AppSettings = { ...base, browserLinkTarget: "app", browserPulls: true, browserFloating: true,
      browserProfile: "private", browserShowClicks: true, browserShowKeys: true, browserSearchEngine: "custom", browserCustomSearchUrl: "https://example.org/?q=%s" };
    expect(syncLiveSettings(base, { ...saved, authMode: "apikey" })).toEqual(saved);
    expect(syncLiveSettings(saved, base)).toEqual(base);
    const changes = plannedResets(saved, "preview");
    expect(changes).toHaveLength(8);
    expect(applyResets(saved, changes)).toEqual(base);
    for (const [word, id] of [["ブラウザー 別窓", "browserFloating"], ["browser PR", "browserPulls"],
      ["検索先 %s", "browserCustomSearchUrl"], ["browser temporary", "browserProfile"],
      ["録画 操作キー", "browserShowKeys"], ["browser video clicks", "browserShowClicks"]]) {
      expect(searchSettings(word, () => [""]).map(({ def }) => def.id)).toContain(id);
    }
  });
});
