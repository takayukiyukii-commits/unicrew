import React, { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GitHubInbox } from "@/components/office/GitHubInbox";
import { WebLinks } from "@/components/office/WebLinks";
import type { Inbox, InboxRow } from "@/lib/office/github-inbox";
import type { GitHubSection } from "@/lib/office/github";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import text from "@/lib/messages/en/chat.json";
import { githubInbox, githubSignIn, githubSignInStop, isTauri, writeClipboardText } from "@/lib/tauri";
import { openSystemPage } from "@/lib/web-view";

vi.mock("@/lib/tauri", () => ({
  isTauri: vi.fn(), githubInbox: vi.fn(), githubSignIn: vi.fn(), githubSignInStop: vi.fn(), writeClipboardText: vi.fn(),
}));
vi.mock("@/lib/web-view", () => ({ openSystemPage: vi.fn(), openFloatingPage: vi.fn(), openMail: vi.fn(), mailLink: vi.fn() }));

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "旅", workspace: "D:/work", now: 1 });
const other = { ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "地図", workspace: "D:/map", now: 2 }), id: "other" };
const row = (change: Partial<InboxRow> = {}): InboxRow => ({ group: "mine", repo: "demo/trip", number: 7, title: "旅の予定を直す", state: "open",
  url: "https://github.com/demo/trip/pull/7", author: "sample-user", updated: "2026-01-01T00:00:00Z", ...change });
const inbox = (change: Partial<Inbox> = {}): Inbox => ({ viewer: "sample-user", here: null, rows: [row()], more: false, unread: [], ...change });
const visit = vi.fn<(url: string, ...rest: unknown[]) => Promise<"system" | "side">>(async () => "system");
const detail = vi.fn();
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let dialog: HTMLDialogElement;
let entry: React.RefObject<((section: GitHubSection) => void) | null>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  entry = createRef();
  visit.mockResolvedValue("system");
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(githubInbox).mockResolvedValue(inbox());
  vi.mocked(githubSignInStop).mockResolvedValue(undefined as never);
  vi.mocked(writeClipboardText).mockResolvedValue(true as never);
  vi.mocked(openSystemPage).mockResolvedValue(undefined as never);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function draw(sections = { pulls: true, issues: true }, current = office) {
  await act(async () => root.render(<WebLinks.Provider value={visit}>
    <GitHubInbox office={current} offices={[current, other]} sections={sections} entryRef={entry} onDetail={detail} /></WebLinks.Provider>));
  dialog = document.querySelector("dialog[data-github-inbox]")!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event("close")); };
}
const open = (section: GitHubSection = "pulls") => act(async () => entry.current!(section));
const at = (selector: string) => dialog.querySelector<HTMLButtonElement>(selector);
async function press(selector: string) {
  expect(at(selector), selector).not.toBeNull();
  await act(async () => at(selector)!.click());
}
const rows = () => [...dialog.querySelectorAll("[data-inbox-row]")].map((e) => e.getAttribute("data-inbox-row"));
const steps = () => [...dialog.querySelectorAll("[data-inbox-step]")].map((e) => e.getAttribute("data-inbox-step"));

it.each(["pulls", "issues"] as const)("%s を押したら、フォルダを選ばせずにすぐ集めて出す", async (section) => {
  await draw();
  expect(githubInbox).not.toHaveBeenCalled();
  await open(section);
  expect(dialog.open).toBe(true);
  expect(githubInbox).toHaveBeenCalledTimes(1);
  expect(githubInbox).toHaveBeenCalledWith(section, false, "D:/work", ["D:/map"]);
  expect(rows()).toEqual(["demo/trip#7"]);
  expect(dialog.textContent).not.toContain(text["github.chooseFolder"]);
  expect(dialog.querySelector("[role=alert]")).toBeNull();
  expect(steps()).toEqual([]);
  // GitHub 以外を使う人の案内は、会話のフォルダがリポジトリでないときも、ここから開ける。
  expect(dialog.querySelector("[data-source-guides]")).not.toBeNull();
});

it("作業フォルダの無い会話でも同じに出す", async () => {
  await draw(undefined, { ...office, workspace: null });
  await open();
  expect(githubInbox).toHaveBeenCalledWith("pulls", false, null, ["D:/map"]);
  expect(rows()).toEqual(["demo/trip#7"]);
});

it("会話のリポジトリを先頭に、レビュー待ち、本人の物、そのほかの順に分ける。読めない所も隠さない", async () => {
  vi.mocked(githubInbox).mockResolvedValue(inbox({ here: "demo/here", unread: ["old/gone"], more: true, rows: [
    row({ group: "other", repo: "demo/lib", number: 1 }), row({ group: "mine", number: 2 }),
    row({ group: "review", repo: "team/site", number: 3 }), row({ group: "here", repo: "demo/here", number: 4, state: "draft" })] }));
  await draw();
  await open();
  expect([...dialog.querySelectorAll("[data-inbox-group]")].map((e) => e.getAttribute("data-inbox-group"))).toEqual(["here", "review", "mine", "other"]);
  expect(rows()).toEqual(["demo/here#4", "team/site#3", "demo/trip#2", "demo/lib#1"]);
  expect(dialog.textContent).toContain("old/gone");
  // 「続き」は、いま見ている状態のまま、本人に関わる物を開く。
  const next = () => new URL(vi.mocked(visit).mock.lastCall![0]);
  await press("footer button");
  expect([next().pathname, next().searchParams.get("q")]).toEqual(["/pulls", "is:open is:pr involves:@me archived:false sort:updated-desc"]);
  // くわしい画面はいまのブランチの物だけを扱うので、名前にそう書き、閉じた物の側には出さない。
  expect(at("[data-inbox-detail]")!.textContent).toBe(text["ghList.branch"]);
  await press("[data-inbox-closed=true]");
  expect(at("[data-inbox-detail]")).toBeNull();
  await press("footer button");
  expect(next().searchParams.get("q")).toContain("is:closed is:pr ");
  await press("[data-inbox-closed=false]");
  await press("[data-inbox-section=issues]");
  expect(at("[data-inbox-detail]")!.textContent).toBe(text["ghList.askIssue"]);
  await press("[data-inbox-section=pulls]");
  await press("[data-inbox-detail]");
  expect(detail).toHaveBeenCalledWith("pulls");
  expect(dialog.open).toBe(false);
});

it("会話のリポジトリを読めなかったときは、「ありません」と言わず、読めなかったことを出す", async () => {
  vi.mocked(githubInbox).mockResolvedValue(inbox({ here: "demo/here", unread: ["demo/here"], rows: [row()] }));
  await draw();
  await open();
  const here = () => dialog.querySelector("[data-inbox-group=here]")!.textContent;
  expect(here()).toContain(text["ghList.unreadHere"].replace("{name}", "sample-user"));
  expect(here()).not.toContain(text["ghList.noneHere"]);
  expect(dialog.textContent).not.toContain(text["ghList.unread"]);
  vi.mocked(githubInbox).mockResolvedValue(inbox({ here: "demo/here", unread: ["demo/here", "old/gone"], rows: [] }));
  await press("[data-inbox-refresh]");
  expect(here()).toContain(text["ghList.unreadHere"].replace("{name}", "sample-user"));
  const empty = dialog.querySelector("[data-inbox-empty]")!.textContent;
  expect(empty).toContain(text["ghList.noneRead"]);
  expect(empty).not.toContain(text["ghList.none"]);
  expect(dialog.textContent).toContain("old/gone");
});

it("0件なら、空の画面ではなく「ありません」と、最近閉じた物への道を出す", async () => {
  vi.mocked(githubInbox).mockResolvedValue(inbox({ rows: [], here: "demo/here" }));
  await draw();
  await open("issues");
  expect(dialog.querySelector("[data-inbox-empty]")!.textContent).toContain(text["ghList.none"]);
  expect(steps()).toEqual(["closed"]);
  vi.mocked(githubInbox).mockResolvedValue(inbox({ rows: [row({ state: "closed", number: 9 })] }));
  await press("[data-inbox-step=closed]");
  expect(githubInbox).toHaveBeenLastCalledWith("issues", true, "D:/work", ["D:/map"]);
  expect(at("[data-inbox-closed=true]")!.getAttribute("aria-pressed")).toBe("true");
  expect(rows()).toEqual(["demo/trip#9"]);
});

it("行を押したら GitHub の画面を開く。右の欄に開いたときは一覧を閉じる", async () => {
  await draw();
  await open();
  await press("[data-inbox-row]");
  expect(visit).toHaveBeenLastCalledWith("https://github.com/demo/trip/pull/7", expect.anything());
  expect(dialog.open).toBe(true);
  visit.mockResolvedValue("side");
  await press("[data-inbox-row]");
  expect(dialog.open).toBe(false);
  visit.mockRejectedValue(new Error("x"));
  await open();
  await press("[data-inbox-row]");
  expect(dialog.querySelector("[role=alert]")).not.toBeNull();
});

it("種類を行き来しても、読んだばかりの一覧は読み直さない。押し直したら新しくする", async () => {
  await draw();
  await open();
  await press("[data-inbox-section=issues]");
  await press("[data-inbox-section=pulls]");
  expect(vi.mocked(githubInbox).mock.calls.map((c) => c[0])).toEqual(["pulls", "issues"]);
  await press("[data-inbox-refresh]");
  expect(githubInbox).toHaveBeenCalledTimes(3);
  await act(async () => dialog.close());
  await open();
  expect(githubInbox).toHaveBeenCalledTimes(4);
});

it("遅れて届いた応答を、別の種類の一覧に出さない", async () => {
  await draw();
  let done!: (value: Inbox) => void;
  vi.mocked(githubInbox).mockReturnValueOnce(new Promise((ok) => { done = ok; }));
  await open();
  expect(dialog.querySelector(".inbox-body")!.getAttribute("aria-busy")).toBe("true");
  vi.mocked(githubInbox).mockReturnValueOnce(new Promise(() => {}));
  await press("[data-inbox-section=issues]");
  await act(async () => done(inbox()));
  expect(rows()).toEqual([]);
  expect(dialog.querySelector(".inbox-body")!.getAttribute("aria-busy")).toBe("true");
  await press("[data-inbox-section=pulls]");
  expect(rows()).toEqual(["demo/trip#7"]);
});

it("サインインが切れた・別の人に替わったら、ほかの種類にも前の人の一覧を残さない", async () => {
  await draw();
  await open();
  await press("[data-inbox-section=issues]");
  vi.mocked(githubInbox).mockRejectedValueOnce("GITHUB_SIGNIN");
  await press("[data-inbox-refresh]");
  expect(steps()).toEqual(["signin"]);
  vi.mocked(githubInbox).mockReturnValueOnce(new Promise(() => {}));
  await press("[data-inbox-section=pulls]");
  expect(rows()).toEqual([]);
  await act(async () => root.unmount());
  root = createRoot(host);
  await draw();
  await open();
  await press("[data-inbox-section=issues]");
  expect(rows()).toEqual(["demo/trip#7"]);
  vi.mocked(githubInbox).mockResolvedValueOnce(inbox({ viewer: "other-user", rows: [row({ number: 1 })] }));
  await press("[data-inbox-refresh]");
  expect(rows()).toEqual(["demo/trip#1"]);
  vi.mocked(githubInbox).mockReturnValueOnce(new Promise(() => {}));
  await press("[data-inbox-section=pulls]");
  expect(rows()).toEqual([]);
});

it("サインインしていないとき、2つの種類の答えがどちらの順に届いても、することが消えない", async () => {
  for (const first of ["pulls", "issues"]) {
    const fail: Record<string, (e: string) => void> = {};
    vi.mocked(githubInbox).mockImplementation((section) => new Promise((_, no) => { fail[section] = no; }));
    await draw();
    await open("pulls");
    await press("[data-inbox-section=issues]");
    const second = first === "pulls" ? "issues" : "pulls";
    await act(async () => fail[first]("GITHUB_SIGNIN"));
    await act(async () => fail[second]("GITHUB_SIGNIN"));
    expect(steps(), first).toEqual(["signin"]);
    await act(async () => root.unmount());
    root = createRoot(host);
  }
});

it("別の人に替わる前に頼んだ分が遅れて届いても、いまの人の一覧を消さず、前の人の一覧も出さない", async () => {
  const late: ((value: Inbox) => void)[] = [];
  const mine = inbox({ viewer: "new-user", rows: [row({ number: 2 })] });
  vi.mocked(githubInbox).mockReturnValueOnce(new Promise((ok) => { late.push(ok); }));
  await draw();
  await open("pulls");
  vi.mocked(githubInbox).mockResolvedValue(mine);
  await press("[data-inbox-section=issues]");
  expect(rows()).toEqual(["demo/trip#2"]);
  await act(async () => late[0](inbox({ viewer: "old-user", rows: [row({ number: 1 })] })));
  expect(rows()).toEqual(["demo/trip#2"]);
  await press("[data-inbox-section=pulls]");
  expect(rows()).toEqual(["demo/trip#2"]);
  expect(githubInbox).toHaveBeenCalledTimes(3);
  // 見ている一覧の分が遅れて届いたときは、読み直して、いまの人の一覧を出す。
  vi.mocked(githubInbox).mockReturnValueOnce(new Promise((ok) => { late.push(ok); }));
  await press("[data-inbox-refresh]");
  vi.mocked(githubInbox).mockResolvedValue(inbox({ viewer: "third-user", rows: [row({ number: 3 })] }));
  await press("[data-inbox-section=issues]");
  await press("[data-inbox-refresh]");
  await press("[data-inbox-section=pulls]");
  expect(rows()).toEqual([]);
  await act(async () => late[1](mine));
  expect(rows()).toEqual(["demo/trip#3"]);
});

it("ほかの種類の答えで別の人に替わったと分かったら、見ている一覧も空のままにせず読み直す", async () => {
  await draw();
  await open("pulls");
  let done!: (value: Inbox) => void;
  vi.mocked(githubInbox).mockReturnValueOnce(new Promise((ok) => { done = ok; }));
  await press("[data-inbox-section=issues]");
  await press("[data-inbox-section=pulls]");
  expect(rows()).toEqual(["demo/trip#7"]);
  vi.mocked(githubInbox).mockResolvedValue(inbox({ viewer: "other-user", rows: [row({ number: 2 })] }));
  await act(async () => done(inbox({ viewer: "other-user", rows: [] })));
  expect(rows()).toEqual(["demo/trip#2"]);
});

it("サインインし直す前に頼んだ分が、後から届いても出さない", async () => {
  await draw();
  let late!: (value: Inbox) => void;
  vi.mocked(githubInbox).mockReturnValueOnce(new Promise((ok) => { late = ok; }));
  await open();
  vi.mocked(githubInbox).mockRejectedValueOnce("GITHUB_SIGNIN");
  await press("[data-inbox-section=issues]");
  vi.mocked(githubSignIn).mockResolvedValue(undefined as never);
  vi.mocked(githubInbox).mockResolvedValue(inbox({ viewer: "other-user", rows: [row({ number: 2 })] }));
  await press("[data-inbox-step=signin]");
  expect(rows()).toEqual(["demo/trip#2"]);
  await act(async () => late(inbox({ rows: [row({ number: 1 })] })));
  expect(rows()).toEqual(["demo/trip#2"]);
  await press("[data-inbox-section=pulls]");
  expect(rows()).toEqual(["demo/trip#2"]);
});

it("読んでいる途中で閉じて開き直しても、同じ一覧を重ねて頼まない", async () => {
  await draw();
  let done!: (value: Inbox) => void;
  vi.mocked(githubInbox).mockReturnValueOnce(new Promise((ok) => { done = ok; }));
  await open();
  await act(async () => dialog.close());
  await open();
  expect(githubInbox).toHaveBeenCalledTimes(1);
  expect(dialog.querySelector(".inbox-body")!.getAttribute("aria-busy")).toBe("true");
  await act(async () => done(inbox()));
  expect(rows()).toEqual(["demo/trip#7"]);
  expect(dialog.querySelector(".inbox-body")!.getAttribute("aria-busy")).toBe("false");
});

it("サインインしていなければ、することを1つだけ出す。番号を写して GitHub を開き、終わったら一覧が出る", async () => {
  vi.mocked(githubInbox).mockRejectedValueOnce("GITHUB_SIGNIN");
  let code!: (value: string) => void;
  let done!: () => void;
  vi.mocked(githubSignIn).mockImplementation((_id, on) => { code = on; return new Promise<void>((ok) => { done = ok; }); });
  await draw();
  await open();
  expect(steps()).toEqual(["signin"]);
  expect(dialog.querySelector("input[type=search]")).toBeNull();
  await press("[data-inbox-step=signin]");
  await act(async () => code("ABCD-1234"));
  expect(dialog.querySelector("[data-inbox-code]")!.textContent).toBe("ABCD-1234");
  expect(steps()).toEqual(["code"]);
  await press("[data-inbox-step=code]");
  expect(writeClipboardText).toHaveBeenCalledWith("ABCD-1234");
  expect(openSystemPage).toHaveBeenCalledWith("https://github.com/login/device");
  expect(dialog.textContent).toContain(text["ghList.waiting"]);
  // 写せなかったときは、写したとは言わない。
  vi.mocked(writeClipboardText).mockResolvedValue(false as never);
  await press("[data-inbox-step=code]");
  expect(dialog.textContent).toContain(text["ghList.waitingTyped"]);
  expect(dialog.textContent).not.toContain(text["ghList.waiting"]);
  // 番号が出た後は、閉じてもブラウザで続けられる。
  await act(async () => dialog.close());
  expect(githubSignInStop).not.toHaveBeenCalled();
  vi.mocked(githubInbox).mockRejectedValueOnce("GITHUB_SIGNIN");
  await open();
  expect(dialog.querySelector("[data-inbox-code]")!.textContent).toBe("ABCD-1234");
  await act(async () => done());
  expect(rows()).toEqual(["demo/trip#7"]);
  expect(dialog.textContent).not.toContain("ABCD-1234");
});

it("サインインをやめたら元の案内へ戻り、遅れて届いた番号を出さない", async () => {
  vi.mocked(githubInbox).mockRejectedValue("GITHUB_SIGNIN");
  let code!: (value: string) => void;
  let fail!: (e: string) => void;
  vi.mocked(githubSignIn).mockImplementation((_id, on) => { code = on; return new Promise<void>((_, no) => { fail = no; }); });
  await draw();
  await open();
  await press("[data-inbox-step=signin]");
  await act(async () => code("ABCD-1234"));
  await press(".inbox-state .inbox-link");
  expect(vi.mocked(githubSignInStop).mock.calls).toEqual([[vi.mocked(githubSignIn).mock.calls[0][0]]]);
  await act(async () => { code("WXYZ-9876"); fail("GITHUB_SIGNIN_STOPPED"); });
  expect(dialog.querySelector("[data-inbox-code]")).toBeNull();
  expect(steps()).toEqual(["signin"]);
  await press("[data-inbox-step=signin]");
  await act(async () => fail("GITHUB_SIGNIN_FAILED"));
  expect(dialog.querySelector("[role=alert]")!.textContent).toContain(text["ghList.signInFailed"]);
  expect(steps()).toEqual(["signin"]);
  // 読み直したら、前の失敗は消す。
  await press("[data-inbox-refresh]");
  expect(dialog.querySelector("[role=alert]")!.textContent).toContain(text["ghList.signIn"]);
});

it("番号が出る前でも、サインインをやめられる。閉じたら頼んだことも取りやめる", async () => {
  vi.mocked(githubInbox).mockRejectedValue("GITHUB_SIGNIN");
  vi.mocked(githubSignIn).mockReturnValue(new Promise(() => {}) as never);
  await draw();
  await open();
  await press("[data-inbox-step=signin]");
  expect(dialog.textContent).toContain(text["ghList.preparing"]);
  await press("[data-inbox-stop]");
  expect(githubSignInStop).toHaveBeenCalledTimes(1);
  expect(steps()).toEqual(["signin"]);
  await press("[data-inbox-step=signin]");
  await act(async () => dialog.close());
  expect(githubSignInStop).toHaveBeenCalledTimes(2);
  await open();
  expect(steps()).toEqual(["signin"]);
  // 画面ごと無くなるときも止める。止めるのは、いつも頼んだその1回だけ。
  await press("[data-inbox-step=signin]");
  await act(async () => root.unmount());
  root = createRoot(host);
  const ids = (calls: unknown[][]) => calls.map(([id]) => id);
  expect(ids(vi.mocked(githubSignInStop).mock.calls)).toEqual(ids(vi.mocked(githubSignIn).mock.calls));
  expect(new Set(ids(vi.mocked(githubSignIn).mock.calls)).size).toBe(3);
});

it("GitHub CLI が無ければ入手先だけを出し、入れて戻ってきたら自動で続ける", async () => {
  vi.mocked(githubInbox).mockRejectedValueOnce("GITHUB_MISSING");
  await draw();
  await open();
  expect(steps()).toEqual(["missing"]);
  await press("[data-inbox-step=missing]");
  expect(openSystemPage).toHaveBeenCalledWith("https://cli.github.com/");
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(githubInbox).toHaveBeenCalledTimes(2);
  expect(rows()).toEqual(["demo/trip#7"]);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(githubInbox).toHaveBeenCalledTimes(2);
});

it("つながらないときは前の一覧を残してそう知らせる。サインインが切れたら前の一覧を出さない", async () => {
  await draw();
  await open();
  vi.mocked(githubInbox).mockRejectedValueOnce("GITHUB_OFFLINE");
  await press("[data-inbox-refresh]");
  expect(rows()).toEqual(["demo/trip#7"]);
  expect(dialog.querySelector("[role=alert]")!.textContent).toContain(text["ghList.old"]);
  vi.mocked(githubInbox).mockRejectedValueOnce("GITHUB_SIGNIN");
  await press("[data-inbox-refresh]");
  expect(rows()).toEqual([]);
  expect(steps()).toEqual(["signin"]);
});

it("初めてで、つながらない・分からない失敗なら、もう一度読む道だけを出す", async () => {
  for (const error of ["GITHUB_OFFLINE", "GITHUB_TIMEOUT", "GITHUB_QUERY", new Error("x")]) {
    vi.mocked(githubInbox).mockRejectedValueOnce(error);
    await draw(undefined, { ...office, workspace: "D:/" + String(error) });
    await open();
    expect(steps()).toEqual(["retry"]);
    await act(async () => dialog.close());
  }
  await open();
  expect(rows()).toEqual(["demo/trip#7"]);
});

it("設定で隠した種類は、並びにも出さず、開きもしない", async () => {
  await draw({ pulls: true, issues: false });
  await open("issues");
  expect(dialog.open).toBe(false);
  await open("pulls");
  expect(at("[data-inbox-section=issues]")).toBeNull();
  expect(at("[data-inbox-section=pulls]")).not.toBeNull();
});

it("ブラウザ版では説明だけを出し、何も読まない", async () => {
  vi.mocked(isTauri).mockReturnValue(false);
  await draw();
  await open();
  expect(dialog.textContent).toContain(text["ghList.desktop"]);
  expect(githubInbox).not.toHaveBeenCalled();
});

it("読んだ題名やリポジトリ名を、この端末に保存しない", async () => {
  await draw();
  await open();
  await act(async () => dialog.close());
  expect(localStorage.length + sessionStorage.length).toBe(0);
});
