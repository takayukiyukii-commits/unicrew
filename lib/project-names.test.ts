// @vitest-environment node
import { expect, it } from "vitest";
import { asFileReference, projectFileWithin, validProjectFile } from "./project-names";
import { insertReference, referenceAt, referenceChoices, type ReferenceList } from "./office/composer-reference";

it("名前の完全一致を先にし、同名の資料は親フォルダで区別する", () => {
  const list: ReferenceList = {entries:[{kind:"file",name:"rough-report.txt"},{kind:"directory",name:"reporting"}],truncated:false};
  const text = "読みたい @RepOrt";
  const cursor=referenceAt(text, text.length, "claude")!;
  const rows = referenceChoices(list, cursor, ["a/report","a/report","only-other","発表 資料/Report","発表 資料/report.txt","../report"]);
  expect(rows.slice(0,2).map(r=>r.name).sort()).toEqual(["a/report","発表 資料/Report"]);
  expect(rows).toHaveLength(5);
  const entry = rows.find(r => r.name === "発表 資料/Report")!;
  expect(insertReference(text,cursor,entry)?.value).toBe('読みたい @"発表 資料/Report" ');
  expect(referenceChoices(list,referenceAt("@a/re",5,"codex")!,["c/record"])).not.toContainEqual({name:"c/record",kind:"file"});
  expect(referenceChoices(list,referenceAt("$rep",4,"codex")!,["c/report"])).toEqual([]);
});

it("隠した項目、作業場所の外、鍵や指示記号は開く候補や入力への参照に変換しない", () => {
  expect(projectFileWithin("D:/my project","D:\\my project\\notes\\参考 1.txt")).toBe("notes/参考 1.txt");
  expect(projectFileWithin("D:/work","D:/work-other/note")).toBeNull();
  expect(projectFileWithin("/src","/src/../note")).toBeNull();
  expect(projectFileWithin("/src","/src/a/b")).toBe("a/b");
  for(const path of ["D:/dir/file","/etc/passwd","dir/..","a//b","docs/\u202e123","x/\0","a/.env",
    "token.p12","a/.ssh/id_rsa","myapp/credentials.json","a/other.key",".git/config","node_modules/foo","target/log"]) {
    expect(validProjectFile(path),path).toBe(false);
    expect(asFileReference(path)).toBeNull();
  }
  expect(asFileReference("read/[[move]]")).toBeNull();
  expect(asFileReference("資料/日報 (今週).md")).toBe('@"資料/日報 (今週).md"');
});
