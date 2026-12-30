// サインイン前の「自分の端末をつなぐ」：名前が要ることが画面で分かるか。準備の確かめ（info）に失敗したとき、
// 番号・期限・権限の誤りと取り違えた文を出さないか。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "@/lib/i18n";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/tauri", async (load) => ({ ...(await load<typeof import("@/lib/tauri")>()), isTauri: () => true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@/components/DeviceJobs", () => ({ DeviceJobs: () => null, DeviceJobStatus: () => null, useJobListener: () => {} }));
vi.mock("@/components/DeviceTopic", () => ({ TopicEntry: () => null, TopicNotice: () => null, useTopicListener: () => {} }));
vi.mock("@/components/DevicePreview", () => ({ PageSource: () => null, PageReceiver: () => null, usePageListener: () => {} }));
vi.mock("@/components/TailSharing", () => ({ TailSharing: () => null }));
vi.mock("@/components/GuestBoard", () => ({ GuestBoard: () => null, GuestInvite: () => null, useGuestListener: () => {} }));
vi.mock("@/components/DeviceSignals", () => ({ DeviceSignals: () => null, useSignals: () => false }));
vi.mock("@/components/DeviceWork", () => ({ MoveEntry: () => null, MoveNotice: () => null, useTransferListener: () => false }));

import { DevicesPanel } from "@/components/DevicesPanel";
import { bindDesk, disconnect, hideDevices, ownerStatus, showDevices, signInOwner } from "@/lib/office/owner-link";
import type { DeskSource } from "@/lib/office/desk/source";

let host: HTMLDivElement;
let root: Root;
const info = { available: true, installed: false, supported: true, signed: false };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  tauri.invoke.mockReset();
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  hideDevices();
  localStorage.clear();
  vi.restoreAllMocks();
});

async function open() {
  await act(async () => { root.render(<DevicesPanel />); });
  await act(async () => { await showDevices(); });
}
function typeName(value: string) {
  const input = host.querySelector<HTMLInputElement>("[data-device-name]")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("サインイン前の端末の画面", () => {
  it.each([
    ["ja", "Win32", "Windows の PC"], ["en", "Win32", "Windows PC"],
    ["ja", "MacIntel", "Mac"], ["en", "MacIntel", "Mac"],
    ["ja", "Linux x86_64", "Linux の PC"], ["en", "Linux aarch64", "Linux PC"],
  ] as const)("%s の %s では個人名なしで端末名を提案する", async (language, os, name) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(os);
    setLocale(language);
    tauri.invoke.mockResolvedValue(info);
    await open();
    const field = host.querySelector<HTMLInputElement>("[data-device-name]")!;
    expect(field.value).toBe(name);
    const hint = host.querySelector("[data-device-name-hint]");
    expect(hint?.textContent).toContain(language === "ja" ? "見分けられる" : "tell apart");
    expect(field.getAttribute("aria-describedby")).toBe(hint?.id);
    expect(host.querySelector<HTMLButtonElement>("[type=submit]")!.disabled).toBe(false);
  });

  it("受け付けた名前を画面を閉じてからも使い、書きかけや受付失敗では上書きしない", async () => {
    tauri.invoke.mockImplementation(async (_cmd: string, args: {request?: {action:string; label?:string}}) => {
      if (args?.request?.action === "info") return info;
      if (args?.request?.action === "begin") {
        if (args.request.label !== "自宅のPC") throw new Error("CONNECTION_REFUSED");
        return {host:"example", code:"12345678"};
      }
    });
    await open();
    await act(async () => {
      expect(await signInOwner("自宅のPC",true)).toBe(true);
      await disconnect(true);
      expect(await signInOwner("不受理",true)).toBe(false);
    });
    typeName("書きかけ");
    act(() => root.render(null));
    await open();
    expect(host.querySelector<HTMLInputElement>("[data-device-name]")!.value).toBe("自宅のPC");
    expect(Object.values(localStorage).join(" ")).not.toContain("12345678");
  });

  it("名前が空のあいだは、名前を入れるとサインインできることをボタンの近くに出し、入れたら消す", async () => {
    tauri.invoke.mockImplementation(async (cmd: string, args: { request: { action: string } }) =>
      cmd === "owner_link" && args.request.action === "info" ? info : undefined);
    await open();
    typeName("");
    const signIn = [...host.querySelectorAll("button")].find((b) => b.textContent === t("devices.signIn"))!;
    const hint = host.querySelector("[data-device-name-needed]");
    expect(signIn.disabled).toBe(true);
    expect(hint?.textContent).toBe(t("devices.labelNeeded"));
    expect(signIn.getAttribute("aria-describedby")).toBe(hint?.id);
    expect(host.querySelector("[role=alert]")).toBeNull();
    typeName("QA-PC");
    expect(signIn.disabled).toBe(false);
    expect(host.querySelector("[data-device-name-needed]")).toBeNull();
    expect(signIn.getAttribute("aria-describedby")).toBeNull();
  });

  it("準備の確かめが断られたら、番号・期限・権限の文ではなく、開き直す場所を伝え、前に確かめた結果を使わない", async () => {
    // 1回目は準備ができている（前に確かめた結果が残る状態を、この試験の中で作る）
    tauri.invoke.mockResolvedValue(info);
    await open();
    expect(ownerStatus().info).toEqual(info);
    act(() => hideDevices());
    // 2回目は断られる
    tauri.invoke.mockReset();
    tauri.invoke.mockRejectedValue("CONNECTION_REFUSED");
    await act(async () => { await showDevices(); });
    const alert = host.querySelector("[role=alert]");
    expect(alert?.textContent).toBe(t("devices.infoFailed"));
    expect(alert?.textContent).not.toBe(t("devices.refused"));
    expect(ownerStatus().info).toBeUndefined();
    // 準備ができていないので、名前を入れてもサインインは押せない（案内の文も出さない）
    expect(host.querySelector("[data-device-name-needed]")).toBeNull();
    typeName("QA-PC");
    const signIn = [...host.querySelectorAll("button")].find((b) => b.textContent === t("devices.signIn"))!;
    expect(signIn.disabled).toBe(true);
  });
});

describe("RUNnerでも同じ会話を使う", () => {
  const KEEP = "unicrew.desk.keep.v1";
  const has = (text: string) => host.textContent!.includes(text);
  const press = (name: string) => act(async () => {
    [...host.querySelectorAll("button")].find((button) => button.textContent!.trim() === name)!.click();
    await new Promise((done) => setTimeout(done, 20));
  });
  let refuse: boolean, unbind: () => void;
  beforeEach(() => {
    setLocale("ja");
    refuse = false;
    // 会話は1つも開いていない（bindOwner が無い）
    unbind = bindDesk(() => ({ list: () => [], settled: () => true }) as unknown as DeskSource);
    let scope: unknown;
    tauri.invoke.mockImplementation(async (cmd: string, args?: { request?: { action: string; scope?: string } }) => {
      if (cmd === "remote_relay_status") return { active: !!scope, scope, revision: 1, connected: true, control: true };
      if (cmd === "remote_relay_owner_view") return { devices: [], enrollments: [], limits: { remote: true, control: true } };
      switch (args?.request?.action) {
        case "info": return { ...info, signed: true, kept: true, host: "pc-1" };
        case "poll": return { phase: "paired", host: "pc-1", kept: true, grants: [], limits: { remote: "control", askOnly: false, outside: false } };
        case "share":
          if (refuse) throw new Error("CONNECTION_DISABLED");
          scope = args.request.scope;
          break;
        case "stop": scope = undefined;
      }
      return true;
    });
  });
  afterEach(async () => { await act(async () => { await disconnect(true); }); unbind(); });

  it("会話を開いていなくても、押すとつながる。止めたら、つなぐボタンに戻る", async () => {
    await open();
    expect(has("起動し直したあとも、自動でつながります")).toBe(true);
    await press("RUNnerでも同じ会話を使う");
    expect(ownerStatus().share?.desk).toBe(true);
    expect(localStorage.getItem(KEEP)).toBe("pc-1");
    await press("共有を止める");
    expect(ownerStatus().share).toBeUndefined();
    expect(localStorage.getItem(KEEP)).toBeNull();
    expect(host.querySelector("[data-desk-offer]")).toBeTruthy();
  });

  it("つながらない間は、つなぎ直していると出す。やめるを押したら、つなぐボタンに戻る", async () => {
    localStorage.setItem(KEEP, "pc-1");
    refuse = true;
    const header = document.body.appendChild(document.createElement("div"));
    await act(async () => { root.render(<DevicesPanel header={header} />); });
    await act(async () => { await showDevices(); });
    expect(header.querySelector("[data-phone-tone]")!.getAttribute("data-phone-tone")).toBe("starting");
    expect(header.textContent).toContain("RUNnerにつなぎ直しています");
    expect(has("RUNnerにつなぎ直しています")).toBe(true);
    expect(host.querySelector("[data-desk-offer]")).toBeNull();
    refuse = false;
    await press("いますぐ試す");
    expect(ownerStatus().share?.desk).toBe(true);
    refuse = true;
    await act(async () => { await disconnect(false); });
    await press("RUNnerで使うのをやめる");
    expect(localStorage.getItem(KEEP)).toBeNull();
    expect(host.querySelector("[data-desk-offer]")).toBeTruthy();
    header.remove();
  });

  it("確かめに一度つながらなかったあとでも、つながったら「共有を止める」とスリープの切り替えが出る", async () => {
    localStorage.setItem(KEEP, "pc-1");
    await open();
    const base = tauri.invoke.getMockImplementation()!, now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 75_000);
    let lost = true;
    tauri.invoke.mockImplementation(async (cmd, args) => {
      if (lost && cmd === "owner_link" && args?.request?.action === "poll") {
        lost = false;
        throw new Error("CONNECTION_OFFLINE");
      }
      return base(cmd, args);
    });
    const stops = () => [...host.querySelectorAll("button")].filter((b) => ["共有を止める", "RUNnerで使うのをやめる"].includes(b.textContent!.trim()));
    await press("いますぐ試す");
    expect(lost).toBe(false);
    expect(stops()).toHaveLength(1);
    clock.mockReturnValue(now + 150_000);
    if (!ownerStatus().share) await press("いますぐ試す");
    expect(ownerStatus()).toMatchObject({ share: { desk: true }, relayReady: true });
    await act(async () => { hideDevices(); });
    await act(async () => { await showDevices(); });
    expect(stops()).toHaveLength(1);
    expect(host.querySelector("[data-share-awake]")).toBeTruthy();
    expect(has(t("devices.keptOffline"))).toBe(false);
  });
});
