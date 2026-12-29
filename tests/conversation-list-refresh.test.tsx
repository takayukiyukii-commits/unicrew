import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationList } from "@/components/office/ConversationList";
import { forgetReadings } from "@/lib/office/conversation-list";
import { emptyRun } from "@/lib/office/engine";
import { officeT } from "@/lib/office/i18n";
import { PROJECT_RUN, RUN_SAVED } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { Office } from "@/lib/office/types";

const now = Date.now();
const chat = (id: string): Office => ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: id, workspace: "D:/one", now }), id });
const offices = ["here", "one", "two"].map(chat);
const write = (o: Office, change: object = {}) =>
  localStorage.setItem(PROJECT_RUN + o.id, JSON.stringify({ ...emptyRun(o), ...change }));
const waiting = (o: Office) => ({ permissions: [{ id: "p", staffId: o.staff[0].id, requestId: "q", at: now, text: "", toolName: "x" }] });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const draw = (list: Office[]) => act(async () => root.render(<ConversationList offices={list} run={emptyRun(offices[0])} settings={{}}
  now={now} current="here" query="" showCurrent noResults={false} keys={false} choose={() => {}} />));
/** 見出しごとの会話の名前 */
const shown = () => {
  const out: Record<string, string[]> = {};
  let head = "";
  for (const el of host.querySelectorAll(".crew-return, [data-row-title]")) {
    if (el.matches("[data-row-title]")) (out[head] ??= []).push(el.textContent!);
    else head = el.textContent!;
  }
  return out;
};
const label = (key: "board.working" | "board.waiting") => officeT(key, "ja");

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  localStorage.setItem("unicrew.locale", "ja");
  forgetReadings([]);
  offices.forEach((o) => write(o));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await draw(offices);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("別の窓の保存と、裏で進んだ会話の保存の知らせで、作業中・確認待ちの印が変わり、終われば消える", async () => {
  const other = () => act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: PROJECT_RUN + "one" })); });
  const here = () => act(async () => { window.dispatchEvent(new CustomEvent(RUN_SAVED, { detail: "two" })); });
  expect(shown()[label("board.working")]).toBeUndefined();
  write(offices[1], { busy: true });
  await other();
  expect(shown()[label("board.working")]).toEqual(["one"]);
  write(offices[2], waiting(offices[2]));
  await here();
  expect(shown()).toMatchObject({ [label("board.waiting")]: ["two"], [label("board.working")]: ["one"] });
  write(offices[1], waiting(offices[1]));
  await other();
  expect(shown()[label("board.waiting")]).toHaveLength(2);
  expect(shown()[label("board.working")]).toBeUndefined();
  write(offices[1]);
  write(offices[2]);
  await other();
  expect(shown()[label("board.waiting")]).toBeUndefined();
  expect(shown()[label("board.working")]).toBeUndefined();
});

it("記録が変わっていない会話は、一覧を作り直しても読み直さない", async () => {
  const parse = vi.spyOn(JSON, "parse");
  const reads = () => parse.mock.calls.filter(([raw]) => typeof raw === "string" && raw.startsWith('{"officeId"')).length;
  await draw(structuredClone(offices));
  expect(reads()).toBe(0);
  write(offices[1], { busy: true });
  await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: PROJECT_RUN + "one" })); });
  expect(reads()).toBe(1);
  parse.mockRestore();
});
