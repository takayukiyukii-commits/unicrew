// RUNner の端末を許可する窓は2つある（番号を見て登録する窓と、登録ずみの端末に会話を見せる窓）。
// どちらから許可しても、許可の前に、見える物とできることを全部読めるか。
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";

const owner = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("@/lib/tauri", async (load) => ({ ...(await load<typeof import("@/lib/tauri")>()), isTauri: () => true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@/lib/office/owner-link", async (load) => ({ ...(await load<typeof import("@/lib/office/owner-link")>()),
  ownerStatus: () => owner.state, onOwnerChange: () => () => {}, maintainOwner: () => () => {} }));
vi.mock("@/components/DeviceJobs", () => ({ DeviceJobs: () => null, DeviceJobStatus: () => null, useJobListener: () => {} }));
vi.mock("@/components/DeviceTopic", () => ({ TopicEntry: () => null, TopicNotice: () => null, useTopicListener: () => {} }));
vi.mock("@/components/DevicePreview", () => ({ PageSource: () => null, PageReceiver: () => null, usePageListener: () => {} }));
vi.mock("@/components/TailSharing", () => ({ TailSharing: () => null }));
vi.mock("@/components/GuestBoard", () => ({ GuestBoard: () => null, GuestInvite: () => null, useGuestListener: () => {} }));
vi.mock("@/components/DeviceSignals", () => ({ DeviceSignals: () => null, useSignals: () => false }));
vi.mock("@/components/DeviceWork", () => ({ MoveEntry: () => null, MoveNotice: () => null, useTransferListener: () => false }));

import { DeskAccess, RelayOwner } from "@/components/DeviceRelayOwner";
import { DevicesPanel } from "@/components/DevicesPanel";
import { deskFixture } from "@/lib/office/desk/desk.fixture";
import type { DeskHead } from "@/lib/remote/desk/contract";

let host: HTMLElement, root: Root;
const draw = (node: ReactNode) => act(async () => root.render(node));
const device = "ZGV2aWNlLWZpbmdlcnByaW50LXNhbXBsZS0wMDAwMDE";
/** 番号を見て登録する窓 */
async function enroll(control: boolean, { desk = true, allowed = true } = {}) {
  owner.state = { open: false, share: { id: "share-1", relay: true, ...(desk && { desk }) } };
  await draw(<RelayOwner reload={async () => {}} view={{ limits: { remote: true, control: allowed },
    enrollments: [{ key: "k".repeat(43), device, access: control ? "control" : "view" }] }} />);
  return host.querySelector<HTMLElement>("[data-relay-enroll]")!;
}
/** 登録ずみの端末に、会話を見せる窓 */
async function ask(control: boolean) {
  owner.state = { open: true, deskAsk: { device, code: "371 049", until: Date.now() + 60_000, control, answer: () => {} } };
  await draw(<DevicesPanel />);
  return document.querySelector<HTMLElement>("[data-desk-request]")!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  root = createRoot(host = document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** 端末からできる操作と、許可の文での言い方 */
const SAID: Record<string, [string, string]> = {
  "chat.start": ["新しい会話を始める", "start conversations"],
  "chat.send": ["指示や資料を送る", "send instructions and files"],
  "member.tell": ["指示や資料を送る", "send instructions and files"],
  "queue.drop": ["順番待ちの指示を取り消す", "cancel queued instructions"],
  "chat.stop": ["仕事を止める", "stop work"],
  "chat.answer": ["確認に答える", "answer requests"],
  "chat.agent": ["AIとモデルを替える", "change the AI and model"],
  "chat.place": ["会話を整理する", "organize conversations"],
};

it.each([["ja", 0], ["en", 1]] as const)("どちらの窓でも、見える物と、許可すればできる操作を、許可の前に読める（%s）", async (language, index) => {
  const { desk } = deskFixture();
  const { dos } = desk.table({ ch: "desk" })!.head as DeskHead;
  setLocale(language);
  // 端末からできることが増えたら、ここと許可の文に足す
  expect(Object.keys(SAID).sort()).toEqual([...dos].sort());
  const seen = [["会話すべて", "担当の作業", "作業場所の名前", "つないでいるAIと接続の名前", "契約の残り", "使用量"],
    ["every shared conversation", "the work assigned to agents", "names of your workspaces", "your connected AIs", "names you gave their connections", "what’s left of your plans", "your usage"]][index];
  for (const control of [false, true]) {
    const words = renderToStaticMarkup(<DeskAccess control={control} />);
    for (const window of [enroll, ask]) {
      const card = await window(control), can = card.querySelector("[data-desk-control]")?.textContent;
      expect(card.innerHTML).toContain(words);
      for (const word of seen) expect(card.textContent).toContain(word);
      if (!control) expect(can).toBeUndefined();
      else for (const said of Object.values(SAID)) expect(can).toContain(said[index]);
    }
  }
});

it.each([["RUNner で使わない共有", { desk: false }, false], ["組織が操作を認めていない申請", { allowed: false }, true]] as const)("%sでは、出さない", async (_, given, closed) => {
  setLocale("ja");
  const card = await enroll(true, given);
  expect(card.textContent).not.toContain("使用量");
  expect(card.querySelector("[data-desk-control]")).toBeNull();
  expect(card.querySelector<HTMLButtonElement>("[data-relay-approve]")!.disabled).toBe(closed);
});
