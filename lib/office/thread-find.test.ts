import { expect, it } from "vitest";
import { collectThreadFindRanges, FIND_LIMIT, findThreadSearchOccurrences, keepMatch, nextMatch } from "./thread-find";

function target(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

it("太字とリンクをまたぐ元の範囲を返し、カード・段落・操作・非表示の境界は越えない", () => {
  const root = target(`<div data-timeline-row="1"><div data-user-card>駅まで</div></div>
    <section data-timeline-row="2"><article data-agent-body data-quote-text>
      <p>駅まで<strong>歩いて</strong><a href="#">5分</a>、駅まで歩いて5分</p><p>駅まで</p><p>歩いて5分</p>
      <p>駅まで<button>押す</button>歩いて5分</p><span hidden>駅まで歩いて5分</span>
      <span aria-hidden="true">駅まで歩いて5分</span><textarea>駅まで歩いて5分</textarea></article></section>`);
  const original = root.innerHTML;
  const result = collectThreadFindRanges(root, "駅まで歩いて5分");
  expect(result.map((m) => [m.rowId, m.occurrence, String(m.range)])).toEqual([
    ["2", 0, "駅まで歩いて5分"], ["2", 1, "駅まで歩いて5分"],
  ]);
  expect(root.innerHTML).toBe(original);
  expect(collectThreadFindRanges(root, "押す")).toHaveLength(0);
  expect(collectThreadFindRanges(root, "駅まで")).toHaveLength(5);
});

it("半角・全角空白や引用符、展開される英字を元の位置で照合する", () => {
  const original = "İ Ö 🎨 We’re　  on   IT.";
  const root = target('<div data-timeline-row="m"><div data-agent-body>' + original + "</div></div>");
  const result = collectThreadFindRanges(root, "we're on it.");
  expect(String(result[0].range)).toBe("We’re　  on   IT.");
  expect(findThreadSearchOccurrences("İ.[abc]*.[abc]*", ".[abc]*")).toEqual([1, 8]);
  expect(findThreadSearchOccurrences("一二", "")).toEqual([]);
  expect(findThreadSearchOccurrences("abcd", "a.*d")).toEqual([]);
  expect(findThreadSearchOccurrences("abababa", "aba")).toEqual([0, 4]);
  // 空白で始まる言葉は、続けて並んでいても全部、空白の並びの先頭から見つける。
  const lengths: number[] = [];
  expect(findThreadSearchOccurrences("\na a　 a", " \na", lengths)).toEqual([0, 2, 4]);
  expect(lengths).toEqual([2, 2, 3]);
});

it("コード・作業の折り畳み・返答途中も対象とし、件数の上限で切る", () => {
  const root = target(`<details data-timeline-row="tools"><ul data-chat-searchable><li>Test Job</li></ul></details>
    <div data-agent-body data-live-answer><pre>Test \n  Job</pre></div>`);
  expect(collectThreadFindRanges(root, "test job").map((r) => [r.rowId, String(r.range)]))
    .toEqual([["tools", "Test Job"], ["live", "Test \n  Job"]]);
  expect(collectThreadFindRanges(target('<p data-user-card>' + "ab".repeat(2000) + "</p>"), "ab")).toHaveLength(FIND_LIMIT + 1);
});

it("直前の発言が消えても選択中の発言内の位置を追い、先頭と末尾で折り返す", () => {
  const marks = ["1", "2", "2", "3"].map((rowId, i) => ({ rowId, occurrence: i === 2 ? 1 : 0 }));
  expect(keepMatch(marks.slice(1), marks[2], 2)).toBe(1);
  expect(keepMatch(marks.slice(0, 2), marks[3], 3)).toBe(1);
  expect(keepMatch([], marks[0], 0)).toBe(-1);
  expect(nextMatch(0, 4, -1)).toBe(3);
  expect(nextMatch(3, 4, 1)).toBe(0);
  expect(nextMatch(2, 0, 1)).toBe(-1);
});
