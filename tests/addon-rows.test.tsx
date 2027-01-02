import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AddonsSection } from "@/components/AddonsSection";
import { setLocale } from "@/lib/i18n";

// 入っているプラグインと MCP の行。画面の外（OS 側）の返事だけを置き換える。
type Calls = { command: string; args: Record<string, unknown> }[];
const row = (more: object) => ({
  id: "", name: "", namespace: null, version: null, enabled: true, scope: "user", description: null,
  kind: "plugin", source: "claude", path: null, category: null, author: null, homepage: null, ...more,
});
const plugin = (project: string) => row({
  id: "commit-commands@official", name: "commit-commands", scope: "project", project, path: "C:\\cache\\commit-commands\\1.0.0",
});
let answers: Record<string, unknown>;
let calls: Calls;
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
const desktop = window as unknown as { __TAURI_INTERNALS__?: object };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  calls = [];
  answers = {};
  desktop.__TAURI_INTERNALS__ = {
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args });
      const answer = answers[command];
      return typeof answer === "function" ? answer(args) : answer ?? [];
    },
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete desktop.__TAURI_INTERNALS__;
  vi.unstubAllGlobals();
});

const show = () => act(async () => root.render(<AddonsSection autoCheckAddonUpdates={false} />));
const settled = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i += 1) await act(async () => { await new Promise((next) => setTimeout(next, 5)); });
  expect(done()).toBe(true);
};
// おすすめの行（まだ入れていない物）は数えない。
const rows = () => [...host.querySelectorAll("li")].filter((item) => item.querySelector('button[title="削除する"]'));
const press = (scope: Element, title: string) => act(async () => {
  [...scope.querySelectorAll("button")].find((button) => button.title === title)!.click();
});
const openMcp = () => act(async () => {
  [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("MCP"))!.click();
});

it("同じプラグインを2つのプロジェクトに入れていても、場所が見えて、選んだ方だけを消す", async () => {
  answers.list_claude_plugins = [plugin("D:\\仕事\\A"), plugin("D:\\仕事\\B")];
  let finish = () => {};
  answers.uninstall_claude_plugin = () => new Promise((done) => { finish = () => done("ok"); });
  await show();
  await settled(() => rows().length === 2);
  expect(rows().map((item) => ["A", "B"].filter((name) => item.textContent!.includes(`D:\\仕事\\${name}`)).join())).toEqual(["A", "B"]);

  await press(rows()[1], "削除する");
  await settled(() => calls.some((call) => call.command === "uninstall_claude_plugin"));
  expect(calls.find((call) => call.command === "uninstall_claude_plugin")!.args)
    .toEqual({ id: "commit-commands@official", scope: "project", project: "D:\\仕事\\B" });
  // 消している間に待たせるのも、押した行だけ。
  expect(rows().map((item) => item.querySelector<HTMLButtonElement>('button[title="削除する"]')!.disabled)).toEqual([false, true]);
  answers.list_claude_plugins = [plugin("D:\\仕事\\A")];
  await act(async () => finish());
  await settled(() => rows().length === 1);
  expect(rows()[0].textContent).toContain("D:\\仕事\\A");
});

it("MCP を無効にすると、いつから効くかを伝える", async () => {
  let enabled = true;
  answers.list_claude_mcp = () => [row({ id: "files", name: "files", kind: "mcp", enabled })];
  answers.toggle_claude_mcp = (args: { enabled: boolean }) => { enabled = args.enabled; return null; };
  await show();
  await openMcp();
  await settled(() => rows().some((item) => item.textContent!.includes("files")));
  await press(host, "無効化する");
  await settled(() => host.textContent!.includes("「files」を無効にしました。いま動いている会話とターミナルには、次に始めたときから効きます。"));
  await press(host, "有効化する");
  await settled(() => host.textContent!.includes("「files」を有効にしました。次に始める会話とターミナルから使えます。"));
  expect(host.textContent).not.toContain("「files」を無効にしました。");
});

it("前に無効にした名前を足し直したら、無効のままだと伝える。無効にしていない名前では伝えない", async () => {
  let on = false;
  answers.add_claude_mcp = () => on;
  await act(async () => root.render(<AddonsSection autoCheckAddonUpdates={false} advancedMode />));
  await openMcp();
  const fill = (placeholder: string, value: string) => act(async () => {
    const input = host.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const add = async () => {
    await fill("サーバー名（例: notion）", "files");
    await fill("command（例: npx）", "npx");
    await act(async () => { [...host.querySelectorAll("button")].find((button) => button.textContent === "MCP サーバーを追加")!.click(); });
  };
  const note = "この名前は前に無効にしてあるので、いまは無効のままです。使うときは、「インストール済み」の一覧でスイッチを入れてください。";
  await add();
  await settled(() => host.textContent!.includes(note));
  on = true;
  await add();
  await settled(() => host.textContent!.includes("MCP 'files' を ~/.claude.json に追加しました"));
  expect(host.textContent).not.toContain(note);
});

it("前の版で止めたつもりの MCP は、動いていることと止め方を出す", async () => {
  answers.list_claude_mcp = [
    row({ id: "files", name: "files", kind: "mcp", still_on: true }),
    row({ id: "other", name: "other", kind: "mcp", still_on: false }),
  ];
  await show();
  await openMcp();
  await settled(() => rows().length >= 2);
  const notes = rows().map((item) => item.querySelector('[role="note"]')?.textContent ?? "");
  expect(notes[0]).toBe("前に「無効」にしましたが、止まらずに動いていました。止めるには、もう一度スイッチを切ってください。");
  expect(notes[1]).toBe("");
});
