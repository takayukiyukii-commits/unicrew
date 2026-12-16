import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LimitWaitBar } from "@/components/office/LimitWaitBar";
import { setLocale } from "@/lib/i18n";
import { emptyRun } from "@/lib/office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { OfficeRun } from "@/lib/office/types";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "確認", workspace: "D:/work", now: 1 });
let host: HTMLDivElement;
let root: Root;
const edit = vi.fn(() => true);
const show = (patch: Partial<OfficeRun>) => {
  const at = Date.now();
  const run: OfficeRun = { ...emptyRun(office), limits: [{ window: "five_hour", at, utilization: 1, resetsAt: at + 3_600_000 }], ...patch };
  return act(async () => root.render(<LimitWaitBar office={office} run={run} auth="subscription" enabled edit={edit} deliver={async () => "changed"} />));
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("次の指示を預けていても、枠が戻る時刻は見せ、予約だけを止めて理由を出す", async () => {
  await show({ pending: ["【利用者から】追加の頼み"] });
  expect(host.querySelector('[role="status"]')!.textContent).toMatch(/利用枠を使い切りました。次の更新予定は.+です。/);
  expect(host.textContent).toContain("「次に渡す指示」が残っているため");
  expect(host.querySelectorAll("button, textarea")).toHaveLength(0);
  // 預けた指示が無くなれば、これまでどおり予約できる
  await show({ pending: [] });
  expect(host.textContent).not.toContain("「次に渡す指示」");
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toContain("送信せずに待つ");
  expect(host.querySelector("details")).not.toBeNull();
});

it("作業中は、これまでどおり出さない", async () => {
  await show({ busy: true, pending: ["【利用者から】追加の頼み"] });
  expect(host.textContent).toBe("");
});
