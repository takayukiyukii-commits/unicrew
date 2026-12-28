// @vitest-environment node
import { prepareReview, reviewActions } from "./github-actions";
import { it, expect } from "vitest";
import { quotedThread, sameReview, threadPage, type CommentThread, type ReviewPage } from "./github-review";

const head = "a".repeat(40);
const source = { workspace: "D:/src", branch: "work", head };
const project = { repo: "company/sample", searchBranch: "work" };
const ref = { number: 42, head };
const target = { ...ref, after: null };
function reviewSample(): ReviewPage {
  const thread: CommentThread = {
    id: "t1", path: "src/list.ts", line: 45, originalLine: 40, diffSide: "RIGHT", isResolved: false, isOutdated: false,
    viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true,
    comments: { totalCount: 1, nodes: [{ id: "c1", author: { login: "sam" }, body: "before\r\nnext", updatedAt: "test" }] },
  };
  return { target, history: [], data: { viewer: "yuki", revision: "a".repeat(64), changesAvailable: false,
    subject: { number: 42, url: "https://github.com/company/sample/pull/42", id: "p1", title: "Title", kind: "PullRequest",
      head, branch: "work", fork: false, updatedAt: "1", author: { login: "other" }, isDraft: false, viewerCanUpdate: true,
      closed: false, labels: { totalCount: 0, nodes: [] }, reactions: [], requests: { totalCount: 0, nodes: [] }, assignees: null,
      threads: { totalCount: 8, nodes: [thread], pageInfo: { hasNextPage: true, endCursor: "second" } } } } };
}

it("PR番号、利用者、リポジトリ、コミットが変われば違う指摘として扱う", () => {
  const { data } = reviewSample();
  expect(sameReview(data, project, target)).toBe(true);
  expect(sameReview(data, { ...project, repo: "else/sample" }, target)).toBe(false);
  expect(sameReview(data, project, { ...target, number: 4 })).toBe(false);
  expect(sameReview(data, project, { ...target, head: null })).toBe(false);
  expect(sameReview(data, project, { ...target, head: "b".repeat(40) })).toBe(false);
  expect(sameReview(data, project, target, { ...data, viewer: "other" })).toBe(false);
});

it("指摘の前後を往復。戻り先を別のPRで使わず、同じ続きを読み直さない", () => {
  const a = reviewSample();
  expect(threadPage(ref, null, "read")).toEqual({ target, history: [] });
  expect(threadPage(ref, a, "back")).toBeNull();
  const b = threadPage(ref, a, "next")!;
  expect(b).toEqual({ target: { ...ref, after: "second" }, history: [null] });
  expect(threadPage(ref, { ...a, ...b }, "next")).toBeNull();
  expect(threadPage({ ...ref, number: 420 }, { ...a, ...b }, "back")).toBeNull();
  expect(threadPage(ref, { ...a, ...b }, "back")).toEqual({ target, history: [] });
});

it("同じ作業場所の未解決の指摘を行ごとに引用し、古い版、別の場所や隠れた文字は加えない", () => {
  const page = reviewSample();
  const thread = page.data.subject.threads!.nodes[0];
  const quote = () => quotedThread(page, thread, project, source);
  expect(quote()).toBe("> src/list.ts\n> before\n> next");
  expect(quotedThread(page, { ...thread }, project, source)).toBeNull();
  expect(quotedThread(page, thread, project, { ...source, head: "b".repeat(40) })).toBeNull();
  expect(quotedThread(page, thread, { ...project, searchBranch: "alias" }, source)).toBeNull();
  for (const key of ["isOutdated", "isResolved"] as const) {
    thread[key] = true;
    expect(quote()).toBeNull();
    thread[key] = false;
  }
  page.data.subject.fork = true;
  expect(quote()).toBeNull();
  page.data.subject.fork = false;
  for (const value of [" ", "x\u200By", "x".repeat(4001)]) {
    thread.comments.nodes[0].body = value;
    expect(quote()).toBeNull();
  }
});

function editable() {
  const sample = reviewSample();
  sample.data.changesAvailable = true;
  return sample;
}

it("配布用や利用者・対象が不明な画面では変更を始めない", () => {
  const page = reviewSample();
  expect(reviewActions(page)).toEqual([]);
  expect(prepareReview(page, "react", "HEART", "")).toBeNull();
  page.data.changesAvailable = true;
  page.target = { ...page.target, number: 9 };
  expect(reviewActions(page)).toEqual([]);
  page.target = target;
  page.data.viewer = "";
  expect(reviewActions(page)).toEqual([]);
});

it("指摘の権限と状態を照合。返信と解決、未解決に戻す操作は取り違えない", () => {
  const page = editable();
  const thread = page.data.subject.threads!.nodes[0];
  expect(prepareReview(page, "reply", "t1", "1\n2")).toEqual({ kind: "reply", thread: "t1", body: "1\n2" });
  expect(prepareReview(page, "reply", "t2", "3")).toBeNull();
  expect(prepareReview(page, "resolve", "t1", "")).toEqual({ kind: "resolve", thread: "t1", resolve: true });
  expect(prepareReview(page, "reopen", "t1", "")).toBeNull();
  thread.viewerCanReply = thread.viewerCanResolve = false;
  expect(prepareReview(page, "resolve", "t1", "")).toBeNull();
  expect(prepareReview(page, "reply", "t1", "3")).toBeNull();
  thread.isResolved = thread.viewerCanUnresolve = true;
  expect(prepareReview(page, "reopen", "t1", "")).toEqual({ kind: "resolve", thread: "t1", resolve: false });
  page.data.subject.closed = true;
  expect(prepareReview(page, "reopen", "t1", "")).toBeNull();
});

it("PRの作成者は自分で承認できない。下書きにはレビューを送らない", () => {
  const page = editable();
  const s = page.data.subject;
  for (const [action, event] of [["comment", "COMMENT"], ["approve", "APPROVE"], ["changes", "REQUEST_CHANGES"]] as const) {
    expect(prepareReview(page, action, "", "ok")).toEqual({ kind: "review", event, body: "ok" });
    for (const text of ["", "\n  ", "\u200b", "a\rb", "a\vb", "a".repeat(1201), "a\u2066b", "a\ufeffb"]) {
      expect(prepareReview(page, action, "", text)).toBeNull();
    }
    expect(prepareReview(page, action, "", "字".repeat(1200))).toBeTruthy();
  }
  s.author = { login: "Yuki" };
  expect(reviewActions(page)).not.toContain("approve");
  expect(reviewActions(page)).not.toContain("changes");
  expect(reviewActions(page)).toContain("comment");
  s.author = null;
  expect(reviewActions(page)).not.toContain("approve");
  s.isDraft = true;
  expect(reviewActions(page)).not.toContain("comment");
  expect(reviewActions(page)).not.toContain("request");
});

it("PRの依頼で既存の宛先を消さず、同じ人・チームと作成者は選べない", () => {
  const page = editable();
  const s = page.data.subject;
  s.requests = { totalCount: 2, nodes: [
    { requestedReviewer: { kind: "User", id: "p1", login: "SAm", slug: null } },
    { requestedReviewer: { kind: "Team", id: "p2", login: null, slug: "Ops" } },
  ] };
  expect(prepareReview(page, "request", "other", "")).toBeNull();
  expect(prepareReview(page, "request", "sam", "")).toBeNull();
  expect(prepareReview(page, "team", "ops", "")).toBeNull();
  expect(prepareReview(page, "request", "ops", "")).toEqual({ kind: "request", login: "ops", team: false });
  expect(prepareReview(page, "team", "sam", "")).toEqual({ kind: "request", login: "sam", team: true });
  s.requests.totalCount++;
  expect(reviewActions(page)).not.toContain("request");
  expect(reviewActions(page)).not.toContain("team");
});

it("Issueだけ割り当てを許す。追加・解除・権限なし・一部のみ取得を区別", () => {
  const page = editable();
  const s = page.data.subject;
  expect(prepareReview(page, "assign", "sam", "")).toBeNull();
  page.target = { ...page.target, head: null };
  s.head = null;
  s.kind = "Issue";
  s.assignees = { totalCount: 1, nodes: [{ login: "sam", id: "1" }] };
  expect(prepareReview(page, "assign", "Ops", "")).toEqual({ kind: "assign", login: "Ops", add: true });
  expect(prepareReview(page, "assign", "SAM", "")).toBeNull();
  expect(prepareReview(page, "unassign", "sam", "")).toEqual({ kind: "assign", login: "sam", add: false });
  for (const text of ["", "--help", "@a", "あ", "a b", "a".repeat(101)]) expect(prepareReview(page, "assign", text, "")).toBeNull();
  s.assignees.totalCount++;
  expect(prepareReview(page, "unassign", "sam", "")).toBeNull();
  s.viewerCanUpdate = false;
  expect(reviewActions(page)).toEqual(["react"]);
});

it("名前を省略せず照合。自分の反応だけ解除する", () => {
  const page = editable();
  const s = page.data.subject;
  s.reactions = [{ content: "HEART", mine: true, reactors: { totalCount: 5 } }];
  expect(prepareReview(page, "react", "HEART", "")).toEqual({ kind: "react", content: "HEART", add: false });
  expect(prepareReview(page, "react", "ROCKET", "")).toEqual({ kind: "react", content: "ROCKET", add: true });
  expect(prepareReview(page, "react", "LOL", "")).toBeNull();
  s.labels = { totalCount: 1, nodes: [{ name: "UI work", id: "L1" }] };
  expect(prepareReview(page, "addLabel", "UI", "")).toEqual({ kind: "label", name: "UI", add: true });
  expect(prepareReview(page, "removeLabel", "UI work", "")).toEqual({ kind: "label", name: "UI work", add: false });
  for (const label of ["UI work", "test ", "test\n", "\u00ad", "", "a".repeat(101)]) expect(prepareReview(page, "addLabel", label, "")).toBeNull();
  s.labels.totalCount++;
  expect(prepareReview(page, "removeLabel", "UI work", "")).toBeNull();
});
