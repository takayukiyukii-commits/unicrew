// 「プロジェクトを始める」の窓：名前だけで新しく作る・あるプロジェクトを選ぶ・フォルダの重なりを見分ける。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OfficeSetup } from "@/components/office/OfficeDialogs";
import { ProjectsDialog } from "@/components/office/ProjectsDialog";
import { setLocale } from "@/lib/i18n";
import { projectStartKey } from "@/lib/office/new-chat";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { groupProjects } from "@/lib/office/projects";
import { __resetStoreForTest, changeRegistration, loadOffices, saveOffices } from "@/lib/office/store";
import { nameProject } from "@/lib/project-catalog";
import type { Office } from "@/lib/office/types";

const pc = vi.hoisted(() => ({ calls: [] as [string, Record<string, string>][], taken: 0, fail: "", pick: null as string | null, here: true, gone: false, asked: [] as string[], yes: true }));
vi.mock("@/lib/tauri", async (original) => ({ ...await original<object>(), isTauri: () => true, agentModelCatalog: async () => null, getApiKeyState: async () => null,
  claudeStatus: async () => ({ installed: true, logged_in: true, version: "9", hint: "", has_api_key_env: false }),
  pickWorkspace: async () => pc.pick, recentWorkspaces: async () => ({ folders: [{ path: "D:/recent", claude: true, codex: false }], partial: false }), recentWorkspaceAvailable: async () => pc.here, workspaceMissing: async () => pc.gone }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (name: string, args: Record<string, string>) => {
  pc.calls.push([name, args]);
  const path = `C:/home/UNICREW/${args.name}${pc.taken ? "-" + (pc.taken + 1) : ""}`;
  if (name === "plan_project_folder") { if (pc.fail === "plan") throw "PROJECT_PATH"; return path; }
  if (name !== "create_project_folder") return null;
  if (pc.fail === "create") { pc.fail = ""; pc.taken++; throw "PROJECT_CHANGED"; }
  return args.path;
} }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: async (text: string) => { pc.asked.push(text); return pc.yes; } }));

const office = (workspace: string): Office => buildOffice({ name: "会話", workspace, template: OFFICE_TEMPLATES[0] });
let host: HTMLDivElement;
let root: Root;
const create = vi.fn<(office: Office, name?: string) => void>();
const wait = (ms = 20) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const draw = async (props: Partial<React.ComponentProps<typeof OfficeSetup>> = {}) => {
  await act(async () => root.render(<OfficeSetup canCancel onCreate={create} onCancel={() => {}} {...props} />));
  await wait();
};
const write = (el: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const name = () => host.querySelector<HTMLInputElement>("label input[autofocus], label input:not([type])")!;
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;
const start = async () => { await act(async () => button("会話を始める").click()); await wait(); };
const planned = () => host.querySelector("[data-planned-folder] bdi")?.textContent;
const project = () => host.querySelector<HTMLSelectElement>("[data-setup-project]")!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  Object.assign(pc, { calls: [], taken: 0, fail: "", pick: null, here: true, gone: false, asked: [], yes: true });
  __resetStoreForTest();
  create.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("名前だけで始められる。作る場所を先に見せ、押すまで何も作らない", async () => {
  await draw();
  expect(button("会話を始める").disabled).toBe(true);
  await write(name(), "家計簿");
  await wait(300);
  expect(planned()).toBe("C:/home/UNICREW/家計簿");
  expect(pc.calls.map(([n]) => n)).toEqual(["plan_project_folder"]);
  await start();
  expect(pc.calls.at(-1)).toEqual(["create_project_folder", { name: "家計簿", path: "C:/home/UNICREW/家計簿" }]);
  expect(create).toHaveBeenCalledOnce();
  expect(create.mock.calls[0]).toMatchObject([{ name: "家計簿", workspace: "C:/home/UNICREW/家計簿", autoLevel: "ask" }, "家計簿"]);
});

it("見せた後に同じ名前のフォルダができたら、作らずに新しい場所を見せる", async () => {
  await draw();
  await write(name(), "本");
  await wait(300);
  pc.fail = "create";
  await start();
  expect(create).not.toHaveBeenCalled();
  await wait(300);
  expect(planned()).toBe("C:/home/UNICREW/本-2");
  await start();
  expect(create.mock.calls[0][0].workspace).toBe("C:/home/UNICREW/本-2");
});

it("名前を打ち替えている間は、前の名前の場所に作らない。用意できないときはフォルダを選んで始められる", async () => {
  await draw();
  await write(name(), "本");
  await wait(300);
  await write(name(), "本棚");
  expect(planned()).toBeUndefined();
  expect(button("会話を始める").disabled).toBe(true);
  pc.fail = "plan";
  await wait(300);
  expect(host.querySelector("[role=alert]")!.textContent).toContain("フォルダを選ぶ");
  pc.pick = "D:/one";
  await act(async () => button("フォルダを選ぶ").click());
  await wait();
  await start();
  expect(create.mock.calls[0]).toMatchObject([{ name: "本棚", workspace: "D:/one" }, "本棚"]);
  expect(pc.calls.some(([n]) => n === "create_project_folder")).toBe(false);
});

it("同じ名前のフォルダに前の許可の設定が残っていても、見せて確かめてからでないと始めない", async () => {
  localStorage.setItem(projectStartKey("C:/home/UNICREW/本")!, '{"permission":"fullAuto"}');
  pc.yes = false;
  await draw();
  await write(name(), "本");
  await wait(300);
  expect(host.textContent).toContain("完全自動");
  await start();
  expect(pc.asked).toHaveLength(1);
  expect(create).not.toHaveBeenCalled();
  expect(pc.calls.some(([n]) => n === "create_project_folder")).toBe(false);
});

it("いまのプロジェクトが選ばれていて、名前は会話の名前になる。別のプロジェクトや新しいプロジェクトに替えられる", async () => {
  nameProject("D:/two", "二つ目");
  await draw({ offices: [office("D:/one"), office("D:/two")], folder: "D:/one" });
  expect(project().selectedOptions[0].textContent).toBe("one");
  await write(project(), "folder:d:/two");
  await write(name(), "相談");
  await start();
  expect(create.mock.calls[0]).toMatchObject([{ name: "相談", workspace: "D:/two" }, undefined]);
  await write(project(), "");
  await wait(300);
  expect(planned()).toBe("C:/home/UNICREW/相談");
});

it("もう登録してあるフォルダを選んだら、二重に作らず、そのプロジェクトの会話になると知らせる", async () => {
  nameProject("D:/two", "二つ目");
  await draw({ offices: [office("D:/two")] });
  expect(project().value).toBe("");
  await write(name(), "別名");
  pc.pick = "d:\\TWO";
  await act(async () => button("フォルダを選ぶ").click());
  await wait();
  expect(host.querySelector("[data-joined-project]")!.textContent).toContain("二つ目");
  expect(project().value).toBe("folder:d:/two");
  await start();
  expect(create.mock.calls[0][1]).toBeUndefined();
});

it("選んだプロジェクトのフォルダが無くなっていたら始めない。共有フォルダは調べずに始める", async () => {
  pc.gone = true;
  await draw({ offices: [office("D:/one"), office("\\\\server\\share\\x")], folder: "D:/one" });
  await start();
  expect(create).not.toHaveBeenCalled();
  expect(host.querySelector("[role=alert]")).not.toBeNull();
  await write(project(), [...project().options].find((o) => o.textContent === "x")!.value);
  await start();
  expect(create).toHaveBeenCalledOnce();
});

it("候補に出さない場所（つないだドライブやリンクの先）のプロジェクトも、無くなったと言い切れなければ始められる", async () => {
  pc.here = false;
  await draw({ offices: [office("Z:/shared")], folder: "Z:/shared" });
  await start();
  expect(create).toHaveBeenCalledOnce();
});

it("使えない名前は、始める前に知らせる。一覧から外した場所は、前の名前と戻し方を知らせる", async () => {
  saveOffices([office("D:/one")]);
  expect(changeRegistration(loadOffices(), groupProjects(loadOffices())[0], false)).toEqual([]);
  nameProject("D:/one", "一つ目");
  await draw({ offices: [office("D:/two")] });
  pc.pick = "D:/one";
  await act(async () => button("フォルダを選ぶ").click());
  await wait();
  expect(host.querySelector("[data-removed-project]")!.textContent).toContain("一つ目");
  await write(name(), "[[完了]]");
  expect(host.querySelector("[role=alert]")!.textContent).toContain("使えません");
  expect(button("会話を始める").disabled).toBe(true);
  await write(name(), "新しい名前");
  await start();
  expect(create.mock.calls[0][1]).toBe("新しい名前");
});

it("候補から選んだフォルダは、始める直前にも候補の決まりで確かめる", async () => {
  await draw();
  await act(async () => { host.querySelector<HTMLDetailsElement>("[data-recent]")!.open = true; });
  await act(async () => host.querySelector<HTMLButtonElement>("[data-find-folders]")!.click());
  await wait();
  await act(async () => host.querySelector<HTMLButtonElement>("[data-found-folder] button")!.click());
  await wait();
  expect(host.querySelector("[data-selected-folder]")!.textContent).toBe("D:/recent");
  pc.here = false;
  await start();
  expect(create).not.toHaveBeenCalled();
  pc.here = true;
  await start();
  expect(create).toHaveBeenCalledOnce();
});

it("一覧の窓は、無くなったと言い切れる場所にだけ「見つかりません」と出す", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const show = async () => {
    await act(async () => root.render(<ProjectsDialog offices={[office("D:/one")]} close={() => {}} onNew={() => true}
      actions={{ remove: async () => undefined, cannotMove: () => undefined, move: async () => undefined, restore: () => true }} />));
    await wait();
    return document.querySelector("[data-missing-folder]");
  };
  pc.here = false;
  expect(await show()).toBeNull();
  await act(async () => root.render(null));
  pc.gone = true;
  expect(await show()).not.toBeNull();
});
