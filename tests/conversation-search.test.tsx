import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CrewList } from "@/components/office/CrewChat";
import { arrangement, revise } from "@/lib/office/conversation-list";
import { emptyRun } from "@/lib/office/engine";
import { emptyTrail } from "@/lib/office/navigation";
import { RUN_SAVED } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { Office } from "@/lib/office/types";
import { setLocale } from "@/lib/i18n";

vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(), isTauri: () => false, tryWriteClipboard: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));

const now = Date.now();
const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/one", now });
const offices = ["a", "b", "c"].map((id, n): Office => ({ ...base, id, name: "会話" + id, createdAt: now - n, updatedAt: now - n }));
const talk = (office: Office, text: string, at = now) =>
  localStorage.setItem("unicrew.projects.run.v1." + office.id, JSON.stringify({ ...emptyRun(office), log: [{ id: "m" + at, kind: "lead", staffId: null, text, at }] }));
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const switchOffice = vi.fn(() => false);
const draw = (list = offices) => act(async () => root.render(<CrewList visible inactive={false} onCollapse={() => {}}
  office={list[0]} offices={list} run={emptyRun(list[0])} selected={null} runGoals={0} activities={[]} onSelect={() => {}}
  onSwitchOffice={switchOffice} trail={emptyTrail} onNavigate={() => {}} onEditCompany={() => {}} onEditStaff={() => {}} onAddStaff={() => {}} onOpenRun={() => {}} />));
const type = (value: string) => act(async () => {
  const el = host.querySelector<HTMLInputElement>("[type=search]")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const names = () => [...host.querySelectorAll(".crew-project strong")].map((e) => e.textContent);
const body = () => host.querySelector("[data-body-hit]");
const note = () => host.querySelector(".crew-projects > [role=status]")!.textContent;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  localStorage.clear();
  setLocale("ja");
  talk(offices[1], "先月の請求書を作り直しました");
  talk(offices[2], "見積りの話");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("打つ手が止まると、別の会話の本文で当たった行が、当たった所と一緒に出る。押すと会話を開く", async () => {
  await draw();
  await type("請求書");
  expect(names()).toEqual([]);
  expect(note()).toBe("本文を探しています…");
  await wait(200);
  expect(names()).toEqual([]);
  await wait(100);
  expect(names()).toEqual(["会話b"]);
  expect(body()!.textContent).toBe("本文：先月の請求書を作り直しました");
  expect(body()!.querySelector("b")!.textContent).toBe("請求書");
  expect(note()).toBe("");
  await act(async () => host.querySelector<HTMLElement>(".crew-project")!.click());
  expect(switchOffice).toHaveBeenCalledWith("b");
});

it("名前の一致はすぐ出す。1文字では本文を探さない", async () => {
  await draw();
  await type("会話c");
  expect(names()).toEqual(["会話c"]);
  await type("請");
  await wait(1000);
  expect(names()).toEqual([]);
  expect(note()).toBe("見つかりません。会話の名前か、話した言葉で探せます。");
});

it("打ち直すと前の言葉の結果は出ない。消すと元の一覧に戻る", async () => {
  await draw();
  await type("請求書");
  await wait(300);
  expect(names()).toEqual(["会話b"]);
  await type("見積り");
  expect(names()).toEqual([]);
  expect(body()).toBeNull();
  await wait(300);
  expect(names()).toEqual(["会話c"]);
  await type("");
  expect(names()).toEqual(["会話a", "会話b", "会話c"]);
  expect(body()).toBeNull();
  expect(note()).toBe("");
});

it("壊れた記録があってもほかは出し、読めなかった数を知らせる。既読は変えない", async () => {
  localStorage.setItem("unicrew.projects.run.v1.c", "{壊れた");
  revise(arrangement(offices[1]), { unread: true });
  await draw();
  await type("請求書");
  await wait(300);
  expect(names()).toContain("会話b");
  expect(note()).toBe("1件の会話は読めませんでした。");
  expect(arrangement(offices[1]).value.unread).toBe(true);
});

it("しまった会話も本文で出る。探している間に記録が変わったら、その会話だけ読み直す", async () => {
  revise(arrangement(offices[2]), { position: { mode: "archived", at: now } });
  await draw();
  await type("見積り");
  await wait(300);
  expect(names()).toEqual(["会話c"]);
  const read = vi.spyOn(JSON, "parse");
  talk(offices[1], "見積りも直しました", now + 1);
  read.mockClear();
  await act(async () => { window.dispatchEvent(new CustomEvent(RUN_SAVED, { detail: "b" })); });
  // 前の結果は、探し直す間も消さない。
  expect(names()).toContain("会話c");
  const rows = read.mock.calls.length;
  await wait(300);
  expect(read.mock.calls.length - rows).toBe(1);
  read.mockRestore();
  expect(names()).toEqual(expect.arrayContaining(["会話b", "会話c"]));
});
