import React, { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiGuardModal } from "@/components/AiGuardModal";
import { RoomOutsideNote } from "@/components/RoomOutsideNote";
import { ChatComposer } from "@/components/office/ChatComposer";
import { saveRoomEnabled } from "@/lib/ai-guard";
import { setLocale } from "@/lib/i18n";

vi.mock("@/lib/ai-guard", async (original) => ({
  ...await original<typeof import("@/lib/ai-guard")>(),
  roomStatus: async () => ({ supported: true, wsl_ok: true, exists: true, ready: true, in_use: false, name: "room", location: null, message: "" }),
  egressOverview: async () => ({ running: true, disabled_reason: null, port: 1, mode: "record", allow: [], hosts: [], recent: [], log_dir: null }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const note = () => host.querySelector<HTMLButtonElement>("[data-room-outside]");
const guardSwitch = () => [...host.querySelectorAll<HTMLInputElement>('label input[type="checkbox"]')]
  .find((box) => box.closest("label")!.textContent!.includes("部屋で動かす"))!;
const draw = (element: React.ReactNode) => act(async () => root.render(element));
const agent = (value: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(value);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "focus").mockImplementation(() => {});
  localStorage.clear();
  setLocale("ja");
  agent("Mozilla/5.0 (Windows NT 10.0)");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("会話の入力欄のそばに、部屋の外で動くことを出す。押すとAIの守りが開き、切り替えたらすぐ変わる", async () => {
  saveRoomEnabled(true);
  const noop = () => {};
  await draw(<>
    <ChatComposer input={createRef()} voice={{ identity: "x", name: "相手", setDraft: noop }} files={null} model={null} sendBlocked send={noop}>
      <textarea />
    </ChatComposer>
    <AiGuardModal open={false} onClose={noop} />
  </>);
  expect(host.querySelector("[data-chat-composer] [data-room-outside]")).not.toBeNull();
  expect(guardSwitch()).toBeUndefined();
  await act(async () => note()!.click());
  expect(guardSwitch().checked).toBe(true);
  await act(async () => guardSwitch().click());
  expect(note()).toBeNull();
  // 部屋の様子が読めるまでは、オンに戻せない
  await vi.waitFor(async () => { await act(async () => {}); expect(guardSwitch().disabled).toBe(false); });
  await act(async () => guardSwitch().click());
  expect(note()).not.toBeNull();
  await act(async () => guardSwitch().closest('[role="dialog"]')!.querySelector<HTMLButtonElement>("header button, button[aria-label]")!.click());
  expect(guardSwitch()).toBeUndefined();
});

it("画面が開く役を持つときは、その画面に任せる", async () => {
  saveRoomEnabled(true);
  const ask = vi.fn();
  await draw(<><RoomOutsideNote /><AiGuardModal open={false} onClose={() => {}} onAsk={ask} /></>);
  await act(async () => note()!.click());
  expect(ask).toHaveBeenCalledOnce();
  expect(guardSwitch()).toBeUndefined();
});

it("オフのときと、部屋を使えない Windows 以外では出さない", async () => {
  await draw(<RoomOutsideNote />);
  expect(note()).toBeNull();
  agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
  saveRoomEnabled(true);
  await draw(<RoomOutsideNote key="mac" />);
  expect(note()).toBeNull();
});
