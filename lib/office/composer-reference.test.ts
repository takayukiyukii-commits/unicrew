// @vitest-environment node
import { expect, it } from "vitest";
import { insertReference, referenceAt, referenceChoices, type ReferenceEntry } from "./composer-reference";

const at = (value: string, provider = "claude") => referenceAt(value, value.length, provider);
const file = (name: string): ReferenceEntry => ({ kind: "file", name });
const folder = (name: string): ReferenceEntry => ({ kind: "directory", name });

it("メール、金額、単語の途中、別の AI のスキル、親や隠しフォルダは候補を出さない", () => {
  for (const input of ["me@here", "A$B", "$99", "$1.20", "（$３", "@../", "@src/../../",
    "@/root", "@.hidden", "@src\\name", "@C:/a", "@a//b", "@a/\u202eX", '@"閉じた"']) {
    expect(at(input), input).toBeUndefined();
  }
  expect(at("$task", "gemini")).toBeUndefined();
  expect(referenceAt("先に @test", 5, "claude")).toBeUndefined();
  expect(at("先に\n@src/文", "gemini")).toMatchObject({ kind: "file", directory: "src", query: "文" });
  expect(at("（$手順", "codex")).toMatchObject({ kind: "codex", query: "手順" });
});

it("一覧は名前だけを扱い、同じスキルならプロジェクトを優先。隠れた文字と別種の候補を省く", () => {
  const entries: ReferenceEntry[] = [
    { kind: "user", name: "report" }, { kind: "project", name: "report" }, { kind: "user", name: "re\u200bport" },
    file("report"), file("file-report"), file("report.md"), file("../report"), file("a\nreport"), file("re\u200bport"),
    file("添付:report"), file(".report"), folder("reports"),
  ];
  expect(referenceChoices({ entries, truncated: false }, at("$")!)).toEqual([{ kind: "project", name: "report" }]);
  expect(referenceChoices({ entries, truncated: false }, at("@RePoRt")!).map((row) => row.name))
    .toEqual(["report", "reports", "report.md", "file-report"]);
  expect(referenceChoices({ entries: Array.from({ length: 20 }, (_, i) => file(String(i))), truncated: false }, at("@")!)).toHaveLength(12);
});

it("空白を含むフォルダで続けて選べる。前後の文、改行、全角文字を保ってカーソルを置く", () => {
  const text = "調べて\n@資 を見て";
  const first = referenceAt(text, text.indexOf(" を"), "claude")!;
  const next = insertReference(text, first, folder("資料 一覧"))!;
  expect(next.value).toBe('調べて\n@"資料 一覧/ を見て');
  const item = referenceAt(next.value, next.caret, "claude")!;
  expect(item.directory).toBe("資料 一覧");
  const final = insertReference(next.value, item, file("題名.md"))!;
  expect(final.value).toBe('調べて\n@"資料 一覧/題名.md" を見て');
  expect(final.value.slice(final.caret)).toBe(" を見て");
  expect(at(final.value)).toBeUndefined();
});

it("選んだ名前以外を足さず、上限で切り捨てない。ファイルもスキルも送信しない", () => {
  expect(insertReference("確認 $wr", at("確認 $wr")!, { kind: "user", name: "write" })?.value).toBe("確認 $write ");
  const text = "字".repeat(3996) + " @";
  expect(insertReference(text, at(text)!, file("a"))?.value.length).toBe(4000);
  expect(insertReference(text, at(text)!, file("ab"))).toBeUndefined();
});
