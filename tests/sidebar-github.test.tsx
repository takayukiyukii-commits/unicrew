import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GitHubPanel } from "@/components/office/GitHubPanel";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { githubActivity, githubPullList, githubProject, isTauri, workspaceStatus } from "@/lib/tauri";

vi.mock("@/lib/tauri", () => ({
  isTauri: vi.fn(),
  githubProject: vi.fn(), githubPullList: vi.fn(), githubActivity: vi.fn(), workspaceStatus: vi.fn(),
}));

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "旅", workspace: "D:/sample", now: 1 });
const status = {
  paths: [], truncated: false,
  history: { branch: "feature", comparison: null, commits: [{ id: "a".repeat(40), title: "旅" }] },
};
const source = { workspace: office.workspace, branch: "feature", head: "a".repeat(40) };
const project = { repo: "demo/trip", searchBranch: "work" };
const onDraft = vi.fn(() => true);
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let dialog: HTMLDialogElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(workspaceStatus).mockResolvedValue(status);
  vi.mocked(githubProject).mockResolvedValue(project);
  vi.mocked(githubActivity).mockResolvedValue({ items: [], limited: false });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function draw(pulls = true, issues = true, current = office) {
  await act(async () => root.render(<GitHubPanel office={current} styleSettings={{}}
    onDraft={onDraft} writing={false} guide={false} shortcuts={{ pulls, issues }} />));
  dialog = document.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
}

const entry = (section: string) => host.querySelector<HTMLButtonElement>('[data-github-entry="' + section + '"]');
const selected = () => dialog.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
const click = async (button: HTMLButtonElement | null) => {
  expect(button).not.toBeNull();
  await act(async () => button!.click());
};

it.each(["pulls", "issues"] as const)("左の %s を開くだけでは閲覧先を送らず、選んだ一覧を確認後に取る", async (section) => {
  await draw(section === "pulls", section === "issues");
  expect(workspaceStatus).not.toHaveBeenCalled();
  expect(entry(section === "pulls" ? "issues" : "pulls")).toBeNull();
  await click(entry(section));
  expect(dialog.open).toBe(true);
  expect(host.contains(dialog)).toBe(false);
  expect(workspaceStatus).toHaveBeenCalledWith("D:/sample");
  expect(githubProject).toHaveBeenCalledWith(source);
  expect(dialog.textContent).toContain(project.repo);
  expect(githubActivity).not.toHaveBeenCalled();
  await click(selected());
  expect(githubActivity).toHaveBeenCalledTimes(1);
  expect(githubActivity).toHaveBeenCalledWith(source, project, section);
  expect(onDraft).not.toHaveBeenCalled();
});

it("ブラウザでは入口から案内だけを開き、作業場所や一覧を取得しない", async () => {
  vi.mocked(isTauri).mockReturnValue(false);
  await draw();
  await click(entry("issues"));
  expect(dialog.open).toBe(true);
  expect(dialog.querySelector("[role=alert]")).not.toBeNull();
  expect(workspaceStatus).not.toHaveBeenCalled();
  expect(githubProject).not.toHaveBeenCalled();
  expect(githubActivity).not.toHaveBeenCalled();
});

it("記録したブランチと異なるときは依頼先を決めない", async () => {
  await draw(true, true, { ...office, localBranch: { original: "main", current: "elsewhere" } });
  await click(entry("pulls"));
  expect(dialog.querySelector("[role=alert]")).not.toBeNull();
  expect(githubProject).not.toHaveBeenCalled();
  expect(githubActivity).not.toHaveBeenCalled();
  expect(selected()).toBeNull();
});

it("閉じた窓の遅い応答で次の接続先を上書きしない", async () => {
  await draw();
  let complete!: (value: typeof status) => void;
  vi.mocked(workspaceStatus).mockReturnValueOnce(new Promise((ok) => { complete = ok; }));
  await click(entry("pulls"));
  await act(async () => {
    dialog.open = false;
    dialog.dispatchEvent(new Event("close"));
  });
  await click(entry("issues"));
  await act(async () => complete({ ...status, history: { ...status.history, branch: "previous" } }));
  expect(githubProject).toHaveBeenCalledTimes(1);
  expect(githubProject).toHaveBeenCalledWith(source);
  await click(selected());
  expect(githubActivity).toHaveBeenCalledTimes(1);
  expect(githubActivity).toHaveBeenCalledWith(source, project, "issues");
});

const repository = () => dialog.querySelector<HTMLButtonElement>("[data-pull-list]");
const page = { viewer: "user", nextCursor: "next", rows: [
  { number: 9, title: "同じ先頭の別のPR", url: "https://github.com/demo/trip/pull/9", state: "open" as const,
    author: "user", head: source.head, branch: project.searchBranch, base: "main", fork: true, origin: "user/trip",
    labels: ["work"], teams: [], reviewers: [], partial: false, review: null },
] };
it("全体のPRは明示したときだけ読む。フォークで同じ番号のコミットでもこの会話に結び付けない", async () => {
  await draw();
  await click(entry("pulls"));
  expect(githubPullList).not.toHaveBeenCalled();
  vi.mocked(githubPullList).mockResolvedValueOnce(page);
  await click(repository());
  expect(githubPullList).toHaveBeenCalledWith(source, project, null);
  expect(dialog.querySelector("[data-pull-group=authored]")?.textContent).toContain("user/trip");
  expect(dialog.querySelector("[data-pr-track]")).toBeNull();
  expect(githubActivity).not.toHaveBeenCalled();
  expect(onDraft).not.toHaveBeenCalled();
  vi.mocked(githubPullList).mockResolvedValueOnce({ ...page, viewer: "other", nextCursor: null });
  const controls = dialog.querySelectorAll<HTMLButtonElement>("[data-pull-directory] > div:last-child button");
  await click(controls[0]);
  expect(githubPullList).toHaveBeenLastCalledWith(source, project, "next");
  expect(dialog.querySelector("[data-pull-row]")).toBeNull();
  expect(dialog.querySelector("[role=alert]")).not.toBeNull();
});
it("全体の一覧の応答が遅くても、新たに開いたIssueへ結果を混ぜない", async () => {
  await draw();
  await click(entry("pulls"));
  let done!: (result: typeof page) => void;
  vi.mocked(githubPullList).mockReturnValueOnce(new Promise((ok) => { done = ok; }));
  await click(repository());
  await act(async () => { dialog.open = false; dialog.dispatchEvent(new Event("close")); });
  await click(entry("issues"));
  await click(selected());
  await act(async () => done(page));
  expect(dialog.querySelector("[data-pull-directory]")).toBeNull();
  expect(githubActivity).toHaveBeenCalledWith(source, project, "issues");
});
