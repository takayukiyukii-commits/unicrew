// 道具の画面の札（追補636）。画面からの頼みを枠の外で聞く・断る・止めるところと、押し間違いとフォーカスの守り。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { AppSessions, McpAppCard } from "@/components/office/McpAppCard";
import { SteadyButton } from "@/components/office/Steady";
import { guardFocus } from "@/lib/mcp-apps/focus";
import { heightsHeld, MOVED_MS, screenOpened } from "@/lib/mcp-apps/steady";
import ja from "@/lib/messages/ja/chat.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const id = "a".repeat(32);
const card = { form: "app", id, server: "graph", tool: "show", workspace: "D:/work" };
let folder = card.workspace;
const text = (key: string, values: Record<string, string | number> = {}) =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll("{" + k + "}", String(v)), (ja as Record<string, string>)[key]);

let host: HTMLElement;
let root: Root;
let reply: (args: { tool: string }) => Promise<unknown>;
const calls = () => vi.mocked(invoke).mock.calls.filter(([c]) => c === "mcp_app_call").map(([, a]) => a as Record<string, unknown>);
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
  folder = card.workspace;
  localStorage.setItem("unicrew.locale", "ja");
  reply = async ({ tool }) => ({ content: [{ type: "text", text: tool }] });
  vi.mocked(invoke).mockImplementation(async (cmd, args) => cmd === "mcp_app_open"
    ? { server: "graph", tool: "show", html: "<p>x</p>", connect: [], resource: [], border: true, input: { n: 1 }, result: { content: [] },
      tools: [{ name: "read", readOnly: true }, { name: "write", readOnly: false }] }
    : cmd === "mcp_app_call" ? reply(args as { tool: string }) : undefined);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function open(app: object = card, insert = vi.fn(() => true)) {
  await act(async () => root.render(<AppSessions.Provider value={{ workspace: () => folder, session: () => ({ wire: "office.s0.wire" }), hold: () => () => {} }}>
    <McpAppCard app={app} place={{ staffId: "s0", insert }} /></AppSessions.Provider>));
  expect(host.querySelector("iframe")).toBeNull();
  await act(async () => host.querySelector("button")!.click());
  await pass(1);
  const frame = host.querySelector("iframe")!;
  const answers = new Map<unknown, { result?: unknown; error?: { message: string } }>();
  frame.contentWindow!.postMessage = ((m: { id: unknown; result?: unknown; error?: { message: string } }) => { answers.set(m.id, m); }) as never;
  const say = (data: object, source: unknown = frame.contentWindow) => act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: { jsonrpc: "2.0", ...data }, source: source as Window }));
    await vi.advanceTimersByTimeAsync(1);
  });
  await say({ id: "i", method: "ui/initialize", params: {} });
  await say({ method: "ui/notifications/initialized" });
  let n = 0;
  const use = async (tool: string, source?: unknown) => { const key = "c" + ++n; await say({ id: key, method: "tools/call", params: { name: tool, arguments: { q: 1 } } }, source); return key; };
  const ask = () => host.querySelector<HTMLElement>("[data-mcp-ask]");
  const press = async (key: string, detail = 1) => {
    const button = [...ask()!.querySelectorAll("button")].find((b) => b.textContent === text(key))!;
    await act(async () => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); await vi.advanceTimersByTimeAsync(1); });
  };
  const status = () => [...host.querySelectorAll("p[role=status]")].at(-1)!.textContent;
  return { frame, answers, say, use, ask, press, status, insert };
}

it("認めるまで道具を使わず、出た直後の一押しは数えない。断ったら送らない", async () => {
  const s = await open();
  const one = await s.use("write");
  expect(s.ask()?.textContent).toContain(text("mcpApp.ask.tool", { server: "graph", tool: "write" }));
  await s.press("mcpApp.yes.tool");
  expect(calls()).toHaveLength(0);
  expect(s.ask()?.textContent).toContain(text("mcpApp.early"));
  // 押し続けている間は、ずっと待たせる。キーを押し続けたときも同じ。
  for (let i = 0; i < 5; i++) {
    await pass(MOVED_MS / 2);
    await s.press("mcpApp.yes.tool", 0);
    expect(calls()).toHaveLength(0);
  }
  await pass(MOVED_MS + 20);
  // 知らせが消えるとボタンが動くので、出したままにする。
  expect(s.ask()?.textContent).toContain(text("mcpApp.early"));
  await s.press("mcpApp.yes.tool");
  expect(calls()).toEqual([expect.objectContaining({ sessionId: "office.s0.wire", id, tool: "write", arguments: { q: 1 }, readOnly: false, asked: true })]);
  expect(s.answers.get(one)).toMatchObject({ result: { content: [{ type: "text", text: "write" }] } });
  const two = await s.use("write");
  await s.press("mcpApp.no");
  expect(s.answers.get(two)?.error?.message).toBe("Declined by the user.");
  expect(calls()).toHaveLength(1);
  expect(s.status()).toBe(text("mcpApp.declined", { tool: "write" }));
});

it("「次から聞かない」の印は、確認が出た直後の一押しでは付かない。見た目だけ外れて中で付いていることも無い", async () => {
  const s = await open();
  const tick = () => act(async () => { s.ask()!.querySelector("input")!.click(); await vi.advanceTimersByTimeAsync(1); });
  const ticked = () => s.ask()!.querySelector("input")!.checked;
  await s.use("read");
  await pass(50);
  await tick();
  expect(ticked()).toBe(false);
  await pass(MOVED_MS + 20);
  await s.press("mcpApp.yes.tool");
  await s.use("read");
  expect(s.ask()).not.toBeNull();
  await pass(50);
  await tick();
  await pass(MOVED_MS + 20);
  await tick();
  expect(ticked()).toBe(true);
  await s.press("mcpApp.yes.tool");
  await s.use("read");
  expect(s.ask()).toBeNull();
});

it("画面が作った別の枠や、ほかの窓からの頼みは聞かない", async () => {
  const s = await open();
  await s.use("write", window);
  await s.use("write", null);
  expect(s.ask()).toBeNull();
});

it("3回続けてやめたら、聞かない約束にした道具も含めて止める", async () => {
  const s = await open();
  await s.use("read");
  await pass(MOVED_MS + 20);
  await act(async () => s.ask()!.querySelector("input")!.click());
  await s.press("mcpApp.yes.tool");
  await s.use("read");
  expect(s.ask()).toBeNull();
  expect(calls().map((c) => c.asked)).toEqual([true, false]);
  for (let i = 0; i < 3; i++) { await s.use("write"); await s.press("mcpApp.no"); }
  expect(s.status()).toBe(text("mcpApp.muted"));
  await s.use("read");
  await s.use("write");
  expect(s.ask()).toBeNull();
  expect(calls()).toHaveLength(2);
});

it("説明が変わった・毎回聞く設定だったときは、理由を出して聞き直す。毎回聞く設定なら「次から聞かない」を出さない", async () => {
  const s = await open();
  for (const [code, note, box] of [["changed", "mcpApp.mayChange", 0], ["confirm", "mcpApp.readOnly", 0]] as const) {
    if (code === "confirm") { await act(async () => root.unmount()); root = createRoot(host); Object.assign(s, await open()); }
    await s.use("read");
    await pass(MOVED_MS + 20);
    await act(async () => s.ask()!.querySelector("input")!.click());
    await s.press("mcpApp.yes.tool");
    reply = async () => { reply = async ({ tool }) => ({ content: [{ type: "text", text: tool }] }); throw code; };
    await s.use("read");
    expect(s.ask()?.textContent).toContain(text("mcpApp.error." + code, { tool: "read" }));
    expect(s.ask()?.textContent).toContain(text(note, { server: "graph" }));
    expect(s.ask()!.querySelectorAll("input")).toHaveLength(box);
    await pass(MOVED_MS + 20);
    await s.press("mcpApp.yes.tool");
    expect(calls().at(-1)).toMatchObject({ readOnly: code === "confirm", asked: true });
    vi.mocked(invoke).mockClear();
  }
});

it("ほかの会話で作られた画面からは、道具を使わせない", async () => {
  const s = await open({ ...card, other: true });
  const one = await s.use("read");
  expect(s.ask()).toBeNull();
  expect(calls()).toHaveLength(0);
  expect(s.answers.get(one)?.error?.message).toBe("This app belongs to another conversation.");
  expect(s.status()).toBe(text("mcpApp.error.owner"));
});

it("答えた後のフォーカスは、押しても何も起きない札そのものへ移す", async () => {
  const s = await open();
  await s.use("write");
  s.ask()!.querySelector("button")!.focus();
  await s.press("mcpApp.no");
  expect((document.activeElement as HTMLElement).dataset.published).toBe("app");
});

it("画面が準備を終えないまま5秒たったら、次の手を伝える", async () => {
  await act(async () => root.render(<McpAppCard app={card} />));
  await act(async () => host.querySelector("button")!.click());
  await pass(1);
  const status = () => [...host.querySelectorAll("p[role=status]")].at(-1)!.textContent;
  expect(status()).toBe(text("mcpApp.starting"));
  await pass(5000);
  expect(status()).toBe(text("mcpApp.silent"));
});

it("確認を待つ間は画面の高さを変えず、答えたら合わせる", async () => {
  const s = await open();
  const height = () => s.frame.style.height;
  await s.say({ method: "ui/notifications/size-changed", params: { height: 400 } });
  expect(height()).toBe("400px");
  await s.use("write");
  expect(heightsHeld()).toBe(true);
  await s.say({ method: "ui/notifications/size-changed", params: { height: 900 } });
  expect(height()).toBe("400px");
  await s.press("mcpApp.no");
  expect(heightsHeld()).toBe(false);
  expect(height()).toBe("900px");
});

it("会話の許可ボタンは、道具の画面が無ければすぐ押せる。開いている間に動いたら、落ち着くまで押せない", async () => {
  // 前の試験で閉じた画面の「閉じたばかり」を抜けてから始める。
  await pass(60_000);
  const done = vi.fn();
  let top = 10;
  const spy = vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ x: 0, y: top }) as DOMRect);
  const press = (detail = 1) => act(async () => { host.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })); });
  await act(async () => root.render(<SteadyButton onPress={done}>許可</SteadyButton>));
  await press();
  expect(done).toHaveBeenCalledTimes(1);
  const close = screenOpened();
  await pass(MOVED_MS + 40);
  top = 50;
  await press();
  expect(done).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain(text("mcpApp.early"));
  await pass(MOVED_MS + 40);
  await press();
  expect(done).toHaveBeenCalledTimes(2);
  // キーで押したときは、動いたかどうかは関係しない。
  top = 90;
  await press(0);
  expect(done).toHaveBeenCalledTimes(3);
  // 閉じた直後に縮んで動いた分も待つ。その後は、ふだんのボタンに戻る。
  top = 10;
  close(); close();
  await press();
  expect(done).toHaveBeenCalledTimes(3);
  await pass(MOVED_MS + 40);
  top = 60;
  await press();
  expect(done).toHaveBeenCalledTimes(4);
  spy.mockRestore();
});

function page() {
  const box = document.body.appendChild(document.createElement("textarea"));
  const make = () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const inner = frame.contentDocument!.body.appendChild(frame.contentDocument!.createElement("iframe")).contentWindow!;
    // 枠への focus() ではなく、中の画面の窓へ直接戻す（枠に当てると、次に奪われたことが分からなくなる）。
    const back = vi.fn(() => frame.focus());
    inner.focus = back;
    const port: { onmessage?: () => void } = {};
    const stop = guardFocus(window, frame);
    const line = (to = port, source: unknown = inner) => {
      const event = new MessageEvent("message", { data: "unicrew-press", source: source as Window });
      Object.defineProperty(event, "ports", { value: [to] });
      window.dispatchEvent(event);
    };
    return { frame, inner, back, port, line, stop };
  };
  return { box, make, ticks: (ms: number) => vi.advanceTimersByTime(ms) };
}

it("画面が勝手に取ったフォーカスは入力欄へ戻し、本人が押した画面からは取らない", () => {
  const { box, make, ticks } = page();
  const a = make(), b = make();
  a.line(); b.line();
  box.focus();
  a.frame.focus(); ticks(50);
  expect(document.activeElement).toBe(box);
  a.port.onmessage!(); a.frame.focus(); ticks(500);
  expect(document.activeElement).toBe(a.frame);
  // 別の画面が横取りしても、押した画面へ戻す。
  a.back.mockClear();
  b.frame.focus(); ticks(50);
  expect(document.activeElement).toBe(a.frame);
  expect(a.back).toHaveBeenCalledTimes(1);
  // 本人が入力欄へ戻ったら、前に押した画面でも取れない。
  box.focus(); a.frame.focus(); ticks(50);
  expect(document.activeElement).toBe(box);
  a.stop(); b.stop();
  a.frame.focus(); ticks(500);
  expect(document.activeElement).toBe(a.frame);
});

it("押しても入力欄のまま移らなかった画面は、続けて打つと「選んだ画面」から外れる", () => {
  const { box, make, ticks } = page();
  const a = make();
  a.line();
  box.focus(); ticks(2000);
  // 画面が押下の既定の動きを止めると、知らせだけが届き、フォーカスは入力欄に残る。focusin は起きない。
  a.port.onmessage!();
  expect(document.activeElement).toBe(box);
  // 打ったことだけが「本人は入力欄にいる」手がかりになる。
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
  a.frame.focus(); ticks(50);
  expect(document.activeElement).toBe(box);
  a.stop();
});

it("1回の Tab で選べる画面は1つだけ。続けて奪った別の画面は認めない", () => {
  const { box, make, ticks } = page();
  const a = make(), b = make();
  box.focus();
  box.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  a.frame.focus(); ticks(50);
  b.frame.focus(); ticks(50);
  expect(document.activeElement).toBe(a.frame);
  a.stop(); b.stop();
});

it("押した知らせの線は、窓ごとに最初の1本だけを使う。枠の外の窓や外側の紙からの線は使わない", () => {
  const { box, make, ticks } = page();
  const a = make();
  const fake = { onmessage: undefined as (() => void) | undefined };
  a.line(fake, window);
  a.line(fake, a.frame.contentWindow);
  expect(fake.onmessage).toBeUndefined();
  a.line();
  a.line(fake);
  expect(fake.onmessage).toBeUndefined();
  expect(a.port.onmessage).toBeTypeOf("function");
  // 知らせが遅れて着き、もう入力欄へ戻してしまっていたときは、画面へ移し直す。
  box.focus(); a.frame.focus(); ticks(50);
  expect(document.activeElement).toBe(box);
  a.port.onmessage!();
  expect(document.activeElement).toBe(a.frame);
  a.stop();
});

it("Tab で入った画面はそのまま使える。ほかの部品が使った Tab や、Tab の後の横取りは認めない", () => {
  const { box, make, ticks } = page();
  const a = make();
  const tab = () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  box.focus(); tab(); a.frame.focus(); ticks(400);
  expect(document.activeElement).toBe(a.frame);
  box.focus();
  box.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
  tab(); a.frame.focus(); ticks(50);
  expect(document.activeElement).toBe(box);
  const next = document.body.appendChild(document.createElement("button"));
  tab(); next.focus(); a.frame.focus(); ticks(50);
  expect(document.activeElement).toBe(next);
  a.stop();
});

it("リンクやファイルを落としても窓ごと移動しない。入力欄への貼り付けは残す", () => {
  const { box, make } = page();
  const a = make();
  const drop = (at: Element) => { const e = new Event("drop", { bubbles: true, cancelable: true }); at.dispatchEvent(e); return e.defaultPrevented; };
  expect([drop(document.body), drop(box)]).toEqual([true, false]);
  a.stop();
  expect(drop(document.body)).toBe(false);
});

it("作ったときと作業フォルダが違う・控えが無い画面は、見るだけにして道具を使わせない", async () => {
  const { workspace, ...old } = card;
  for (const app of [{ ...card, workspace: workspace + "/other" }, old]) {
    const s = await open(app);
    expect(s.status()).toBe(text("mcpApp.error.moved"));
    const one = await s.use("read");
    expect(s.ask()).toBeNull();
    expect(calls()).toHaveLength(0);
    expect(s.answers.get(one)?.error?.message).toBe("The working folder changed after this app was created.");
    await act(async () => root.unmount());
    root = createRoot(host);
  }
  // 作業フォルダを決めていない会話で作った画面は、そのままなら使える
  folder = "";
  const s = await open({ ...card, workspace: "" });
  await s.use("read");
  expect(s.ask()).not.toBeNull();
});

it("確認の返事を待つ間に作業フォルダが変わったら、認めても動かさない", async () => {
  const s = await open();
  await s.use("write");
  folder = "D:/next";
  await pass(MOVED_MS + 20);
  await s.press("mcpApp.yes.tool");
  expect(calls()).toHaveLength(0);
  expect(s.status()).toBe(text("mcpApp.error.moved"));
});
