import { expect, it } from "vitest";
import { htmlSample, isHtmlDocument } from "./html-sample";

it("対象は HTML の拡張子だけで、空欄や大きすぎる見本は作らない", () => {
  expect(["x.htm", "x.HTML", "x.xhtml"].every(isHtmlDocument)).toBe(true);
  expect(["x.html.txt", "x.xml", "x.xht", "x"].some(isHtmlDocument)).toBe(false);
  expect(htmlSample("   \n")).toBeNull();
  expect(htmlSample("x".repeat(524289))).toBeNull();
  expect(htmlSample("<br>".repeat(9997))).toBeTruthy();
  expect(htmlSample("<br>".repeat(9998))).toBeNull();
});

it("ページのテーマ、文章、内側で指定した色と画像だけを見本に使う", () => {
  const html = htmlSample(
    '<!doctype html><html lang="ja" dir="rtl" class="dark"><head><style>.dark p{color:red}</style>' +
    '<link rel="stylesheet" href="other.css"></head><body class="page"><p>原稿</p>' +
    '<img alt="図" src="data:image/png;base64,AAAA"><img src="other.png">' +
    '<a href="other.html">次へ</a><script>1</script><iframe></iframe><button onclick="go()">確認</button></body></html>',
  );
  const doc = new DOMParser().parseFromString(html!, "text/html");
  expect(doc.documentElement.lang).toBe("ja");
  expect(doc.documentElement.dir).toBe("rtl");
  expect(doc.documentElement.className).toBe("dark");
  expect(doc.body.className).toBe("page");
  expect(doc.body.hasAttribute("inert")).toBe(true);
  expect(doc.querySelector("p")!.textContent).toBe("原稿");
  expect(doc.querySelector("style")!.textContent).toContain(".dark p");
  expect(doc.querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  expect(doc.querySelectorAll("[src]")).toHaveLength(1);
  expect(doc.querySelectorAll("link,script,iframe,[href],[onclick]")).toHaveLength(0);
  expect(doc.head.firstElementChild?.getAttribute("content")).toContain("default-src 'none'");
});
