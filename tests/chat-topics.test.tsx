import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CrewList } from "@/components/office/CrewChat";
import { OfficeSetup } from "@/components/office/OfficeDialogs";
import { ConversationSettings } from "@/components/ConversationSettings";
import { arrangement, keepReceipt, listKey, positionFor, readFoldedTopics, revise, type ListSettings } from "@/lib/office/conversation-list";
import { emptyRun } from "@/lib/office/engine";
import { emptyTrail } from "@/lib/office/navigation";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { Office } from "@/lib/office/types";
import { setLocale } from "@/lib/i18n";

vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(), isTauri: () => false, tryWriteClipboard: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));

const now = Date.now();
const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/one", now });
const office = (id: string, n: number, workspace = "D:/one"): Office =>
  ({ ...base, id, workspace, name: "会話" + id, createdAt: now - n, updatedAt: now - n });
// a と c は別のプロジェクトで同じ話題。b と d は話題なし。
const offices = [office("b", 0), office("a", 1), office("c", 2, "D:/two"), office("d", 3, "D:/two")];
const topicOf = (id: string) => arrangement(offices.find((o) => o.id === id)!).value.topic;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const switchOffice = vi.fn();
const create = vi.fn<(folder?: string, topic?: string) => boolean>(() => true);

async function draw(current = "b", listSettings: ListSettings = {}, onNew: typeof create | null = create) {
  const noop = () => {};
  const shown = offices.find((o) => o.id === current)!;
  await act(async () => root.render(<CrewList key={current} visible inactive={false} onCollapse={noop} onNew={onNew ?? undefined}
    office={shown} offices={offices} run={emptyRun(shown)} selected={null} runGoals={0} activities={[]} onSelect={noop}
    onSwitchOffice={switchOffice} trail={emptyTrail} onNavigate={noop} listKeys listSettings={listSettings}
    onEditCompany={noop} onEditStaff={noop} onAddStaff={noop} onOpenRun={noop} />));
}
const names = () => [...host.querySelectorAll(".crew-project strong")].map((e) => e.textContent!.replace("会話", ""));
const lines = () => [...host.querySelectorAll(".crew-projects .crew-return, .crew-projects .crew-project strong")].map((e) => e.textContent);
const head = () => host.querySelector<HTMLElement>("[data-topic-head]")!;
const dialog = () => document.querySelector<HTMLDialogElement>("[data-topic-dialog]")!;
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
const write = (el: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const openDialog = () => click(head().parentElement!.querySelector(".crew-arrange"));
const submit = () => click(dialog().querySelector("[type=submit]"));
const undoButton = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "整理を元に戻す");
const rename = async (name: string) => {
  await openDialog();
  await write(dialog().querySelector("[data-topic-name]")!, name);
  await submit();
};
const member = (id: string) => dialog().querySelector<HTMLInputElement>(`[data-topic-member="${id}"]`)!;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  keepReceipt(undefined);
  setLocale("ja");
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  for (const id of ["a", "c"]) revise(arrangement(offices.find((o) => o.id === id)!), { topic: "旅行", tags: ["宿"] });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("設定を変えなくても話題の見出しの下に別プロジェクトの会話も並び、残りとの境に見出しが入る", async () => {
  await draw();
  expect(lines()).toEqual(["旅行· 2", "会話a", "会話c", "会話の一覧", "会話b", "会話d"]);
  expect(head().getAttribute("aria-expanded")).toBe("true");
  // 見出しの下では話題名を繰り返さない。まとめない並びでは行に出す。
  expect(host.querySelector(".crew-project")!.textContent).not.toContain("旅行");
  await draw("b", { chatGrouping: "flat" });
  expect(lines()).toEqual(["会話b", "会話a", "会話c", "会話d"]);
  expect(host.querySelectorAll(".crew-project")[1].textContent).toContain("旅行 · #宿");
});

it("畳むと数字キーもとばす。畳んだ印は残り、今の会話と検索の結果は見える", async () => {
  revise(arrangement(offices[2]), { ...arrangement(offices[2]).value, unread: true });
  await draw();
  expect(head().querySelector("[role=img]")).toBeNull();
  await click(head());
  expect(names()).toEqual(["b", "d"]);
  expect(head().textContent).toBe("旅行· 2");
  expect(head().getAttribute("aria-expanded")).toBe("false");
  expect(head().querySelector("[role=img]")?.getAttribute("aria-label")).toBe("未読");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "2", ctrlKey: true })); });
  expect(switchOffice).toHaveBeenLastCalledWith("d");
  expect(readFoldedTopics()).toEqual(["旅行"]);
  await draw("a");
  expect(names()).toEqual(["a", "b", "d"]);
  await write(host.querySelector<HTMLInputElement>("[type=search]")!, "会話c");
  expect(names()).toContain("c");
  expect(head().hasAttribute("aria-expanded")).toBe(false);
});

it("改名と出し入れを1回で保存し、ほかの整理を残す。元に戻すと全部戻る", async () => {
  revise(arrangement(offices[0]), { unread: true, tags: ["急ぎ"] });
  await draw("d");
  const before = offices.map((o) => arrangement(o).value);
  await openDialog();
  expect([member("a").checked, member("c").checked, member("b").checked]).toEqual([true, true, false]);
  await write(dialog().querySelector("[data-topic-name]")!, "夏の旅");
  await click(member("c"));
  await click(member("b"));
  await submit();
  expect(dialog()).toBeNull();
  expect([topicOf("a"), topicOf("b"), topicOf("c"), topicOf("d")]).toEqual(["夏の旅", "夏の旅", undefined, undefined]);
  expect(arrangement(offices[0]).value).toMatchObject({ unread: true, tags: ["急ぎ"] });
  await click(undoButton());
  expect(offices.map((o) => arrangement(o).value)).toEqual(before);
});

it("同じ名前の話題は1つになると知らせ、開いた後に変わった会話があれば何も保存しない", async () => {
  revise(arrangement(offices[3]), { topic: "Trip" });
  await draw();
  await openDialog();
  const name = dialog().querySelector<HTMLInputElement>("[data-topic-name]")!;
  await write(name, "ＴＲＩＰ");
  expect(dialog().textContent).toContain("もうあります");
  await write(name, "x".repeat(33));
  await submit();
  expect(dialog().querySelector("[role=alert]")).toBeTruthy();
  revise(arrangement(offices[2]), { ...arrangement(offices[2]).value, unread: true });
  await write(name, "別名");
  await submit();
  expect(dialog().querySelector("[role=alert]")!.textContent).toContain("保存できません");
  expect([topicOf("a"), topicOf("c")]).toEqual(["旅行", "旅行"]);
});

it("全部外したら保存を止める。読めない会話は選べない。解くと話題だけが外れる", async () => {
  localStorage.setItem(listKey(offices[3]), "{");
  await draw();
  await openDialog();
  expect(member("d").disabled).toBe(true);
  await click(member("a"));
  await click(member("c"));
  expect(dialog().querySelector<HTMLButtonElement>("[type=submit]")!.disabled).toBe(true);
  expect(dialog().textContent).toContain("会話を1件以上選んでください");
  await click(dialog().querySelector("[data-topic-remove]"));
  expect(arrangement(offices[1]).value).toEqual({ tags: ["宿"] });
  expect(host.querySelector("[data-topic-head]")).toBeNull();
  expect(localStorage.getItem(listKey(offices[3]))).toBe("{");
});

it("話題から新しい会話を始めるとフォルダと話題を渡す。直しかけの間は押せず、始められなければ窓を残す", async () => {
  await draw();
  await openDialog();
  const start = () => dialog().querySelector<HTMLButtonElement>("[data-topic-new]")!;
  const reason = () => document.getElementById(start().getAttribute("aria-describedby") ?? "")?.textContent;
  await click(member("c"));
  expect(start().disabled).toBe(true);
  expect(reason()).toBe("直した内容を先に保存してください。");
  await click(member("c"));
  expect(start().disabled).toBe(false);
  expect(reason()).toBeUndefined();
  create.mockReturnValueOnce(false);
  await click(start());
  expect(dialog().querySelector("[role=alert]")).toBeTruthy();
  await click(start());
  expect(create.mock.calls).toEqual([["D:/one", "旅行"], ["D:/one", "旅行"]]);
  expect(dialog()).toBeNull();
  // 今の会話が作業中の間は、新しい会話を始める手段が渡されない。
  await act(async () => root.render(null));
  await draw("b", {}, null);
  await openDialog();
  expect(start().disabled).toBe(true);
  expect(reason()).toBe("作業や確認が終わってから、新しい会話を開いてください。");
});

it("「あとで表示」の時刻が来た会話は、畳んだ話題でも行と数字キーに戻る。返事をしたら話題の中へ戻る", async () => {
  vi.useFakeTimers({ now });
  const mark = arrangement(offices[2]);
  const later = { ...positionFor("evening", now, {}), until: now + 60_000 };
  revise(mark, { ...mark.value, position: later });
  await draw();
  await click(head());
  expect(names()).toEqual(["b", "d"]);
  // 週末など1日より長く開かなくても、気づける所に残る。
  for (const pass of [75_000, 3 * 86_400_000]) {
    await act(async () => { vi.setSystemTime(Date.now() + pass); vi.advanceTimersByTime(15_000); });
    expect(names()).toEqual(["c", "b", "d"]);
  }
  expect(head().getAttribute("aria-expanded")).toBe("false");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", ctrlKey: true })); });
  expect(switchOffice).toHaveBeenLastCalledWith("c");
  const run = emptyRun(offices[2]);
  run.log.push({ id: "reply", kind: "boss", staffId: null, text: "続き", at: Date.now() });
  localStorage.setItem("unicrew.projects.run.v1.c", JSON.stringify(run));
  await act(async () => { window.dispatchEvent(new Event("unicrew:conversation-list")); });
  expect(names()).toEqual(["b", "d"]);
});

it("整理を元に戻すは、別の未読の会話を開いても10秒の間は使える。中身が変わっていたら戻さない", async () => {
  vi.useFakeTimers({ now });
  revise(arrangement(offices[2]), { ...arrangement(offices[2]).value, unread: true });
  for (const [wait, changed] of [[9_000, false], [9_000, true], [10_000, false]] as const) {
    await draw("b");
    await openDialog();
    await click(dialog().querySelector("[data-topic-remove]"));
    expect([topicOf("a"), topicOf("c")]).toEqual([undefined, undefined]);
    await click([...host.querySelectorAll(".crew-project")].find((e) => e.textContent!.includes("会話c")));
    expect(arrangement(offices[2]).value.unread).toBeUndefined();
    await draw("c");
    if (changed) revise(arrangement(offices[1]), { tags: ["別"] });
    await act(async () => { vi.advanceTimersByTime(wait); });
    if (wait === 10_000) { expect(undoButton()).toBeUndefined(); continue; }
    await click(undoButton());
    expect(undoButton()).toBeUndefined();
    expect([topicOf("a"), topicOf("c")]).toEqual(changed ? [undefined, undefined] : ["旅行", "旅行"]);
    expect(arrangement(offices[2]).value.unread).toBeUndefined();
    for (const o of offices.slice(1, 3)) revise(arrangement(o), { topic: "旅行" });
  }
});

it("畳んだ話題は改名しても畳んだまま。解くと印も外れ、元に戻すと名前と一緒に戻る", async () => {
  await draw();
  await click(head());
  await rename("夏の旅");
  expect(readFoldedTopics()).toEqual(["夏の旅"]);
  expect(head().getAttribute("aria-expanded")).toBe("false");
  await click(undoButton());
  expect(readFoldedTopics()).toEqual(["旅行"]);
  expect(names()).toEqual(["b", "d"]);
  await openDialog();
  await click(dialog().querySelector("[data-topic-remove]"));
  expect(readFoldedTopics()).toEqual([]);
  await click(undoButton());
  expect(readFoldedTopics()).toEqual(["旅行"]);
  expect(head().getAttribute("aria-expanded")).toBe("false");
});

it("開いている話題と1つにしたら開いたまま。元に戻すと、畳んでいた話題だけが畳まれる", async () => {
  revise(arrangement(offices[3]), { topic: "Trip" });
  await draw();
  await click(head());
  await rename("ＴＲＩＰ");
  expect(readFoldedTopics()).toEqual([]);
  expect(names()).toEqual(["a", "c", "d", "b"]);
  await click(undoButton());
  expect(readFoldedTopics()).toEqual(["旅行"]);
  expect(names()).toEqual(["d", "b"]);
});

it("新しい会話の画面は、話題から開いたときだけ入る話題を知らせる", async () => {
  const noop = () => {};
  for (const topic of ["旅行", undefined]) {
    await act(async () => root.render(<OfficeSetup canCancel folder="D:/one" topic={topic} onCreate={noop} onCancel={noop} />));
    expect(host.querySelector("[data-setup-topic]")?.textContent).toBe(topic && "作った会話は、話題「旅行」に入ります。");
  }
});

it("まとめ方は2つだけ。開発版の「話題ごと」を選んでいた人も新しい既定として動く", async () => {
  const change = vi.fn();
  await act(async () => root.render(<ConversationSettings settings={{ chatGrouping: "topic" }} change={change} />));
  const select = host.querySelector<HTMLSelectElement>("[data-testid=setting-chatGrouping]")!;
  expect([...select.options].map((o) => o.value)).toEqual(["project", "flat"]);
  expect(select.value).toBe("project");
  for (const [value, saved] of [["flat", "flat"], ["project", undefined]] as const) {
    await act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(change).toHaveBeenLastCalledWith({ chatGrouping: saved });
  }
});
