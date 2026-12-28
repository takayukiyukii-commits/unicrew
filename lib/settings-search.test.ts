// @vitest-environment node
import { describe, expect, it } from "vitest";
import { searchSettings } from "./settings-search";
import type { SettingDef } from "./settings-registry";

function setting(id: string, ...keywords: string[]): SettingDef {
  return {
    id, icon: "Search", tone: "blue", keywords, labelKey: id, section: "general", scope: "device",
    store: { kind: "none" }, bulkResettable: false,
  };
}

const items = [
  setting("providers", "Claude", "update", "更新"),
  setting("app", "version", "更新", "アップデートを確認"),
  setting("names", "rename", "用語"),
  setting("fallback", "Claude", "切り替え", "fallback"),
  setting("automation", "確認", "自動化"),
];
const titles: Record<string, string[]> = {
  providers: ["使える AI", "Available AI"],
  app: ["アプリの更新", "App updates"],
  names: ["画面の名称", "Display names", "表示の呼び方"],
  fallback: ["Claude の上限時に使うモデル", "Model to use when Claude reaches a limit"],
};
const labels = (d: SettingDef) => titles[d.id] ?? [d.id];
const find = (query: string) => searchSettings(query, labels, items).map((hit) => hit.def.id);

describe("設定の複数語検索", () => {
  it("表示名の語順を問わず、全角空白、半角カナ、大文字小文字もそろえる", () => {
    expect(find("  名称　 画面 ")).toEqual(["names"]);
    expect(find("更新 ｱﾌﾟﾘ")).toEqual(["app"]);
    expect(find("UPDATES\tＡｐｐ")).toEqual(["app"]);
    expect(find("呼び方 表示")).toEqual(["names"]);
  });

  it("日英の名前とキーワードをまたいで、全ての語が一つの設定にあるときだけ返す", () => {
    expect(find("名称 rename")).toEqual(["names"]);
    expect(find("Claude 切り替え")).toEqual(["fallback"]);
    expect(find("モデル LIMIT")).toEqual(["fallback"]);
    expect(find("更新 名称")).toEqual([]);
    expect(find("Claude 存在しない語")).toEqual([]);
  });

  it("従来の名前、改名前の表記、文の中のキーワードを残す", () => {
    expect(find("display names")).toEqual(["names"]);
    expect(find("Claude を切り替えたい")).toEqual(["fallback"]);
    expect(find("アプリの更新")).toContain("app");
    expect(find(" \t　")).toEqual([]);
  });

  it("操作名で見つかったら、その一部だけを含む別の操作を混ぜない", () => {
    expect(find("アップデートを確認")).toEqual(["app"]);
    expect(find("自動化の方法を知りたい")).toEqual(["automation"]);
    expect(find("確認")).toContain("automation");
  });

  it("完全一致、前方一致、見出しの全語一致、欄をまたぐ一致の順で、同点は定義順", () => {
    const defs = [
      setting("更新", "アプリ"), setting("アプリの更新"), setting("アプリ更新設定"),
      setting("アプリ更新"), setting("端末", "アプリ", "更新"),
      { ...setting("無効", "アプリ", "更新"), retiring: true },
      { ...setting("非表示", "アプリ", "更新"), notInSettingsScreen: true },
    ];
    expect(searchSettings("アプリ 更新", labels, defs).map((h) => h.def.id)).toEqual([
      "アプリ更新", "アプリ更新設定", "アプリの更新", "更新", "端末",
    ]);
  });
});
