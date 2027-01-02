// GitHub の画面で書いている本文。読み直し・前後の指摘・版の変わり目では消さず、送れた物だけ消す。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const gh = vi.hoisted(() => ({ read: vi.fn(), send: vi.fn(), ask: vi.fn() }));
vi.mock("@/lib/tauri", async (load) => ({ ...await load<object>(), isTauri: () => true, githubReview: gh.read, githubReviewChange: gh.send }));
vi.mock("@/lib/ask-user", () => ({ askUser: gh.ask }));

import { GitHubReview } from "@/components/office/GitHubReview";
import { setLocale } from "@/lib/i18n";
import type { CommentThread, ReviewResult, ReviewTarget } from "@/lib/office/github-review";
import { localReview } from "@/lib/quit-review";

const A = "a".repeat(40), B = "b".repeat(40);
const source = { workspace: "D:/src", branch: "work", head: A };
const project = { repo: "company/sample", searchBranch: "work" };
const thread = (id: string): CommentThread => ({ id, path: "src/" + id + ".ts", line: 1, originalLine: 1, diffSide: "RIGHT", isResolved: false, isOutdated: false,
  viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true, comments: { totalCount: 1, nodes: [{ id: "c" + id, author: { login: "sam" }, body: "ここを直す", updatedAt: "1" }] } });
/** 1枚目に t1 と t2、2枚目に t3 がある PR */
const answer = ({ number, head, after }: ReviewTarget): ReviewResult => ({ viewer: "yuki", revision: "1", changesAvailable: true, subject: {
  number, head, url: "https://github.com/company/sample/pull/" + number, id: "p" + number, title: "題", kind: "PullRequest", branch: "work", fork: false, updatedAt: "1",
  author: { login: "sam" }, isDraft: false, viewerCanUpdate: false, closed: false, labels: { totalCount: 0, nodes: [] }, reactions: [], requests: null, assignees: null,
  threads: { totalCount: 3, nodes: after ? [thread("t3")] : [thread("t1"), thread("t2")], pageInfo: { hasNextPage: !after, endCursor: after ? null : "2" } } } });
let host: HTMLElement;
let root: Root;
let sent: boolean[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = () => {};
  setLocale("ja");
  sent = [];
  gh.read.mockReset().mockImplementation(async (_source: unknown, _project: unknown, target: ReviewTarget) => answer(target));
  gh.send.mockReset().mockResolvedValue(true);
  gh.ask.mockReset().mockResolvedValue(true);
  host = document.body.appendChild(document.createElement("dialog"));
  host.setAttribute("open", "");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = (number: number, head = A) => act(async () => root.render(<GitHubReview key={number + head} item={{ number, head }} project={project} source={source}
  onDraft={() => true} onSending={(active, ok) => { if (!active) sent.push(!!ok); }} />));
const press = (text: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!.click());
const set = (field: string, value: string) => act(async () => {
  const input = host.querySelector<HTMLSelectElement | HTMLTextAreaElement>(`[data-gh-${field}]`)!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
  input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
});
const body = () => host.querySelector<HTMLTextAreaElement>("[data-gh-body]")?.value;
const picked = () => ["action", "target"].map((name) => host.querySelector<HTMLSelectElement>(`[data-gh-${name}]`)?.value);

it("読み直しても、次の指摘へ移って戻っても、書きかけが続きから書ける", async () => {
  await show(1);
  await press("指摘と反応を読み込む");
  await set("action", "comment");
  await set("body", "全体のコメント");
  for (const move of ["最初から読み直す", "次の指摘", "前の指摘"]) {
    await press(move);
    expect([move, ...picked(), body()]).toEqual([move, "comment", undefined, "全体のコメント"]);
    expect(host.querySelector<HTMLDetailsElement>("[data-gh-actions]")!.open).toBe(true);
  }
  // 返信は、その指摘が出ている枚でだけ続きを書ける。ほかの指摘には入れない
  await set("action", "reply");
  await set("target", "t1");
  await set("body", "t1 への返信");
  await press("次の指摘");
  expect(body()).toBeUndefined();
  expect(host.querySelector("[data-gh-kept]")?.textContent ?? "").toContain("t1 への返信");
  await set("target", "t3");
  expect(body()).toBe("");
  await press("前の指摘");
  expect([...picked(), body()]).toEqual(["reply", "t1", "t1 への返信"]);
  await set("target", "t2");
  expect(body()).toBe("");
  // 閉じて開き直しても残る。別の PR には出さない
  await press("詳細を閉じる");
  await show(2);
  await press("指摘と反応を読み込む");
  expect([...picked(), body(), host.querySelector("[data-gh-kept]")]).toEqual(["", undefined, undefined, null]);
  await show(1);
  await press("指摘と反応を読み込む");
  expect(body()).toBe("t1 への返信");
  await set("body", "");
  await set("action", "comment");
  await set("body", "");
});

it("新しい版が積まれたら、本文は残して操作を選び直してもらい、送れた物だけ消す", async () => {
  await show(3);
  await press("指摘と反応を読み込む");
  await set("action", "approve");
  await set("body", "良いと思います");
  await show(3, B);
  await press("指摘と反応を読み込む");
  expect([...picked(), body()]).toEqual(["", undefined, undefined]);
  expect(host.querySelector("[data-gh-kept]")?.textContent ?? "").toContain("良いと思います");
  await set("action", "approve");
  expect(body()).toBe("良いと思います");
  expect(localReview().risks).toContain("draft");
  gh.send.mockResolvedValueOnce(false).mockRejectedValueOnce("GITHUB_TIMEOUT");
  for (const step of [1, 2]) {
    await act(async () => host.querySelector<HTMLButtonElement>("[data-gh-send]")!.click());
    expect([step, body()]).toEqual([step, "良いと思います"]);
  }
  await act(async () => host.querySelector<HTMLButtonElement>("[data-gh-send]")!.click());
  expect([sent, body()]).toEqual([[false, false, true], ""]);
  await press("最初から読み直す");
  expect([...picked(), host.querySelector("[data-gh-kept]")]).toEqual(["", undefined, null]);
  expect(localReview().risks).toEqual([]);
});

it("PR が閉じられて送れなくなった書きかけは、その場で1つずつ消せる。消し終えたら、終了のときに知らせない", async () => {
  const kept = () => [...host.querySelectorAll("[data-gh-kept] [dir=auto]")].map((p) => p.textContent);
  await show(4);
  await press("指摘と反応を読み込む");
  await set("action", "comment");
  await set("body", "全体のコメント");
  await set("action", "approve");
  await set("body", "良いと思います");
  await set("action", "");
  expect(kept()).toEqual(["全体のコメント", "良いと思います"]);
  expect(host.querySelector("[data-gh-kept]")!.textContent).toContain("続きから書けます");
  gh.read.mockImplementation(async (_source: unknown, _project: unknown, target: ReviewTarget) => {
    const result = answer(target);
    return { ...result, subject: { ...result.subject, closed: true } };
  });
  await press("最初から読み直す");
  expect([...picked(), ...kept()]).toEqual(["", undefined, "全体のコメント", "良いと思います"]);
  // 続きから書けない所で「続きから書けます」と言わない
  expect(host.querySelector("[data-gh-kept]")!.textContent).not.toContain("続きから書けます");
  gh.ask.mockResolvedValueOnce(false);
  await press("この書きかけを消す");
  expect([gh.ask.mock.calls.length, kept().length]).toEqual([1, 2]);
  await press("この書きかけを消す");
  expect([kept(), localReview().risks]).toEqual([["良いと思います"], ["draft"]]);
  await press("最初から読み直す");
  expect(kept()).toEqual(["良いと思います"]);
  await press("この書きかけを消す");
  expect([host.querySelector("[data-gh-kept]"), localReview().risks]).toEqual([null, []]);
});

it("いま送れない書きかけ（下書きの PR・返信できなくなった指摘）だけ、「いまは送れません」と分けて出す", async () => {
  const groups = () => [...host.querySelectorAll("[data-gh-kept]")].map((group) => [
    group.querySelector("p")!.textContent!.includes("続きから書けます") ? "続きから" : group.querySelector("p")!.textContent!.includes("いまは送れません") ? "いまは送れない" : "ほか",
    ...[...group.querySelectorAll("[dir=auto]")].map((p) => p.textContent)]);
  await show(5);
  await press("指摘と反応を読み込む");
  await set("action", "comment");
  await set("body", "全体のコメント");
  for (const id of ["t1", "t2"]) {
    await set("action", "reply");
    await set("target", id);
    await set("body", id + " への返信");
  }
  await set("action", "");
  expect(groups()).toEqual([["続きから", "全体のコメント", "t1 への返信", "t2 への返信"]]);
  // 下書きに戻された PR には、コメントも承認も送れない。返信は、まだ返信できる指摘にだけ送れる
  let draft = true;
  gh.read.mockImplementation(async (_source: unknown, _project: unknown, target: ReviewTarget) => {
    const result = answer(target);
    return { ...result, subject: { ...result.subject, isDraft: draft, threads: { ...result.subject.threads!,
      nodes: result.subject.threads!.nodes.map((v) => ({ ...v, viewerCanReply: !draft || v.id !== "t2" })) } } };
  });
  await press("最初から読み直す");
  expect(groups()).toEqual([["続きから", "t1 への返信"], ["いまは送れない", "全体のコメント", "t2 への返信"]]);
  // 次の枚では、前の枚の指摘がまだ返信できるか分からないので、送れないとは言わない
  await press("次の指摘");
  expect(groups()).toEqual([["続きから", "t1 への返信", "t2 への返信"], ["いまは送れない", "全体のコメント"]]);
  // 下書きでなくなれば、残した文の続きから書ける
  draft = false;
  await press("最初から読み直す");
  expect([...picked(), body()]).toEqual(["reply", "t2", "t2 への返信"]);
  await set("action", "comment");
  expect(body()).toBe("全体のコメント");
  await set("action", "");
  expect(groups()).toEqual([["続きから", "全体のコメント", "t1 への返信", "t2 への返信"]]);
  for (let left = 3; left; left--) await press("この書きかけを消す");
  expect([groups(), localReview().risks]).toEqual([[], []]);
});
