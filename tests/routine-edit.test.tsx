import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RoutinesModal } from "@/components/RoutinesModal";
import { setLocale } from "@/lib/i18n";
import { saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { targetOf } from "@/lib/routine-target";
import { loadRoutines, markFired, saveRoutines, shouldFire, STORAGE_KEY_V2, todayStamp, type Routine } from "@/lib/routines";

const ask = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", () => ({ isTauri: () => true, checkModules: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: ask }));
vi.mock("@/lib/toast", () => ({ showToast: toast }));

const office = { ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/job", now: 1 }), id: "job",
  worktree: { branch: "unicrew/job/routine", root: "D:/job", source: "D:/src" } };
const morning: Routine = { id: "morning", label: "朝の報告", prompt: "まとめて", enabled: false, background: true, target: targetOf(office)!,
  createdAt: new Date(2026, 11, 1).getTime(), schedule: { type: "daily", hour: 9, minute: 7 } };
const other: Routine = { id: "other", label: "点検", prompt: "見て", enabled: true, createdAt: 1, schedule: { type: "interval", hour: 0, minute: 0, everyHours: 3 } };
const NOW = new Date(2026, 11, 14, 10, 0);

let host: HTMLDivElement;
let root: Root;
const form = () => host.querySelector<HTMLInputElement>("input[type=text]")!;
const prompt = () => host.querySelector<HTMLTextAreaElement>("textarea")!;
const button = (name: string, at = 0) => [...host.querySelectorAll("button")].filter((b) => b.textContent?.trim() === name || b.title === name)[at];
const click = (node: HTMLElement) => act(async () => { node.click(); });
const type = (node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value")!.set!.call(node, value);
  node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const select = (label: string) => host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
const minute = () => [...host.querySelectorAll("select")].find((s) => s.options.length < 14 && [...s.options].some((o) => o.value === "55"))!;
/** ほかの窓で保存したことにする。 */
const elsewhere = (next: Routine[]) => act(async () => {
  expect(saveRoutines(next)).toBe(true);
  window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY_V2 }));
});
const silently = (next: Routine[]) => localStorage.setItem(STORAGE_KEY_V2, JSON.stringify(next.map((r) => r.target ? { ...r, schedule: { type: "fixed", plan: r.schedule } } : r)));
const full = () => {
  const save = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === STORAGE_KEY_V2) throw new DOMException("full", "QuotaExceededError");
    save.call(this, key, value);
  });
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  ask.mockReset().mockResolvedValue(true);
  toast.mockReset();
  expect(saveOffices([office])).toBe(true);
  expect(saveRoutines([morning, other])).toBe(true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<RoutinesModal open conversationId={office.id} createWorkspace={vi.fn()} stopWorkflow={() => false} onClose={() => {}} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("端末の時刻で一度だけの日時を設定し、過ぎた時刻を選ぶと追加できない", async () => {
  await type(form(), "一回限り");
  await type(prompt(), "報告を見せて");
  await type(select("いつ"), "once");
  const date = host.querySelector<HTMLInputElement>("input[type=date]")!;
  await type(date, "2026-12-14");
  expect(button("ルーティーンを追加").disabled).toBe(true);
  await type(date, "2026-12-15");
  await click(button("ルーティーンを追加"));
  expect(loadRoutines()[0].schedule).toMatchObject({ type:"once", date:"2026-12-15", hour:9, minute:0 });
  expect(host.textContent).toContain("2026-12-15");
  await click(button("直す"));
  expect(host.querySelector<HTMLInputElement>("input[type=date]")!.value).toBe("2026-12-15");
});

it("直すを押すと今の内容が入り、その1件だけが変わる。id・作った日・一時停止・裏で動かす・送り先は保つ", async () => {
  await click(button("直す"));
  expect(ask).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(form());
  expect([form().value, prompt().value, minute().value]).toEqual(["朝の報告", "まとめて", "07"]);
  // 見本・送り先の選択・専用の会話は出さず、送り先は文字で見せる
  expect(button("朝の報告（平日 9:00）")).toBeUndefined();
  expect([...host.querySelectorAll("select")].some((s) => [...s.options].some((o) => o.value === office.id))).toBe(false);
  expect(host.textContent).not.toContain("この予定専用の会話");
  expect(host.querySelector("[data-routine-target]")?.textContent).toContain("D:/job");
  await type(prompt(), "3行でまとめて");
  await click(button("変更を保存"));
  expect(loadRoutines()).toEqual([{ ...morning, prompt: "3行でまとめて", threadId: "" }, { ...other, threadId: "" }]);
  expect([form().value, prompt().value]).toEqual(["", ""]);
  expect(button("ルーティーンを追加")).toBeDefined();
  expect(button("朝の報告（平日 9:00）")).toBeDefined();
});

it("時刻・型を変えて保存する。今日もう動いた予定は、今日は動かない", async () => {
  await elsewhere(markFired([{ ...morning, enabled: true }, other], "morning", new Date(2026, 11, 14, 9, 7)));
  await click(button("直す"));
  await type(select("いつ"), "weekdays");
  await type([...host.querySelectorAll("select")].find((s) => s.options.length === 24)!, "18");
  await type(minute(), "30");
  expect([...minute().options].map((o) => o.value)).toContain("07");
  await click(button("変更を保存"));
  const [saved] = loadRoutines();
  expect(saved.schedule).toMatchObject({ type: "weekdays", hour: 18, minute: 30, lastFiredDay: todayStamp(NOW) });
  expect(shouldFire(saved, new Date(2026, 11, 14, 18, 31))).toBe(false);
  expect(shouldFire(saved, new Date(2026, 11, 15, 18, 31))).toBe(true);
});

it("書きかけがあれば聞き、やめれば残す。直すのをやめたら空の追加の欄に戻る", async () => {
  await type(prompt(), "書きかけ");
  ask.mockResolvedValueOnce(false);
  await click(button("直す"));
  expect(ask).toHaveBeenCalledWith("書きかけを消して、この予定を直しますか？", { ok: "直す", cancel: "やめる" });
  expect([prompt().value, !!button("変更を保存")]).toEqual(["書きかけ", false]);
  await click(button("直す"));
  expect(prompt().value).toBe("まとめて");
  // 変えていなければ、ほかの予定へはそのまま移れる。変えていたら聞く
  await click(button("直す", 1));
  expect(ask).toHaveBeenCalledTimes(2);
  expect([form().value, select("何時間ごと").value]).toEqual(["点検", "3"]);
  await type(form(), "点検2");
  await click(button("直す"));
  expect(ask).toHaveBeenCalledTimes(3);
  await click(button("やめる"));
  expect([form().value, prompt().value]).toEqual(["", ""]);
  expect(loadRoutines().map((r) => r.label)).toEqual(["朝の報告", "点検"]);
});

it("ほかの窓で変わった予定は上書きせず、一覧だけ新しくする。一時停止や動いた記録は、保存するときの物を使う", async () => {
  await click(button("直す"));
  await type(prompt(), "こちらの文");
  silently([{ ...morning, prompt: "あちらの文" }, other]);
  await click(button("変更を保存"));
  expect(toast).toHaveBeenCalledWith("予定が変わっています。最新の内容を確かめてください。", "error");
  expect(loadRoutines()[0].prompt).toBe("あちらの文");
  expect(host.textContent).toContain("あちらの文");
  expect(prompt().value).toBe("こちらの文");
  silently(markFired([{ ...morning, enabled: true, background: false }, other], "morning", NOW));
  await click(button("変更を保存"));
  expect(loadRoutines()[0]).toMatchObject({ prompt: "こちらの文", enabled: true, background: false, schedule: { lastFiredAt: NOW.getTime() } });
});

it("直している予定がほかの窓で消えたら、打った文と送り先を残して追加の欄に戻る", async () => {
  await click(button("直す"));
  await type(prompt(), "打った文");
  await elsewhere([other]);
  expect(button("変更を保存")).toBeUndefined();
  expect([form().value, prompt().value, minute().value]).toEqual(["朝の報告", "打った文", "07"]);
  await click(button("ルーティーンを追加"));
  const [added, kept] = loadRoutines();
  expect(added).toMatchObject({ prompt: "打った文", target: morning.target });
  expect(added.id).not.toBe("morning");
  expect(kept.id).toBe("other");
});

it("保存に失敗しても打った文が残り、今日動いた記録も外れない", async () => {
  const fired = markFired([{ ...morning, enabled: true }, other], "morning", new Date(2026, 11, 14, 9, 7));
  await elsewhere([{ ...morning, enabled: true }, other]);
  // 動いた記録が書けず、アプリの中でだけ覚えている状態
  let broken = full();
  expect(saveRoutines(fired)).toBe(false);
  broken.mockRestore();
  await click(button("直す"));
  await type(prompt(), "新しい文");
  await type([...host.querySelectorAll("select")].find((s) => s.options.length === 24)!, "08");
  broken = full();
  await click(button("変更を保存"));
  expect(toast).toHaveBeenCalledWith(expect.stringContaining("保存できませんでした"), "error");
  expect([prompt().value, !!button("変更を保存")]).toEqual(["新しい文", true]);
  expect(shouldFire(loadRoutines()[0], NOW)).toBe(false);
  broken.mockRestore();
  await click(button("変更を保存"));
  expect(loadRoutines()[0]).toMatchObject({ prompt: "新しい文", schedule: { hour: 8 } });
  expect(shouldFire(loadRoutines()[0], NOW)).toBe(false);
});

it("送り先が今は使えない予定も、文を直せる", async () => {
  expect(saveOffices([{ ...office, id: "elsewhere" }])).toBe(true);
  await elsewhere([morning, other]);
  await click(button("直す"));
  await type(prompt(), "直した文");
  await click(button("変更を保存"));
  expect(loadRoutines()[0]).toMatchObject({ prompt: "直した文", target: morning.target });
});

it("直している予定を自分で消したら、入力欄も空に戻す。ほかの予定を消しても、打った文は残る", async () => {
  await click(button("直す"));
  await type(prompt(), "打った文");
  await click(button("削除", 1));
  expect(loadRoutines().map((r) => r.id)).toEqual(["morning"]);
  expect(prompt().value).toBe("打った文");
  await click(button("削除"));
  expect(loadRoutines()).toEqual([]);
  expect([form().value, prompt().value]).toEqual(["", ""]);
});

it("行のボタンは、どの予定の物かを読み上げる", () => {
  const names = [...host.querySelectorAll("li button[aria-label], button[aria-label]")].map((b) => b.getAttribute("aria-label")!);
  for (const name of ["直す", "削除"]) for (const of of [morning, other]) expect(names).toContain(name + " · " + of.label);
});

it("消す前に確かめる。やめれば残り、待つ間に変わっていれば消さない", async () => {
  ask.mockResolvedValueOnce(false);
  await click(button("削除"));
  expect(ask).toHaveBeenCalledWith("「朝の報告」を削除しますか？ 指示の文も消えます。実行の履歴は残ります。", { ok: "削除", cancel: "やめる" });
  expect(loadRoutines()).toHaveLength(2);
  ask.mockImplementationOnce(async () => { silently([{ ...morning, prompt: "変えた文" }, other]); return true; });
  await click(button("削除"));
  expect(loadRoutines().map((r) => r.prompt)).toEqual(["変えた文", "見て"]);
  expect(toast).toHaveBeenCalledTimes(1);
  await click(button("削除"));
  expect(loadRoutines().map((r) => r.id)).toEqual(["other"]);
});
