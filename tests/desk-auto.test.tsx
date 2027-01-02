// 2台目からの自分の端末は、PC で聞かずに RUNner へつなぐ。選ぶのは PC の前の本人で、端末を外したら、また聞く。
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";
import type { DeskSource } from "@/lib/office/desk/source";

type View = { gen: number; limits: { remote: boolean; control: boolean }; devices: { id: string; access: string; online: boolean }[]; enrollments: { key: string; device: string; access: string }[] };
const pc = vi.hoisted(() => ({ scope: "", calls: [] as { cmd: string; args: Record<string, unknown> }[], view: {} as View, events: new Map<string, (e: { payload: unknown }) => void>(), during: undefined as (() => unknown) | undefined, after: undefined as (() => unknown) | undefined }));
vi.mock("@/lib/tauri", async (load) => ({ ...(await load<typeof import("@/lib/tauri")>()), isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, cb: (e: { payload: unknown }) => void) => { pc.events.set(name, cb); return () => {}; } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
  pc.calls.push({ cmd, args });
  if (cmd === "owner_link") {
    const { action, scope } = args.request as { action: string; scope?: string };
    if (action === "share") pc.scope = scope!;
    if (action === "stop" || action === "signout" || action === "revokeAll") pc.scope = "";
    return action === "poll" ? { phase: "paired", host: "pc-1", kept: true, grants: [], limits: { remote: "control", askOnly: false, outside: false } } :
      action === "info" ? { available: true, signed: true, kept: true, host: "pc-1" } : true;
  }
  if (cmd === "remote_relay_status") return { active: !!pc.scope, scope: pc.scope, revision: 1, connected: true, control: true };
  if (cmd === "remote_relay_owner_view") return structuredClone(pc.view);
  if (cmd === "remote_relay_revoke") { pc.view.devices = pc.view.devices.filter(({ id }) => id !== args.device); pc.view.gen++; }
  if (cmd === "remote_relay_approve") {
    // 許可を中継に送っている間に起きること
    const during = pc.during;
    pc.during = undefined;
    await during?.();
    const found = pc.view.enrollments.find(({ key }) => key === args.key);
    if (!found) return false;
    pc.view.enrollments = pc.view.enrollments.filter((item) => item !== found);
    if (args.allow) pc.view.devices.push({ id: found.device, access: found.access, online: true });
    // 許可した直後、一覧を読み直す前に起きること
    const after = pc.after;
    pc.after = undefined;
    after?.();
  }
  return true;
} }));
const told = vi.hoisted(() => ({ notices: [] as { body: string; timeoutMs?: number | null }[] }));
vi.mock("@/lib/notices", async (load) => ({ ...(await load<typeof import("@/lib/notices")>()), notify: (notice: { body: string }) => { told.notices.push(notice); return ""; } }));

import { ApprovedDevices, DeskAuto, DeskRequest, RelayOwner, useRelayOwner } from "@/components/DeviceRelayOwner";
import { PhoneShare } from "@/components/PhoneShare";
import { bindDesk, disconnect, forgetDesk, hideDevices, onOwnerChange, ownerStatus, refreshOwner, removeAll, setDeskAuto, shareDesk, stopSharing } from "@/lib/office/owner-link";
import { useLayoutEffect, useSyncExternalStore } from "react";

const id = (mark: string) => mark.repeat(43).slice(0, 43);
const source: DeskSource = { list: () => [], past: () => [], open: () => null, settings: () => ({ ...loadSettings() }), chat: () => undefined, running: () => 0, settled: () => true,
  blocked: () => undefined, start: () => undefined, resume: () => undefined, assign: () => undefined };
let host: HTMLElement, root: Root, unbind: () => void;
let owner: ReturnType<typeof useRelayOwner>;
function Window() {
  const { share, deskAsk } = useSyncExternalStore(onOwnerChange, ownerStatus, ownerStatus);
  const now = useRelayOwner(share?.relay ? share.id : undefined);
  useLayoutEffect(() => { owner = now; });
  return <>{deskAsk && <DeskRequest key={deskAsk.device + deskAsk.until} ask={deskAsk} gen={now.view?.gen} />}<RelayOwner compact view={now.view} reload={now.reload} />{share && <PhoneShare view={now.view} ready reload={now.reload} />}</>;
}
const settle = () => act(async () => { await owner.reload(); await new Promise((done) => setTimeout(done, 5)); });
/** 端末が、UNIHUB のログインとパスキーで申し込む。 */
async function apply(mark: string, access = "control") {
  pc.view.enrollments.push({ key: "key-" + mark, device: id(mark), access });
  await settle();
}
/** PC の外（RUNner・知らせのメール）から、端末を外す。本体は、まだ許可していない端末でも、外した回数を1つ増やす。 */
function outside(mark: string) {
  pc.view.devices = pc.view.devices.filter((device) => device.id !== id(mark));
  pc.view.enrollments = pc.view.enrollments.filter((item) => item.device !== id(mark));
  pc.view.gen++;
}
const asked = () => !!host.querySelector("[data-relay-enroll]");
const box = () => host.querySelector<HTMLInputElement>("[data-relay-enroll] [data-desk-auto]");
const press = (selector: string) => act(async () => { host.querySelector<HTMLElement>(selector)!.click(); await new Promise((done) => setTimeout(done, 5)); });
const joined = () => pc.view.devices.map((device) => device.id[0]).join("");
const approvals = () => pc.calls.filter(({ cmd }) => cmd === "remote_relay_approve").length;
/** 1台目を、PC の前で許可する。 */
async function first(auto = true) {
  await apply("A");
  expect(asked()).toBe(true);
  expect(box()!.checked).toBe(true);
  if (!auto) await press("[data-relay-enroll] [data-desk-auto]");
  await press("[data-relay-approve]");
  await settle();
  expect(joined()).toBe("A");
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  localStorage.clear();
  setLocale("ja");
  pc.scope = "";
  pc.calls = [];
  pc.during = pc.after = undefined;
  told.notices = [];
  pc.view = { gen: 0, limits: { remote: true, control: true }, devices: [], enrollments: [] };
  unbind = bindDesk(() => source);
  root = createRoot(host = document.body.appendChild(document.createElement("div")));
  await act(async () => { root.render(<Window />); });
  await act(async () => { await refreshOwner(true); expect(await shareDesk()).toBe(true); });
  await settle();
});
afterEach(async () => {
  await act(async () => { await disconnect(true); });
  act(() => root.unmount());
  host.remove();
  unbind();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("1台目は PC で確かめる。そこで選べば、2台目からは聞かずにつなぎ、必ず知らせて、一覧で見分けられる", async () => {
  await first();
  expect(told.notices).toEqual([]);
  await apply("B");
  expect(asked()).toBe(false);
  expect(joined()).toBe("AB");
  // 本人が閉じるまで残る知らせ
  expect(told.notices).toEqual([expect.objectContaining({ body: expect.stringContaining("RUNner につなぎました"), timeoutMs: null })]);
  expect(host.querySelectorAll("[data-desk-joined]")).toHaveLength(1);
  await settle();
  await settle();
  expect(approvals()).toBe(2);
});

it("選ばなければ、2台目も PC で確かめる", async () => {
  await first(false);
  await apply("B");
  expect(asked()).toBe(true);
  expect(joined()).toBe("A");
  expect(ownerStatus().deskAuto).toBe(false);
});

/** 窓を閉じて、開き直す */
async function reopen() {
  await act(async () => { root.render(null); });
  await act(async () => { root.render(<Window />); });
  await settle();
}
async function allow() {
  await press("[data-relay-approve]");
  await settle();
}

it("自分で切った人には、次の許可の画面も切ったまま出す。入れ直すまで、どの端末も PC で確かめる", async () => {
  await first(false);
  for (const mark of ["B", "C"]) {
    await reopen();
    await apply(mark);
    expect(asked()).toBe(true);
    expect(box()!.checked).toBe(false);
    await allow();
  }
  await reopen();
  await apply("D");
  await press("[data-relay-enroll] [data-desk-auto]");
  await allow();
  await reopen();
  await apply("E");
  expect(asked()).toBe(false);
  expect(joined()).toBe("ABCDE");
});

it("端末の一覧で切った人にも、次の許可の画面は切ったまま出す", async () => {
  await first();
  await press("[data-phone-card] [data-desk-auto]");
  await reopen();
  await apply("B");
  expect(box()!.checked).toBe(false);
});

it("端末を外してオフに戻っただけなら、次の許可の画面はオンで出す。先に自分で切っていた人には、切ったまま出す", async () => {
  await first();
  await press("[data-relay-revoke]");
  await settle();
  await reopen();
  await apply("B");
  expect(box()!.checked).toBe(true);
  await allow();
  outside("B");
  await settle();
  expect(ownerStatus().deskAuto).toBe(false);
  await reopen();
  await apply("C");
  expect(box()!.checked).toBe(true);
  await press("[data-relay-enroll] [data-desk-auto]");
  await allow();
  await press("[data-relay-revoke]");
  await settle();
  await reopen();
  await apply("D");
  expect(box()!.checked).toBe(false);
});

it("サインアウトするか、全部の端末を外すと、前に切ったことも忘れる", async () => {
  for (const end of [removeAll, () => disconnect(true)]) {
    await first(false);
    await act(async () => { await end(); });
    pc.view = { ...pc.view, devices: [], gen: pc.view.gen + 1 };
    await act(async () => { await refreshOwner(true); expect(await shareDesk()).toBe(true); });
    await reopen();
  }
  await first();
});

it("つなぐ許可をする前から、聞かずにつなぐことは無い", async () => {
  await apply("A");
  await settle();
  expect(asked()).toBe(true);
  expect(approvals()).toBe(0);
});

it("端末を1台でも外したら、どこから外しても、次の端末は PC で確かめる", async () => {
  await first();
  await apply("B");
  // PC の一覧から外す
  await press("[data-relay-revoke]");
  await settle();
  expect(joined()).toBe("B");
  await apply("C");
  expect(asked()).toBe(true);
  await press("[data-relay-approve]");
  await settle();
  expect(ownerStatus().deskAuto).toBe(true);
  outside("B");
  await apply("B");
  expect(asked()).toBe(true);
  expect(joined()).toBe("C");
  expect(ownerStatus().deskAuto).toBe(false);
});

it.each(["一覧に出てから", "一覧を読み直す前に"])("聞かずにつないだ直後、%s外されても見逃さず、次の端末は PC で確かめる", async (when) => {
  await first();
  if (when === "一覧を読み直す前に") pc.after = () => outside("B");
  await apply("B");
  expect(told.notices).toHaveLength(1);
  if (when === "一覧に出てから") {
    expect(joined()).toBe("AB");
    outside("B");
  } else expect(ownerStatus().deskAuto).toBe(false);   // 次の一覧を待たない。待つ間に、ほかの端末が聞かずにつながるため
  await apply("C");
  expect(asked()).toBe(true);
  expect(joined()).toBe("A");
  expect(ownerStatus().deskAuto).toBe(false);
});

it("PC を閉じている間に申し込まれ、つなぐ前に外した端末も数に入れて、次の端末は PC で確かめる。断っただけなら、設定は変えない", async () => {
  await first();
  await act(async () => { root.render(null); });
  pc.view.enrollments.push({ key: "key-B", device: id("B"), access: "control" });
  outside("B");
  await act(async () => { root.render(<Window />); });
  await apply("B");
  expect(asked()).toBe(true);
  expect(joined()).toBe("A");
  expect(box()!.checked).toBe(true);
  await allow();
  expect([joined(), ownerStatus().deskAuto]).toEqual(["AB", true]);
  // PC の前で断る（組織の制限で、操作の申し込みだけは確認が出る）
  pc.view.limits = { remote: true, control: false };
  await apply("C");
  await press("[data-relay-decline]");
  await settle();
  expect([asked(), ownerStatus().deskAuto]).toEqual([false, true]);
});

it.each([["共有を止めた", () => stopSharing()], ["端末を外した", () => forgetDesk(id("A"))], ["設定を切った", () => setDeskAuto(false)]] as const)("1台をつないでいる間に本人が%sら、待っている次の端末はつながない", async (_, stop) => {
  await first();
  for (const mark of ["B", "C"]) pc.view.enrollments.push({ key: "key-" + mark, device: id(mark), access: "control" });
  pc.during = stop;
  await settle();
  await settle();
  expect(pc.view.enrollments.map(({ key }) => key)).toEqual(["key-C"]);
  expect(approvals()).toBe(2);
});

it("覚えが壊れている・読めない・残せないときは、PC で確かめる", async () => {
  const KEY = "unicrew.desk.auto.v1";
  await first();
  const right = JSON.parse(localStorage.getItem(KEY)!);
  await apply("B");
  expect(joined()).toBe("AB");
  for (const broken of ["{", "null", "[]", JSON.stringify({ ...right, on: "true" }), JSON.stringify({ ...right, gen: "0" })]) {
    localStorage.setItem(KEY, broken);
    await apply("C");
    expect([broken, asked(), joined()]).toEqual([broken, true, "AB"]);
    pc.view.enrollments = [];
  }
  localStorage.setItem(KEY, JSON.stringify(right));
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("blocked"); });
  await apply("C");
  expect([asked(), joined()]).toEqual([true, "AB"]);
  read.mockRestore();
  pc.view.enrollments = [];
  // 本人が切ったことを書けない
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("full"); });
  await act(async () => { setDeskAuto(false); });
  write.mockRestore();
  await apply("C");
  expect([asked(), joined()]).toEqual([true, "AB"]);
});

it("共有を止めて始め直しても続き、サインアウト・全部の端末を外す・別の PC の番号では続かない", async () => {
  await first();
  await act(async () => { await stopSharing(); });
  await act(async () => { await refreshOwner(true); expect(await shareDesk()).toBe(true); });
  await apply("B");
  expect(joined()).toBe("AB");
  for (const end of [removeAll, () => disconnect(true)]) {
    await act(async () => { setDeskAuto(true, pc.view.gen); await end(); });
    expect(localStorage.getItem("unicrew.desk.auto.v1")).toBeNull();
    expect(ownerStatus().deskAuto).toBe(false);
    await act(async () => { await refreshOwner(true); expect(await shareDesk()).toBe(true); });
  }
  localStorage.setItem("unicrew.desk.auto.v1", JSON.stringify({ host: "pc-2", on: true, gen: pc.view.gen, joined: {} }));
  await apply("D");
  expect(asked()).toBe(true);
});

it("組織が止めている範囲は広げない。見るだけの申し込みは、見るだけでつなぐ", async () => {
  await first();
  pc.view.limits = { remote: true, control: false };
  await apply("B");
  expect(joined()).toBe("A");
  expect(asked()).toBe(true);
  pc.view.enrollments = [];
  await apply("C", "view");
  expect(pc.view.devices.at(-1)).toMatchObject({ id: id("C"), access: "view" });
  pc.view.limits = { remote: false, control: false };
  await apply("D", "view");
  expect(joined()).toBe("AC");
});

it("見るだけで許可した端末しか無ければ、操作もする端末は PC で確かめる", async () => {
  await apply("A", "view");
  await press("[data-relay-approve]");
  await settle();
  await apply("B");
  expect(asked()).toBe(true);
  expect(joined()).toBe("A");
  // 見るだけの申し込みは、聞かずにつなぐ
  pc.view.enrollments = [];
  await apply("C", "view");
  expect(asked()).toBe(false);
  expect(joined()).toBe("AC");
  // PC の前で操作を許可したら、次からは操作も聞かずにつなぐ
  await apply("B");
  await press("[data-relay-approve]");
  await settle();
  await apply("D");
  expect(joined()).toBe("ACBD");
});

it("窓を見ていないときは、OS の通知でも知らせる", async () => {
  await first();
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  pc.calls = [];
  await apply("B");
  expect(pc.calls.filter(({ cmd }) => cmd === "notify_work_done").map(({ args }) => args.body)).toEqual([expect.stringContaining("RUNner につなぎました")]);
});

it("あとから、端末の一覧でオン・オフできる", async () => {
  await first(false);
  const sw = () => host.querySelector<HTMLInputElement>("[data-phone-card] [data-desk-auto]")!;
  expect(sw().checked).toBe(false);
  await act(async () => { sw().click(); });
  await apply("B");
  expect(joined()).toBe("AB");
  await act(async () => { sw().click(); });
  await apply("C");
  expect(asked()).toBe(true);
  act(() => hideDevices());
});

/** 前に1つの会話だけで許可した端末が、RUNner を開く。 */
async function visit(mark: string) {
  if (!joined().includes(mark)) pc.view.devices.push({ id: id(mark), access: "control", online: true });
  await settle();
  await knock(mark);
}
/** 一覧の見回りを待たずに、つなぐ。 */
const knock = (mark: string) => act(async () => {
  pc.events.get("remote-relay://request")!({ payload: { scope: ownerStatus().share!.id, conn: "line-" + mark, opened: 1, device: id(mark), control: true, msg: { t: "watch", on: [{ sub: "1", ch: "desk" }] } } });
  await new Promise((done) => setTimeout(done, 20));
});
/** その端末へ送った物の種類。 */
const sent = (mark: string) => pc.calls.filter(({ cmd, args }) => cmd === "remote_relay_desk_send" && args.device === id(mark)).map(({ args }) => (args.msg as { t: string }).t);

it("前に登録した端末を RUNner に許可する画面でも、同じように選べて、切ったら切ったまま出す", async () => {
  const mark = () => host.querySelector<HTMLInputElement>("[data-desk-request] [data-desk-auto]");
  await visit("A");
  expect(mark()!.checked).toBe(true);
  await press("[data-desk-request] .phone-primary");
  await settle();
  expect(mark()).toBeNull();
  await apply("B");
  expect(asked()).toBe(false);
  expect(joined()).toBe("AB");
  // 一覧で切ると、どちらの画面も切ったまま出る
  await press("[data-phone-card] [data-desk-auto]");
  await visit("C");
  expect(mark()!.checked).toBe(false);
  await press("[data-desk-request] .phone-primary");
  await settle();
  expect(ownerStatus().deskAuto).toBe(false);
  await apply("D");
  expect(box()!.checked).toBe(false);
});

it("断ったときと、時間が切れたあとに押したときは、聞かずにつなぐ設定を変えない", async () => {
  await visit("A");
  await press("[data-desk-request] .phone-button:not(.phone-primary)");
  expect([ownerStatus().deskAsk, ownerStatus().deskAuto]).toEqual([undefined, false]);
  expect(localStorage.getItem("unicrew.desk.auto.v1")).toBeNull();
  await visit("B");
  const now = Date.now;
  vi.spyOn(Date, "now").mockImplementation(() => now() + 121_000);
  await press("[data-desk-request] .phone-primary");
  expect(localStorage.getItem("unicrew.desk.auto.v1")).toBeNull();
  expect(localStorage.getItem("unicrew.desk.allowed.v1.pc-1") ?? "").not.toContain(id("B"));
});

it("前に1つの会話だけで許可した端末も、聞かずに RUNner へ見せ、知らせる", async () => {
  await first();
  await visit("B");
  expect(ownerStatus().deskAsk).toBeUndefined();
  // 「PC で許可してください」を返さずに、会話の表を渡し、許可した端末として覚える
  expect(sent("B")).toContain("push");
  expect(sent("B")).not.toContain("access");
  expect(localStorage.getItem("unicrew.desk.allowed.v1.pc-1")).toContain(id("B"));
  expect(told.notices).toHaveLength(1);
});

it("つないだ記録を書けなくなったら、次の見回りを待たずに、前に登録した端末も PC で確かめる", async () => {
  await visit("A");
  for (const mark of ["B", "C"]) pc.view.devices.push({ id: id(mark), access: "control", online: true });
  await settle();
  await press("[data-desk-request] .phone-primary");
  expect(ownerStatus().deskAuto).toBe(true);
  const real = Storage.prototype.setItem;
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "unicrew.desk.auto.v1") throw Error("full");
    real.call(this, key, value);
  });
  await knock("B");
  expect(sent("B")).toContain("push");
  write.mockRestore();
  await knock("C");
  expect(ownerStatus().deskAsk?.device).toBe(id("C"));
  expect(sent("C")).toEqual(["access"]);
});

it("許可の画面の印は、その申し込みだけの物。断った後や、ほかの所で本人が切った後には残らない", async () => {
  const mark = () => host.querySelector<HTMLInputElement>("[data-desk-request] [data-desk-auto]");
  await first(false);
  // 印を入れてから断る
  await apply("B");
  await press("[data-relay-enroll] [data-desk-auto]");
  expect(box()!.checked).toBe(true);
  await press("[data-relay-decline]");
  await settle();
  await apply("C");
  expect(box()!.checked).toBe(false);
  // 2つの画面が出ている。片方で印を入れても、もう片方で切って許可すれば、切ったまま
  await visit("E");
  await press("[data-desk-request] [data-desk-auto]");
  expect([mark()!.checked, box()!.checked]).toEqual([true, false]);
  await allow();
  expect(mark()!.checked).toBe(false);
  await press("[data-desk-request] .phone-primary");
  await settle();
  await apply("D");
  expect(asked()).toBe(true);
  expect(ownerStatus().deskAuto).toBe(false);
});

it("許可を聞いている間は、同じ切り替えを2つ並べない。答えたあとは、一覧に、選んだとおりの切り替えを出す", async () => {
  const marks = () => [...host.querySelectorAll<HTMLInputElement>("[data-desk-auto]")].map((input) => input.checked);
  await first();
  await apply("B");
  expect(marks()).toEqual([true]);
  // 1台外すとオフに戻る。次の申し込みの画面は、前と同じオンで出す
  outside("B");
  await settle();
  expect(marks()).toEqual([false]);
  await apply("C");
  expect(marks()).toEqual([true]);
  await press("[data-relay-decline]");
  await settle();
  expect(marks()).toEqual([false]);
  // 前に登録した端末が RUNner を開いたときに聞く画面でも同じ
  await visit("D");
  expect(marks()).toEqual([true]);
  await press("[data-desk-request] .phone-primary");
  await settle();
  expect(marks()).toEqual([true]);
});

it("2台以上つないでいるときは、どの番号がどの端末かの確かめ方を出す", async () => {
  const how = () => host.querySelector("[data-desk-which]")?.textContent ?? "";
  await first();
  expect(how()).toBe("");
  await apply("B");
  // どちらも「接続中」のときでも見分けられるように、開いたときと閉じたときの両方の変わり方で言う。一覧は数秒おきに読むので、待つことも言う
  expect(how()).toContain("その端末で RUNner を開くか閉じるかして、数秒待ってください。開くと「接続中」、閉じると「未接続」に変わる行が、その端末です。");
  // 案内する言葉は、行に出る言葉と同じ
  const row = () => host.querySelector("[data-relay-approved] .phone-identity")!.textContent;
  expect(row()).toContain("接続中");
  pc.view.devices[0].online = false;
  await settle();
  expect(row()).toContain("未接続");
});

it("許可した端末がまだ無いうちは、「スマホから使えます」と言わない", async () => {
  const heading = () => host.querySelector("[data-phone-state]")!.textContent;
  await act(async () => { pc.events.get("remote-relay://pulse")!({ payload: pc.scope }); await new Promise((done) => setTimeout(done, 5)); });
  expect(heading()).toBe("スマホからつなげます");
  await apply("A");
  expect(asked()).toBe(true);
  expect(heading()).toBe("スマホからつなげます");
  await press("[data-relay-approve]");
  await settle();
  expect(joined()).toBe("A");
  expect(heading()).toBe("スマホから使えます");
});

it("PC の前で許可した端末には、前に聞かずにつないだときの日時を残さない", async () => {
  const noted = () => host.querySelectorAll("[data-desk-joined]").length;
  await first();
  await apply("B");
  expect(noted()).toBe(1);
  // 外してから、許可の画面で許可する
  outside("B");
  await settle();
  await apply("B");
  await allow();
  expect([joined(), noted()]).toEqual(["AB", 0]);
  // 前に登録した端末が RUNner を開いたときに聞く画面でも同じ
  await act(async () => { setDeskAuto(true, pc.view.gen); });
  await apply("C");
  expect(noted()).toBe(1);
  await act(async () => { forgetDesk(id("C")); });
  await knock("C");
  await press("[data-desk-request] .phone-primary");
  await settle();
  expect([joined(), noted()]).toEqual(["ABC", 0]);
});

it("選ぶ所の文は、だれの端末か・知らせること・外すとどうなるかを言う", async () => {
  for (const [locale, words] of [["ja", ["同じUNIHUBアカウント", "パスキー", "知らせます", "外すと、オフ"]], ["en", ["UNIHUB account", "passkey", "tells you", "turns this off"]]] as const) {
    setLocale(locale);
    await act(async () => { root.render(<><DeskAuto checked onChange={() => {}} /><ApprovedDevices ready reload={async () => {}} /></>); });
    for (const word of words) expect(host.textContent).toContain(word);
  }
  await act(async () => { root.render(<Window />); });
});
