// T3 Code 64fe9a63 packages/client-runtime/src/mcpApps/host.test.ts の手順の確かめ方を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { expect, it, vi } from "vitest";
import { AppRefusal, cleanResult, makeHost, type AppContext, type HostOptions } from "./host";

type Sent = { id?: unknown; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string } };
const context = (width = 400): AppContext => ({ theme: "light", styles: { variables: {} }, displayMode: "inline", availableDisplayModes: ["inline"],
  containerDimensions: { width, maxHeight: 1200 }, platform: "desktop", locale: "ja", timeZone: "Asia/Tokyo", toolInfo: { tool: { name: "show", inputSchema: { type: "object" } } } });
const settle = () => new Promise((r) => setTimeout(r, 0));
function setup(extra: Partial<HostOptions> = {}) {
  const sent: Sent[] = [];
  const options: HostOptions = { version: "1", call: { arguments: { a: 1 }, result: { content: [{ type: "text", text: "ok" }], _meta: { only: "app" } } }, sandbox: {},
    context: () => context(), post: (m) => sent.push(m as Sent), callTool: vi.fn(async () => ({ content: [{ type: "text", text: "done" }, { type: "odd" }] })),
    openLink: vi.fn(async () => {}), sendMessage: vi.fn(async () => {}), resize: vi.fn(), close: vi.fn(), ...extra };
  const host = makeHost(options);
  const say = (body: Record<string, unknown>) => host.receive({ jsonrpc: "2.0", ...body });
  const start = () => { say({ id: 0, method: "ui/initialize", params: {} }); say({ method: "ui/notifications/initialized" }); };
  return { host, options, sent, say, start };
}

it("名乗りの後、画面の準備ができてから入力と結果を1回だけ渡す", () => {
  const s = setup();
  s.say({ method: "ui/notifications/initialized" });
  expect(s.sent).toHaveLength(0);
  s.say({ id: 0, method: "ui/initialize", params: {} });
  expect(s.sent[0].result).toMatchObject({ protocolVersion: "2026-01-26", hostInfo: { name: "unicrew" } });
  // 使わせない口は、できることとして名乗らない。
  for (const key of ["serverResources", "updateModelContext", "downloadFile", "sampling"]) expect(s.sent[0].result?.hostCapabilities).not.toHaveProperty(key);
  s.say({ method: "ui/notifications/initialized" });
  s.say({ method: "ui/notifications/initialized" });
  expect(s.sent.slice(1).map((m) => m.method)).toEqual(["ui/notifications/tool-input", "ui/notifications/tool-result"]);
  expect(s.sent[2].params?._meta).toEqual({ only: "app" });
});

it("知らない口と、準備の前の道具は断る", async () => {
  const s = setup();
  s.say({ id: 1, method: "tools/call", params: { name: "x" } });
  expect(s.sent.at(-1)?.error?.code).toBe(-32002);
  s.start();
  for (const method of ["resources/read", "ui/update-model-context", "ui/download-file", "tools/list", "sampling/createMessage", "constructor"]) {
    s.say({ id: 2, method });
    expect(s.sent.at(-1)?.error?.code, method).toBe(-32601);
  }
  for (const params of [{}, { name: " " }, { name: "x", arguments: [] }, { name: "x", arguments: "1" }]) {
    s.say({ id: 3, method: "tools/call", params });
    expect(s.sent.at(-1)?.error?.code).toBe(-32602);
  }
  s.say({ id: 4, method: "tools/call", params: { name: "x", arguments: { b: 2 } } });
  await settle();
  expect(s.options.callTool).toHaveBeenCalledTimes(1);
  expect(s.options.callTool).toHaveBeenCalledWith("x", { b: 2 });
  expect(s.sent.at(-1)?.result).toEqual({ content: [{ type: "text", text: "done" }] });
});

it("失敗の事情は渡さず、断りの文だけを返す", async () => {
  const s = setup({ callTool: vi.fn().mockRejectedValueOnce(new Error("C:/secret/path")).mockRejectedValueOnce(new AppRefusal("Declined by the user.")) });
  s.start();
  s.say({ id: 1, method: "tools/call", params: { name: "x" } });
  await settle();
  expect(s.sent.at(-1)?.error?.message).toBe("Request failed.");
  s.say({ id: 2, method: "tools/call", params: { name: "x" } });
  await settle();
  expect(s.sent.at(-1)?.error?.message).toBe("Declined by the user.");
});

it("同時に待てるのは16件まで。大きすぎる言葉と形の違う言葉は捨てる", async () => {
  const s = setup({ callTool: vi.fn(() => new Promise<never>(() => {})) });
  s.start();
  for (let id = 10; id < 27; id += 1) s.say({ id, method: "tools/call", params: { name: "x" } });
  await settle();
  expect(s.options.callTool).toHaveBeenCalledTimes(16);
  expect(s.sent.at(-1)).toMatchObject({ id: 26, error: { code: -32000 } });
  const before = s.sent.length;
  s.say({ id: 40, method: "ui/message", params: { role: "user", content: { type: "text", text: "あ".repeat(100_000) } } });
  expect(s.sent.at(-1)).toMatchObject({ id: 40, error: { code: -32600 } });
  for (const bad of [null, "x", [], { method: "ping", id: 1 }, { jsonrpc: "2.0", id: {}, method: 1 }]) s.host.receive(bad);
  expect(s.sent.length).toBe(before + 1);
  expect(s.options.sendMessage).not.toHaveBeenCalled();
});

it("リンクは http と https だけ、伝言は利用者の文だけを通す", async () => {
  const s = setup();
  s.start();
  for (const url of ["javascript:alert(1)", "file:///C:/x", "unicrew://open", "data:text/html,x", 3]) {
    s.say({ id: 1, method: "ui/open-link", params: { url } });
    expect(s.sent.at(-1)?.error?.code).toBe(-32602);
  }
  for (const params of [{ role: "assistant", content: { type: "text", text: "x" } }, { role: "user", content: { type: "image", data: "", mimeType: "" } },
    { role: "user", content: [{ type: "text", text: "x" }, { type: "image" }] }, { role: "user", content: { type: "text", text: "  " } }]) {
    s.say({ id: 2, method: "ui/message", params });
    expect(s.sent.at(-1)?.error?.code).toBe(-32602);
  }
  expect(s.options.openLink).not.toHaveBeenCalled();
  s.say({ id: 3, method: "ui/message", params: { role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] } });
  await settle();
  expect(s.options.sendMessage).toHaveBeenCalledTimes(1);
  expect(s.options.sendMessage).toHaveBeenCalledWith("a\nb");
});

it("高さは決めた幅に収め、変わった項目だけを伝える", () => {
  let width = 400;
  const s = setup({ context: () => context(width) });
  s.start();
  for (const [height, want] of [[5, 80], [90_000, 1200], [300.4, 300]]) {
    s.say({ method: "ui/notifications/size-changed", params: { height } });
    expect(s.options.resize).toHaveBeenLastCalledWith(want);
  }
  s.say({ method: "ui/notifications/size-changed", params: { height: "9" } });
  expect(s.options.resize).toHaveBeenCalledTimes(3);
  const before = s.sent.length;
  s.host.update();
  expect(s.sent).toHaveLength(before);
  width = 500;
  s.host.update();
  expect(s.sent.at(-1)).toMatchObject({ method: "ui/notifications/host-context-changed", params: { containerDimensions: { width: 500 } } });
  expect(Object.keys(s.sent.at(-1)?.params ?? {})).toEqual(["containerDimensions"]);
});

it("閉じた後に届いた言葉と、遅れて終わった道具の結果は捨てる", async () => {
  let finish: (v: { content: unknown[] }) => void = () => {};
  const s = setup({ callTool: () => new Promise((r) => { finish = r; }) });
  s.start();
  s.say({ id: 1, method: "tools/call", params: { name: "x" } });
  s.host.dispose();
  const before = s.sent.length;
  finish({ content: [] });
  await settle();
  s.say({ id: 2, method: "ping" });
  expect(s.sent).toHaveLength(before);
});

it("片付けの返事を待って閉じる。返事が無くても2秒で閉じる", async () => {
  vi.useFakeTimers();
  try {
    const s = setup();
    s.start();
    let ended = false;
    const first = s.host.teardown().then(() => { ended = true; });
    expect(s.sent.at(-1)).toMatchObject({ id: "unicrew-teardown", method: "ui/resource-teardown" });
    s.say({ id: "unicrew-teardown", result: {} });
    await first;
    expect(ended).toBe(true);
    const slow = setup();
    slow.start();
    const wait = slow.host.teardown();
    await vi.advanceTimersByTimeAsync(2000);
    await wait;
  } finally { vi.useRealTimers(); }
});

it("結果は知っている形だけを残す", () => {
  expect(cleanResult({ content: [{ type: "text", text: "a" }, { type: "text" }, { type: "resource", resource: { uri: "ui://x", text: "" } }, { type: "toString" }, 3], structuredContent: [], isError: "yes", extra: 1 }))
    .toEqual({ content: [{ type: "text", text: "a" }, { type: "resource", resource: { uri: "ui://x", text: "" } }] });
  expect(cleanResult(null)).toEqual({ content: [] });
});
