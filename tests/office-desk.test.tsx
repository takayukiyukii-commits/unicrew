// RUNner から送った指示が、PC でどの画面・どの窓を開いていても会話に入るか。画面（OfficeView）から中継の出入り口まで、本物を通す。
import React, { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __resetStoreForTest, loadOffices, saveActiveOfficeId, saveOffices } from "@/lib/office/store";
import { ownerTarget } from "@/lib/office/owner-view";
import { disconnect, hideDevices, onOwnerChange, ownerStatus, refreshOwner, showDevices, startSharing } from "@/lib/office/owner-link";
import { publishTerminal } from "@/lib/office/terminal-link";
import { chatIdOf, type DoCall, type DeskHead } from "@/lib/remote/desk/contract";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { loadSettings, saveSettings } from "@/lib/storage";
import { setLocale } from "@/lib/i18n";
import type { Office } from "@/lib/office/types";

const seen = vi.hoisted(() => ({
  host: null as null | import("@/lib/office/runner").RunnerHost,
  desk: null as null | { text: string; setText: (text: string) => void },
}));
const events = vi.hoisted(() => new Map<string, Set<(event: { payload: unknown }) => void>>());
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, cb: (event: { payload: unknown }) => void) => {
  if (!events.has(name)) events.set(name, new Set());
  events.get(name)!.add(cb);
  return () => events.get(name)!.delete(cb);
} }));
vi.mock("@/components/office/OfficePanels", async (original) => ({
  ...await original<typeof import("@/components/office/OfficePanels")>(),
  BossDesk: (props: NonNullable<typeof seen.desk>) => { seen.desk = props; return null; },
  OfficeSide: () => null,
}));
vi.mock("@/lib/office/runner", async (original) => {
  const real = await original<typeof import("@/lib/office/runner")>();
  return { ...real, OfficeRunner: class extends real.OfficeRunner {
    constructor(...args: ConstructorParameters<typeof real.OfficeRunner>) { super(...args); seen.host ??= args[0]; }
  } };
});
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
import OfficeView from "@/components/office/OfficeView";
import { showToast } from "@/lib/toast";

const make = (id: string): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "会話" + id, workspace: "D:/one", now: Date.now() }), id, autoLevel: "ask" });
const phone = { device: "A".repeat(43), conn: "line", opened: 1, control: true };
const profile = { phase: "paired", host: "pc", kept: true, grants: [], limits: { remote: "control", askOnly: false, outside: true } };
let calls: { cmd: string; args: Record<string, unknown> }[];
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const invoke = async (cmd: string, args: Record<string, unknown> = {}) => {
  calls.push({ cmd, args });
  if (cmd === "owner_link") {
    const { action } = args.request as { action: string };
    return action === "poll" ? profile : action === "info" ? { available: true, signed: true, kept: true, host: "pc" } : true;
  }
  if (cmd === "remote_relay_status") return { active: true, scope: args.scope, revision: 1, connected: true, control: true };
  return cmd.startsWith("remote_relay_") ? true : null;
};
const emit = (name: string, payload: unknown) => act(async () => {
  for (const cb of events.get(name) ?? []) cb({ payload });
  await new Promise((done) => setTimeout(done, 20));
});
const receive = (data: object) => emit("remote-relay://request", { scope: ownerStatus().share!.id, ...phone, ...data });

/** app/page.tsx と同じく、端末をつなぐ窓を開いている間は「上に窓がある」と伝える。 */
function Screen({ active, blocked }: { active: boolean; blocked: boolean }) {
  const open = useSyncExternalStore(onOwnerChange, () => ownerStatus().open);
  return <OfficeView active={active} settings={loadSettings()} shortcutsBlocked={open || blocked} />;
}
const draw = (active = true, blocked = false) => act(async () => {
  root.render(<Screen active={active} blocked={blocked} />);
  await new Promise((done) => setTimeout(done, 10));
});
const sent = () => calls.filter(({ cmd }) => cmd === "remote_relay_desk_send").map(({ args }) => args.msg as { t: string; id?: string; ok?: boolean; why?: string; sub?: string; state?: { head: unknown } });
const answers = () => calls.filter(({ cmd }) => cmd === "remote_relay_reply").map(({ args }) => (args.reply as { ok: boolean }).ok);
let next = 0;
/** 端末からの操作を1つ送り、受け付けたか・断った理由を返す。 */
async function act1(call: DoCall) {
  const id = `51000000-0000-4000-8000-${String(++next).padStart(12, "0")}`, before = answers().length;
  await receive({ ticket: "ticket-" + next, request: { action: "do", id, call } });
  await vi.waitFor(() => expect(answers().length).toBe(before + 1));
  return { id, ok: answers().at(-1)!, why: sent().find((msg) => msg.t === "reply" && msg.id === id)?.why };
}
const desk = () => (sent().filter((msg) => msg.t === "push" && msg.sub === "1" && msg.state).at(-1)!.state as { head: DeskHead }).head;
const start = (text: string) => act1({ op: "chat.start", args: { project: desk().start.project, text } });
const opened = () => seen.host!.getRun()!.officeId;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  (window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = { invoke, transformCallback: () => 0 };
  calls = [];
  seen.host = null;
  localStorage.clear();
  __resetStoreForTest();
  setLocale("ja");
  saveSettings({ ...loadSettings(), authMode: "subscription" });
  expect(saveOffices([make("a")])).toBe(true);
  saveActiveOfficeId("a");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await draw();
  await act(async () => { await refreshOwner(true); });
  await act(async () => { expect(await startSharing(ownerTarget(loadOffices()[0]), false, undefined, false, undefined, false, true)).toBe(true); });
  await receive({ msg: { t: "watch", on: [{ sub: "1", ch: "desk" }] } });
  // 端末の番号を確かめる窓が、PC の前に開く
  expect(ownerStatus()).toMatchObject({ open: true, deskAsk: { code: "000 000" } });
  await act(async () => { ownerStatus().deskAsk!.answer(true); await new Promise((done) => setTimeout(done, 20)); });
});
afterEach(async () => {
  await act(async () => { await disconnect(true); root.unmount(); });
  host.remove();
  delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__;
  vi.unstubAllGlobals();
});

it("許可すると窓は自分で閉じ、つながったことを知らせる", () => {
  expect(ownerStatus().open).toBe(false);
  expect(showToast).toHaveBeenCalledWith("RUNnerとつながりました");
});

const later = (step: () => unknown) => async () => { await act(async () => { hideDevices(); await step(); }); };
const states: [string, () => Promise<unknown>][] = [
  ["端末を許可した直後", async () => {}],
  ["端末をつなぐ窓を開いたまま", later(showDevices)],
  ["設定などの窓を開いたまま", async () => { await later(() => {})(); await draw(true, true); }],
  ["ターミナルなど、別の画面を表示中", async () => { await later(() => {})(); await draw(false); }],
  ["ターミナルのAIが作業中", later(() => publishTerminal({ pane: 1, kind: "start", instruction: "調べて", at: Date.now() }))],
  ["入力欄に書きかけを残したまま", later(() => seen.desk!.setText("書きかけ"))],
];
it.each(states)("%sでも、端末からの新しい会話が始まり、PC の画面と書きかけは動かさない", async (_, prepare) => {
  await prepare();
  const draft = seen.desk?.text;
  const { id, ok, why } = await start("資料を集めて");
  expect([ok, why]).toEqual([true, undefined]);
  const made = loadOffices().find((office) => office.id === chatIdOf(id))!;
  expect(made).toMatchObject({ workspace: "D:/one", autoLevel: "ask" });
  await vi.waitFor(() => expect(JSON.stringify(calls.filter(({ cmd }) => cmd.startsWith("agent_")))).toContain("資料を集めて"));
  expect(opened()).toBe("a");
  expect(seen.desk?.text).toBe(draft);
});

it.each(states)("%sでも、開いている会話に端末からの指示が入る", async (_, prepare) => {
  await prepare();
  await receive({ msg: { t: "watch", on: [{ sub: "1", ch: "desk" }, { sub: "2", ch: "chat", id: "a", limit: 40 }] } });
  expect(await act1({ op: "chat.send", args: { id: "a", text: "続きをお願い" } })).toMatchObject({ ok: true, why: undefined });
  expect(seen.host!.getRun()!.log.some((line) => line.kind === "boss" && line.text === "続きをお願い")).toBe(true);
});

it("受けられないときは、理由を成否より先に返す", async () => {
  await receive({ msg: { t: "watch", on: [{ sub: "1", ch: "desk" }] } });
  const { id, ok, why } = await act1({ op: "chat.start", args: { project: "no-such-place", text: "資料を集めて" } });
  expect([ok, why]).toEqual([false, "gone"]);
  const order = calls.filter(({ cmd, args }) => cmd === "remote_relay_reply" || (args.msg as { id?: string } | undefined)?.id === id).map(({ cmd }) => cmd);
  expect(order).toEqual(["remote_relay_desk_send", "remote_relay_reply"]);
  expect(loadOffices()).toHaveLength(1);
});
