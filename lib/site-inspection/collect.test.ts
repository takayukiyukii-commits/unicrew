// @vitest-environment-options {"url":"https://example.org/"}
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inspectionUrl, invalidPage, makeInspectionResult, planInspection } from "./boundary";
import type { InspectionScope } from "./types";

const source = readFileSync("lib/site-inspection/collect.js", "utf8");
const scope: InspectionScope = { jobId: "job-a", site: "https://example.org", profileId: "work", expiresAt: Date.now() + 3600000 };
const [request] = planInspection(scope, [scope.site]);
const marker = "synthetic-must-stay-local";
let capture: (args: [string]) => Record<string, unknown>;
beforeEach(() => {
  document.documentElement.innerHTML =
    '<head><title>' + marker + '</title><meta name="viewport" content="width=device-width"></head><body>' +
    '<h1>新しい使い方</h1><p>月額料金と無料体験、よくある質問と導入事例</p>' +
    '<a href="#missing">確認</a><a href="/signup">無料で始める</a><form><input value="' + marker + '"></form>' +
    '<button>申し込む</button><a href="/privacy">プライバシー</a><img src="http://example.org/image">' +
    '<div hidden>ダミーテキスト</div></body>';
  vi.spyOn(document, "readyState", "get").mockReturnValue("complete");
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
  for (const node of document.querySelectorAll("a,button")) Object.defineProperty(node, "innerText", { value: node.textContent });
  capture = window.eval("(" + source + ")");
});
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); document.head.replaceChildren(); });

it("検出器は意図的な漏れを検出し、点検結果には本文・秘密欄・元の通信内容がない", () => {
  const leaked = (value: unknown) => JSON.stringify(value).includes(marker);
  expect(leaked({ title: marker })).toBe(true);
  const click = vi.spyOn(HTMLElement.prototype, "click");
  const submit = vi.spyOn(HTMLFormElement.prototype, "submit");
  const raw = capture([request.url]);
  expect(leaked(raw)).toBe(false);
  expect(raw).toMatchObject({ ok: true, facts: {
    headings: 1, viewport: true, price: true, proof: true, trial: true, faq: true, mixedContent: true,
    brokenLinks: 1, callsToAction: 2, form: true, privacy: true, placeholder: false, missingAlt: 1,
  } });
  const result = makeInspectionResult(request, { ...raw, title: marker,
    console: { errors: 2, warnings: 1, message: marker },
    network: { requests: 3, failed: 1, clientErrors: 1, serverErrors: 1, headers: marker } });
  expect(result).toMatchObject({ ok: true, console: { errors: 2 }, network: { failed: 1 } });
  expect(leaked(result)).toBe(false);
  expect(click).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it("認証中・秘密欄・遷移で対象が変わったページは読まない", () => {
  expect(capture([scope.site + "/elsewhere"])).toEqual({ ok: false, reason: "scope" });
  document.body.innerHTML = '<input type="password" value="' + marker + '">';
  expect(capture([request.url])).toEqual({ ok: false, reason: "auth" });
  document.body.innerHTML = '<input autocomplete="one-time-code">';
  expect(capture([request.url])).toEqual({ ok: false, reason: "auth" });
  expect(makeInspectionResult(request, { ok: false, reason: marker })).toEqual({ ok: false, reason: "unavailable" });
});

it("先頭・日本語の見出し・画面内ボタンの仮アンカーは参照切れ扱いしない", () => {
  document.body.innerHTML = '<h1 id="先">見出し</h1><a href="#TOP">上</a><a href="#%E5%85%88">先</a><a href="#">登録</a>';
  for (const node of document.querySelectorAll("a")) Object.defineProperty(node, "innerText", { value: node.textContent });
  expect(capture([request.url])).toMatchObject({ facts: { brokenLinks: 0, callsToAction: 1 } });
});

it("不正・欠落した計測値はゼロや成功に置き換えない", () => {
  const raw = capture([request.url]);
  expect(makeInspectionResult(request, { ...raw, status: 403 })).toEqual({ ok: false, reason: "auth" });
  expect(makeInspectionResult(request, { ...raw, profileId: "other" })).toEqual({ ok: false, reason: "scope" });
  expect(makeInspectionResult(request, { ...raw, facts: { titleLength: -1 } }).ok).toBe(false);
  const result = makeInspectionResult(request, { ...raw, console: { errors: -1, warnings: 0 },
    network: { requests: 1, failed: 1, clientErrors: 1, serverErrors: 1 } });
  expect(result.ok).toBe(true);
  expect(result).not.toHaveProperty("console");
  expect(result).not.toHaveProperty("network");
});

it("URL は許可済みの公開範囲に限り、全件検証後に重複を除く", () => {
  for (const url of ["http://example.org", "https://user@example.org", "https://example.org:9000",
    "https://127.0.0.1", "https://localhost", "https://ipc.localhost", "https://[::1]", "https://foo.internal",
    scope.site + "/sign-in", scope.site + "/redirect?code=local", scope.site + "/#fragment",
    scope.site + "/%6cogin", scope.site + "/%252fsecret", scope.site + "/auth/../products",
    scope.site + "/session/private", scope.site + "/logout", scope.site + "/purchase?pay=1"]) {
    expect(inspectionUrl(url), url).toBeUndefined();
  }
  expect(planInspection(scope, [scope.site, "https://different.example"])).toEqual([]);
  expect(planInspection(scope, Array(11).fill(scope.site))).toEqual([]);
  for (const address of ["https://access.co.jp", "https://key.example.org", scope.site + "/payment", scope.site + "/access/map",
    scope.site + "/session", scope.site + "/articles/1234567890123"]) expect(inspectionUrl(address)).toBeDefined();
  expect(planInspection(scope, [scope.site, scope.site + "/", scope.site + "/製品"])).toHaveLength(2);
});

it("公開記事の記号・複合語を許可し、認証や手続き、文字の誤りを区別する", () => {
  for (const path of ["おすすめ・比較", "【2026年版】使い方", "始め方！", "@user", "private-lessons",
    "remove-background", "password-manager", "認証"]) {
    const url = new URL("/" + path, scope.site).href;
    expect(inspectionUrl(scope.site + "/" + path)?.href).toBe(url);
    expect(inspectionUrl(url)?.href).toBe(url);
  }
  for (const path of ["private", "help/login.html", "password-reset", "account/remove", "delete-account",
    "auth-callback", "reset/fixture", "認証/ログイン", "sign_out"]) {
    const url = scope.site + "/" + path;
    expect(inspectionUrl(url)).toBeUndefined();
    expect(invalidPage(scope, [url])?.reason, path).toBe("url");
  }
  expect(invalidPage(scope, [scope.site + "/記事%3F"])?.reason).toBe("format");
  expect(planInspection({ ...scope, expiresAt: Date.now() + 23 * 86_400_000 }, [scope.site])).toEqual([]);
});
