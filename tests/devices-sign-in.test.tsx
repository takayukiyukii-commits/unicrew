// サインイン前の「自分の端末をつなぐ」：名前が要ることが画面で分かるか。準備の確かめ（info）に失敗したとき、
// 番号・期限・権限の誤りと取り違えた文を出さないか。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";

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
import { hideDevices, ownerStatus, showDevices } from "@/lib/office/owner-link";

let host: HTMLDivElement;
let root: Root;
const info = { available: true, installed: false, supported: true, signed: false };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  tauri.invoke.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  hideDevices();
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
  it("名前が空のあいだは、名前を入れるとサインインできることをボタンの近くに出し、入れたら消す", async () => {
    tauri.invoke.mockImplementation(async (cmd: string, args: { request: { action: string } }) =>
      cmd === "owner_link" && args.request.action === "info" ? info : undefined);
    await open();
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
