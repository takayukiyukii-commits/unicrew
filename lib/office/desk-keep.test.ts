import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DeskSource } from "./desk/source";

const fake = vi.hoisted(() => ({ invoke: vi.fn(), events: new Map<string, (e: { payload: unknown }) => void>() }));
vi.mock("../tauri", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fake.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, cb: (e: { payload: unknown }) => void) => {
  fake.events.set(name, cb);
  return () => fake.events.delete(name);
} }));

type Link = typeof import("./owner-link");
const source = { list: () => [], open: () => undefined, chat: () => undefined, settled: () => true } as unknown as DeskSource;
let pc: { host: string; signed: boolean; remote: string; askOnly: boolean; refuse?: string; scope?: string; asked: string[] };
let link: Link, close: () => void, ready: boolean;
const count = (action: string) => pc.asked.filter((name) => name === action).length;
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const end = (error: string) => fake.events.get("remote-relay://ended")?.({ payload: { scope: link.ownerStatus().share?.id, error } });

/** UNICREW を起動する。前の回の画面の記憶は無く、PC に残した物だけがある。 */
async function start() {
  vi.resetModules();
  fake.events.clear();
  link = await import("./owner-link");
  const unbind = link.bindDesk(() => ready ? source : undefined), stop = link.maintainOwner();
  close = () => { window.dispatchEvent(new Event("pagehide")); stop(); unbind(); };
}
async function restart() {
  close();
  await later(0);
  pc.asked = [];
  await start();
}
async function turnOn() {
  await link.showDevices();
  link.hideDevices();
  expect(await link.shareDesk()).toBe(true);
  expect(link.ownerStatus().share?.desk).toBe(true);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  localStorage.clear();
  ready = true;
  pc = { host: "pc-1", signed: true, remote: "control", askOnly: false, asked: [] };
  fake.invoke.mockImplementation(async (cmd: string, args: { scope?: string; request: { action: string; scope?: string } }) => {
    if (cmd === "remote_relay_status") return { active: !!pc.scope && pc.scope === args.scope, scope: args.scope, revision: 1, connected: true, control: true };
    if (cmd !== "owner_link") return true;
    const { action, scope } = args.request;
    pc.asked.push(action);
    if (action === "info") return { available: true, supported: true, signed: pc.signed, kept: pc.signed, ...(pc.signed && { host: pc.host }) };
    if (action === "poll") return { phase: "paired", host: pc.host, kept: true, grants: [], limits: { remote: pc.remote, askOnly: pc.askOnly, outside: false } };
    if (action === "share") {
      if (pc.refuse) throw new Error(pc.refuse);
      pc.scope = scope;
    }
    if (action === "stop" || action === "signout" || action === "revokeAll") pc.scope = undefined;
    return true;
  });
  await start();
});
afterEach(() => { close(); vi.useRealTimers(); localStorage.clear(); });

it("RUNner とのつながりをオンにした PC は、起動し直すと、何も押さなくても自分でつなぎ直す", async () => {
  await turnOn();
  await restart();
  expect(link.ownerStatus().share).toBeUndefined();
  expect(link.ownerStatus().deskKept).toBe(true);
  await later(5000);
  expect(link.ownerStatus()).toMatchObject({ open: false, share: { desk: true }, relayReady: true });
  expect(count("share")).toBe(1);
  // つながっている間は、始め直さない
  await later(60_000);
  expect(count("share")).toBe(1);
});

it("オンにしていない PC は、起動しても UNIHUB に何も聞かない", async () => {
  await later(600_000);
  expect(pc.asked).toEqual([]);
});

it("本人が止めた・サインアウトした・全部の端末を外した・別の番号でサインインし直したら、つなぎ直さない", async () => {
  for (const off of [() => link.stopSharing(), () => link.disconnect(true), () => link.removeAll(), () => { pc.host = "pc-" + Math.random(); }]) {
    await turnOn();
    await off();
    await restart();
    await later(700_000);
    expect(link.ownerStatus().share).toBeUndefined();
    expect(link.ownerStatus().deskKept).toBe(false);
    expect(count("share")).toBe(0);
  }
});

it("PC の会話を読めるようになるまでは始めない。開いている会話には左右されない", async () => {
  await turnOn();
  ready = false;
  await restart();
  await later(60_000);
  expect(pc.asked).toEqual([]);
  ready = true;
  await later(5000);
  // 会話を開いていない（bindOwner が無い）ままでも、つながる
  expect(link.ownerContext()).toBeUndefined();
  expect(link.ownerStatus().share?.desk).toBe(true);
});

it("断られ続けたら、10秒・30秒・1分・5分・10分と間を空ける。電波が戻ったら、すぐに試す", async () => {
  await turnOn();
  pc.refuse = "CONNECTION_DISABLED";
  await restart();
  const at: number[] = [], from = Date.now();
  for (let i = 0; i < 2000; i++) {
    const before = count("share");
    await later(1000);
    if (count("share") > before) at.push(Math.round((Date.now() - from) / 1000));
  }
  const gaps = at.slice(1).map((time, i) => time - at[i]);
  expect(gaps.slice(0, 5)).toEqual([12, 32, 60, 300, 600]);
  expect(link.ownerStatus().share).toBeUndefined();
  expect(link.ownerStatus()).toMatchObject({ deskKept: true, open: false });
  pc.refuse = undefined;
  window.dispatchEvent(new Event("online"));
  await later(100);
  expect(link.ownerStatus().share?.desk).toBe(true);
});

it("線が切れたら、終わったとは出さずにつなぎ直す。すぐ切れるときは間を空ける。組織の設定で終わったら、理由を出す", async () => {
  await turnOn();
  await later(120_000);
  end("CONNECTION_ENDED");
  expect(link.ownerStatus().share ?? link.ownerStatus().notice).toBeUndefined();
  expect(link.ownerStatus().deskKept).toBe(true);
  await later(4000);
  expect(link.ownerStatus().share?.desk).toBe(true);
  // つながって数秒で切れた
  await later(3000);
  end("CONNECTION_ENDED");
  await later(25_000);
  expect(link.ownerStatus().share).toBeUndefined();
  await later(10_000);
  expect(link.ownerStatus().share?.desk).toBe(true);
  await later(120_000);
  pc.remote = "off";
  end("CONNECTION_POLICY");
  expect(link.ownerStatus().notice).toBeTruthy();
  pc.asked = [];
  await later(600_000);
  expect(count("share")).toBe(0);
  pc.remote = "control";
  await later(1_300_000);
  expect(link.ownerStatus().share?.desk).toBe(true);
});

it("圏外で起動したら、電波が戻るまで待って、自分でつなぎ直す", async () => {
  await turnOn();
  const real = fake.invoke.getMockImplementation()!;
  let away = true;
  fake.invoke.mockImplementation(async (cmd, args) => {
    if (away && cmd === "owner_link" && ["poll", "share"].includes(args.request.action)) throw new Error("CONNECTION_OFFLINE");
    return real(cmd, args);
  });
  await restart();
  await later(120_000);
  expect(link.ownerStatus().share).toBeUndefined();
  expect(link.ownerStatus()).toMatchObject({ deskKept: true, keptOffline: true });
  away = false;
  window.dispatchEvent(new Event("online"));
  await later(100);
  expect(link.ownerStatus()).toMatchObject({ share: { desk: true }, keptOffline: false });
});
