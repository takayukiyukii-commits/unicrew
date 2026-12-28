// @vitest-environment node
import { expect, it } from "vitest";
import { pageExcerpt } from "./browser-quote";

const selection = {status:"picked", selector:"body > h1:nth-of-type(1)",text:"見出し"};

it("位置と確認用の文章だけを取り出し、ページのアドレスや属性を引用しない",()=>{
  expect(pageExcerpt({...selection,url:"https://example.test",class:"hidden"}))
    .toBe("body > h1:nth-of-type(1)\n見出し");
  expect(pageExcerpt({...selection,text:""})).toBe(selection.selector);
});
it("秘密・隠し文字・選択が済んでいないもの・不正な位置を断る",()=>{
  for (const item of [{text:"a\u202eb"},{text:"token=test"},{text:"x".repeat(1201)},{status:"waiting"},
    {selector:"body > input[name=test]"},{selector:"body > p:nth-of-type(0)"},{selector:"body > p:nth-of-type(1)\n/clear"}]) {
    expect(pageExcerpt({...selection,...item})).toBeUndefined();
  }
});
