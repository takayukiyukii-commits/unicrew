import { describe, expect, it } from "vitest";
import { addRunnerItem, loadRunnerItems, type RunnerItem } from "@/components/RunnerView";

describe("RUNner の画面の一覧", () => {
  it("新しく始まった仕事を上に足し、同じゴールは1行にまとめる", () => {
    let list: RunnerItem[] = [];
    list = addRunnerItem(list, { key: "aaaaaaaa", folder: "D:/w/a", title: "LP を作る" }, 1);
    list = addRunnerItem(list, { key: "bbbbbbbb", folder: "D:/w/b", title: "記事" }, 2);
    list = addRunnerItem(list, { key: "aaaaaaaa", folder: "D:/w/a2", title: "" }, 3);
    expect(list.map((r) => r.key)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
    expect(list[0]).toEqual({ key: "aaaaaaaa", folder: "D:/w/a2", title: "LP を作る", at: 3 });
  });

  it("残すのは30件まで", () => {
    let list: RunnerItem[] = [];
    for (let i = 0; i < 40; i++) list = addRunnerItem(list, { key: String(i).padStart(8, "0"), folder: "D:/w", title: `${i}` }, i);
    expect(list).toHaveLength(30);
    expect(list[0].title).toBe("39");
  });

  it("保存した一覧が壊れていても落ちない（形の合わない行は捨てる）", () => {
    expect(loadRunnerItems(null)).toEqual([]);
    expect(loadRunnerItems("{")).toEqual([]);
    expect(loadRunnerItems('{"a":1}')).toEqual([]);
    expect(loadRunnerItems('[{"key":"aaaaaaaa","folder":"D:/w","title":"x","at":1},{"key":5},null]')).toEqual([
      { key: "aaaaaaaa", folder: "D:/w", title: "x", at: 1 },
    ]);
  });
});
