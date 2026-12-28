// 本人の部屋から届いた登録・許可・組織の制限を、架空の端末で確かめる。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
const ask = vi.hoisted(() => ({ askUser: vi.fn() }));
vi.mock("@/lib/tauri", async (load) => ({ ...(await load<typeof import("@/lib/tauri")>()), isTauri: () => true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));
vi.mock("@/lib/ask-user", () => ask);
const card = vi.hoisted(() => ({ open: false }));
vi.mock("@/lib/office/owner-link", async (load) => ({ ...(await load<typeof import("@/lib/office/owner-link")>()), ownerStatus: () => card }));

import { ApprovedDevices, RelayOwner, RelayPlanLine, useRelayOwner, type RelayOwnerView } from "@/components/DeviceRelayOwner";
import { planOf, planView } from "@/lib/remote/plan-view";
import ja from "@/lib/messages/ja/common.json";
import en from "@/lib/messages/en/common.json";

let host: HTMLDivElement;
let root: Root;
const KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const waitingView: RelayOwnerView = {
  limits: { remote: true, control: false },
  enrollments: [{ key: KEY, device: "ZGV2aWNlLWZpbmdlcnByaW50LXNhbXBsZS0wMDAwMDE", access: "view" }],
};

function Host() {
  const owner = useRelayOwner();
  return <><RelayPlanLine view={owner.view} /><RelayOwner view={owner.view} reload={owner.reload} />
    <ApprovedDevices view={owner.view} ready={owner.status?.connected === true} reload={owner.reload} /></>;
}
/** 門の状態・いまの表示・許可の答えを持つ、Rust の代わり */
function fake(state: { active: boolean; lost?: boolean; view: RelayOwnerView; approve?: (allow: boolean) => boolean; revoke?: () => void }) {
  tauri.invoke.mockImplementation(async (cmd: string, args?: { key: string; allow: boolean; device: string }) => {
    if (cmd === "remote_relay_status") return { active: state.active, connected: state.active && !state.lost };
    if (cmd === "remote_relay_owner_view") return state.view;
    if (cmd === "notify_work_done") return;
    if (cmd === "remote_relay_revoke") {
      state.revoke?.();
      state.view = { ...state.view, devices: state.view.devices?.filter((d) => d.id !== args!.device) };
      return;
    }
    if (cmd === "remote_relay_approve") {
      const ok = state.approve ? state.approve(args!.allow) : true;
      if (ok) state.view = { ...state.view, enrollments: [] };
      return ok;
    }
    throw new Error("知らない命令 " + cmd);
  });
}
const calls = (cmd: string) => tauri.invoke.mock.calls.filter((c) => c[0] === cmd);
async function mount() {
  await act(async () => { root.render(<Host />); });
  await act(async () => { await Promise.resolve(); });
}
async function click(selector: string) {
  await act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click(); });
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  tauri.invoke.mockReset();
  ask.askUser.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("本人の部屋から届いた登録と組織の制限", () => {
  it("共有していないときは、何も読まず何も出さない", async () => {
    fake({ active: false, view: waitingView });
    await mount();
    expect(calls("remote_relay_owner_view")).toHaveLength(0);
    expect(host.querySelector("[data-relay-owner]")).toBeNull();
  });

  it("制限も待っている端末も無ければ、何も出さない", async () => {
    fake({ active: true, view: { limits: { remote: true, control: true }, enrollments: [] } });
    await mount();
    expect(calls("remote_relay_owner_view")).toHaveLength(1);
    expect(host.querySelector("[data-relay-owner]")).toBeNull();
  });

  it("カードを閉じている間に届いた申請は、窓が前にあっても1回だけ知らせる", async () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const Shared = () => { useRelayOwner("share-1"); return null; };
    const told = async (open: boolean) => {
      tauri.invoke.mockClear();
      card.open = open;
      act(() => root.unmount());
      root = createRoot(host);
      await act(async () => { root.render(<Shared />); });
      await act(async () => { await Promise.resolve(); });
      return calls("notify_work_done").map((c) => c[1]);
    };
    fake({ active: true, view: waitingView });
    expect(await told(false)).toEqual([{ title: "UNICREW", body: t("devices.enrollWaiting") }]);
    expect(await told(true)).toEqual([]);
    focus.mockRestore();
  });

  it("組織が止めている範囲と、待っている端末（番号・できること）を出す", async () => {
    fake({ active: true, view: waitingView });
    await mount();
    const text = host.querySelector("[data-relay-owner]")!.textContent!;
    expect(text).toContain(t("devices.rules"));
    expect(text).toContain(t("devices.viewMax"));
    expect(text).toContain(t("devices.enrollTitle"));
    expect(text).toContain("371 049");
    expect(text).toContain(t("devices.view"));
    expect(host.querySelector("[data-relay-limit]")!.getAttribute("data-relay-limit")).toBe("view");
  });

  it("遠隔を止めているときは「共有できません」を出す", async () => {
    fake({ active: true, view: { limits: { remote: false, control: false }, enrollments: [] } });
    await mount();
    expect(host.querySelector("[data-relay-owner]")!.textContent).toContain(t("devices.noShare"));
  });

  it("番号と範囲をカードで示し、許可を1回押すとその申請だけを渡す", async () => {
    const state = { active: true, view: waitingView };
    fake(state);
    await mount();
    const request = host.querySelector("[data-relay-enroll]")!;
    expect(request.textContent).toContain("371 049");
    expect(request.textContent).toContain(t("devices.view"));
    await click("[data-relay-approve]");
    expect(ask.askUser).not.toHaveBeenCalled();
    expect(calls("remote_relay_approve").map((c) => c[1])).toEqual([{ key: KEY, allow: true }]);
    expect(host.querySelector("[data-relay-enroll]")).toBeNull();
    expect(host.querySelector("[data-relay-owner]")!.textContent).toContain(t("devices.viewMax"));
  });

  it("番号が読めない、組織が禁止、操作が許されない場合は許可できない", async () => {
    const entry = waitingView.enrollments[0];
    const view: RelayOwnerView = {
      limits: { remote: true, control: false },
      enrollments: [{ ...entry, device: "invalid" }, { ...entry, key: "other", access: "control" }],
    };
    fake({ active: true, view });
    await mount();
    const buttons = host.querySelectorAll<HTMLButtonElement>("[data-relay-approve]");
    expect([...buttons].map(b => b.disabled)).toEqual([true, true]);
    await act(async () => buttons.forEach(b => b.click()));
    expect(calls("remote_relay_approve")).toHaveLength(0);
    expect(host.innerHTML).not.toContain("invalid");
    act(() => root.unmount());
    root = createRoot(host);
    fake({ active: true, view: { ...waitingView, limits: { remote: false, control: false } } });
    await mount();
    await click("[data-relay-approve]");
    expect(calls("remote_relay_approve")).toHaveLength(0);
  });

  it("断るは確かめずに渡す（登録しない側なので）", async () => {
    fake({ active: true, view: waitingView });
    await mount();
    await click("[data-relay-decline]");
    expect(ask.askUser).not.toHaveBeenCalled();
    expect(calls("remote_relay_approve").map((c) => c[1])).toEqual([{ key: KEY, allow: false }]);
    expect(host.querySelector("[data-relay-enroll]")).toBeNull();
  });

  it("許可する前に取り消されていた登録は、「もうありません」と出す（許可できたように見せない）", async () => {
    fake({ active: true, view: waitingView, approve: () => false });
    await mount();
    await click("[data-relay-approve]");
    expect(host.querySelector("[role=alert]")!.textContent).toBe(t("devices.enrollGone"));
  });
});

describe("許可したスマホを1台ずつ外す", () => {
  const FIRST = waitingView.enrollments[0].device;
  const SECOND = KEY;
  const two: RelayOwnerView = {
    limits: { remote: true, control: true }, enrollments: [],
    devices: [{ id: FIRST, access: "view" }, { id: SECOND, access: "control" }],
  };
  const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("[data-relay-revoke]")];

  it("押したスマホの識別子だけを渡し、読み直した一覧から消える", async () => {
    fake({ active: true, view: two });
    await mount();
    expect(buttons()).toHaveLength(2);
    await click("[data-relay-revoke]");
    expect(calls("remote_relay_revoke").map((c) => c[1])).toEqual([{ device: FIRST }]);
    expect(buttons()).toHaveLength(1);
    expect(host.querySelector("[data-relay-approved]")!.textContent).not.toContain("371 049");
  });

  it("つなぎ直している間は押せない（外したことがスマホに伝わらないため）", async () => {
    fake({ active: true, lost: true, view: two });
    await mount();
    expect(buttons().map((b) => b.disabled)).toEqual([true, true]);
    await click("[data-relay-revoke]");
    expect(calls("remote_relay_revoke")).toHaveLength(0);
  });

  it("外せなかったら、一覧に残して失敗を出す", async () => {
    fake({ active: true, view: two, revoke: () => { throw "CONNECTION_REFUSED"; } });
    await mount();
    await click("[data-relay-revoke]");
    expect(buttons()).toHaveLength(2);
    expect(host.querySelector("[data-relay-approved] [role=alert]")!.textContent).toBe(t("devices.problem"));
  });
});

describe("つないでいる PC の数と区分（設計 10 章の文）", () => {
  const open = { limits: { remote: true, control: true }, enrollments: [] };
  const show = async (plan: unknown) => {
    fake({ active: true, view: { ...open, plan } });
    await mount();
    return host.querySelector("[data-relay-plan]");
  };

  it("値が無い・門が閉じているときは出さない", async () => {
    expect(await show(undefined)).toBeNull();
    fake({ active: false, view: { ...open, plan: { pcs: 1, limit: 3, runner: false, choose: false } } });
    await mount();
    expect(host.querySelector("[data-relay-plan]")).toBeNull();
  });

  it("無料の扱い：「1/3台」と出す（案内は足さない）", async () => {
    const el = (await show({ pcs: 1, limit: 3, runner: false, choose: false }))!;
    expect(el.getAttribute("data-relay-plan")).toBe("ok");
    expect(el.textContent).toBe(t("devices.planCount", { count: 1, limit: 3 }));
    // 日本語の文は、設計の「1/3台」の形
    expect((ja as Record<string, string>)["devices.planCount"]).toBe("つないでいる PC {count}/{limit}台");
    expect((ja as Record<string, string>)["devices.planRunner"]).toBe("RUNner 利用中・PC は20台まで");
  });

  it("RUNner 利用中：「PC は20台まで」と出し、分母を出さない", async () => {
    const el = (await show({ pcs: 5, limit: null, runner: true, choose: false }))!;
    expect(el.getAttribute("data-relay-plan")).toBe("open");
    // 行はこの 2 つだけ（「5/3台」のような分母つきの行を出さない）
    expect([...el.querySelectorAll("p")].map((p) => p.textContent)).toEqual([t("devices.planRunner"), t("devices.planCountOpen", { count: 5 })]);
    expect(planView({ pcs: 5, limit: null, runner: true, choose: false }).lines.map((l) => l.key)).toEqual(["devices.planRunner", "devices.planCountOpen"]);
  });

  it("いっぱいのとき：外す案内を出し、RUNner の話は 1 行だけ添える", async () => {
    const el = (await show({ pcs: 3, limit: 3, runner: false, choose: false }))!;
    expect(el.getAttribute("data-relay-plan")).toBe("full");
    const lines = [...el.querySelectorAll("p")].map((p) => p.textContent);
    expect(lines).toEqual([t("devices.planCount", { count: 3, limit: 3 }), t("devices.planFull", { next: 4 }), t("devices.planFullNote")]);
    expect(el.querySelector("button")).toBeNull();
  });

  it("契約が切れて上限を超えているとき：「使う PC を選んでください」と、消えない・止まらないことを出す", async () => {
    for (const plan of [{ pcs: 5, limit: 3, runner: false, choose: true }, { pcs: 5, limit: 3, runner: false, choose: false }]) {
      const el = (await show(plan))!;
      expect(el.getAttribute("data-relay-plan")).toBe("choose");
      expect(el.textContent).toContain(t("devices.planChoose", { limit: 3 }));
      expect(el.textContent).toContain(t("devices.planChooseNote", { limit: 3 }));
      expect(el.textContent).not.toContain("{");
      act(() => root.unmount());
      root = createRoot(host);
    }
    // 理由（有料の利用が終わった）と、選ぶ場所まで、日本語と英語の両方に書いてあること
    for (const [words, why, place] of [[ja, /有料の利用が終わった.*無料の\{limit\}台/, /「自分のPCにつなぐ」/],
      [en, /paid RUNner access has ended.*free \{limit\} PCs/, /“Connect to your PC”/]] as const) {
      expect((words as Record<string, string>)["devices.planChooseNote"]).toMatch(why);
      expect((words as Record<string, string>)["devices.planChoose"]).toMatch(place);
    }
  });

  it("形の違う値・食い違う値は受け取らない（何も出さない）", () => {
    const ok = { pcs: 1, limit: 3, runner: false, choose: false };
    expect(planOf(ok)).toEqual(ok);
    expect(planOf({ pcs: 2, limit: null, runner: true, choose: false })).toBeDefined();
    for (const bad of [
      null, [], "x", 3, {},
      { ...ok, pcs: -1 }, { ...ok, pcs: 1.5 }, { ...ok, pcs: "1" }, { ...ok, pcs: 1001 },
      { ...ok, limit: 0 }, { ...ok, limit: 101 }, { ...ok, limit: "3" }, { pcs: 1, runner: false, choose: false },
      { ...ok, runner: "no" }, { ...ok, choose: 1 },
      // RUNner 利用中なのに上限がある・選び直しになっている／無料の扱いなのに上限が無い
      { ...ok, runner: true }, { pcs: 1, limit: null, runner: true, choose: true }, { ...ok, limit: null },
    ]) {
      expect(planOf(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it("文は日本語と英語の両方にあり、入る値（{count} など）がそろっている", () => {
    const holes = (v: string) => (v.match(/\{[a-z]+\}/g) ?? []).sort().join(",");
    const keys = Object.keys(ja).filter((k) => k.startsWith("devices.plan"));
    expect(keys).toHaveLength(7);
    for (const k of keys) {
      const [j, e] = [(ja as Record<string, string>)[k], (en as Record<string, string>)[k]];
      expect(e, k).toBeTruthy();
      expect(holes(e), k).toBe(holes(j));
    }
    // 画面が使う文は、どの状態でも見つかる
    for (const plan of [{ pcs: 1, limit: 3, runner: false, choose: false }, { pcs: 3, limit: 3, runner: false, choose: false }, { pcs: 5, limit: 3, runner: false, choose: true }, { pcs: 5, limit: null, runner: true, choose: false }]) {
      for (const l of planView(plan).lines) expect(keys).toContain(l.key);
    }
  });
});

it.each([
  ["ZGV2aWNlLWZpbmdlcnByaW50LXNhbXBsZS0wMDAwMDE","371 049"],
  ["1gpSUkfO_GhaziHLmRXBPY_wn1L1B7XqY7cQUoqxEic","000 658"],
  ["CpOrSIKEQ7SQ-N63vI0pECdEREBVO43GMxgpVUNerGw","449 800"],
  ["4wh8j_kFzeidYpZlOPMANMYtSP3qIDV34t2vO29-6Z4","984 207"],
])("表示用の番号を許可待ちと許可済みでそろえる %s",async(device,number)=>{
  const view={...waitingView,enrollments:[{...waitingView.enrollments[0],device}],devices:[{id:device,access:"view" as const}]};
  fake({active:true,view});
  await mount();
  expect(host.querySelector("[data-relay-enroll]")?.textContent).toContain(number);
  expect(host.querySelector("[data-relay-approved]")?.textContent).toContain(number);
  expect(host.innerHTML).not.toContain(device);
});
