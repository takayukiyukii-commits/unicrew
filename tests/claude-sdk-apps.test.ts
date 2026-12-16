// T3 Code 64fe9a63 apps/server/src/mcpApps の道具の照合・呼び出しの確かめ方を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { expect, it, vi } from "vitest";
import { ambiguous, Apps, findTool, readScreen, readServers, toolName, toolResult, type AppSession } from "../sidecar/claude-sdk/apps";

const MIME = "text/html;profile=mcp-app";
const CAPS = ["mcp_tool_ui_meta_v1", "mcp_read_resource_v1", "mcp_call_result_not_for_model_v1", "mcp_call_check_permissions_v1", "mcp_call_soft_error_result_v1"];
const ui = (visibility?: unknown) => ({ ui: { resourceUri: "ui://g/app.html", ...(visibility ? { visibility } : {}) } });
const raw = () => [{ name: "graph", status: "connected", config: { env: { TOKEN: "secret" } }, tools: [
  { name: "show", annotations: { readOnly: true }, _meta: ui() }, { name: "app_only", _meta: ui(["app"]) }, { name: "model_only", _meta: ui(["model"]) },
  { name: "wipe", annotations: { readOnly: true, destructive: true } }, { name: "odd", _meta: { ui: "app" } }] }];
const wide = () => [{ ...raw()[0], tools: [...raw()[0].tools, { name: "x".repeat(257) }, { name: "y".repeat(256) }] }];
const page = (over: object = {}) => ({ contents: [{ uri: "ui://g/app.html", mimeType: MIME, text: "<p>x</p>", _meta: { ui: { csp: { connectDomains: ["https://a.com", 3] }, prefersBorder: false } }, ...over }] });
const settle = () => new Promise((r) => setTimeout(r, 5));

function setup(session: Partial<AppSession> = {}, caps = CAPS, wait?: { show: number; call: number }) {
  const lines: Record<string, unknown>[] = [];
  const full: AppSession = { mcpServerStatus: async () => raw(), readMcpResource: vi.fn(async () => page()), request: vi.fn(async () => ({ response: { content: "ok" } })), ...session };
  const apps = new Apps(full, (l) => lines.push(l), wait);
  const init = () => apps.after({ type: "system", subtype: "init", capabilities: caps });
  const use = async (name = "mcp__graph__show", extra: object = {}) => {
    await apps.after({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name, input: { n: 1 } }] } });
    await apps.after({ type: "user", tool_use_result: { content: [{ type: "text", text: "r" }], structuredContent: { a: 1 }, _meta: { only: "app" } },
      message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "r" }] }, ...extra });
  };
  return { apps, lines, full, init, use };
}

it("接続先の設定や鍵を写さず、画面に使わせる道具を見分ける", () => {
  const servers = readServers(raw());
  expect(JSON.stringify(servers)).not.toContain("secret");
  expect(Object.fromEntries(servers[0].tools.map((t) => [t.name, [t.forApp, t.readOnly]]))).toEqual(
    { show: [true, true], app_only: [true, false], model_only: [false, false], wipe: [true, false], odd: [false, false] });
});

it("道具の名前が1つに決まらないときは使わない", () => {
  const two = (a: string, b: string) => readServers([a, b].map((name) => ({ ...raw()[0], name })));
  expect(findTool(two("graph", "other"), "mcp__graph__show")?.server.name).toBe("graph");
  expect(findTool(two("a.b", "a_b"), "mcp__a_b__show")).toBeNull();
  expect(ambiguous(two("a", "a__b"), "a")).toBe(true);
  expect(findTool(readServers([{ ...raw()[0], status: "failed" }]), "mcp__graph__show")).toBeNull();
  expect(toolName("claude.ai My  App", "x")).toBe("mcp__claude_ai_My_App__x");
});

it("画面は決まった種類だけを読む", () => {
  expect(readScreen(page(), "ui://g/app.html")).toEqual({ html: "<p>x</p>", connect: ["https://a.com"], resource: [], border: false });
  expect(readScreen(page({ text: undefined, blob: Buffer.from("画面").toString("base64") }), "ui://g/app.html")?.html).toBe("画面");
  for (const over of [{ mimeType: "text/html" }, { uri: "ui://other" }, { text: " " }, { text: "x".repeat(5 * 1024 * 1024 + 1) }, { text: undefined }]) expect(readScreen(page(over), "ui://g/app.html")).toBeNull();
});

it("AI が使った道具に画面があれば、その結果と一緒に1回だけ渡す", async () => {
  const s = setup();
  await s.init();
  await s.use();
  expect(s.lines).toEqual([expect.objectContaining({ type: "unicrew_app_card", tool_use_id: "t1", server: "graph", tool: "show", uri: "ui://g/app.html", input: { n: 1 },
    result: { content: [{ type: "text", text: "r" }], structuredContent: { a: 1 }, _meta: { only: "app" } } })]);
  expect((s.lines[0].tools as { name: string }[]).map((t) => t.name)).toEqual(["show", "app_only", "wipe"]);
  // 失敗した道具・手伝いの AI の道具・対応していない Claude では出さない。
  await s.use("mcp__graph__show", { message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true }] } });
  await s.use("mcp__graph__show", { parent_tool_use_id: "p" });
  expect(s.lines).toHaveLength(1);
  const old = setup({}, ["mcp_read_resource_v1"]);
  await old.init();
  await old.use();
  expect(old.lines).toHaveLength(0);
});

it("画面の読み出しが遅い・失敗するときは、文字の結果のまま先へ進む", async () => {
  const slow = setup({ readMcpResource: () => new Promise(() => {}) }, CAPS, { show: 10, call: 1000 });
  await slow.init();
  await slow.use();
  const bad = setup({ readMcpResource: async () => { throw new Error("x"); } });
  await bad.init();
  await bad.use();
  expect([slow.lines, bad.lines]).toEqual([[], []]);
});

it("画面からの呼び出しは、確認つき・AI に見せない形で1回だけ送る", async () => {
  const s = setup();
  await s.init();
  expect(s.apps.receive({ type: "unicrew_app_call", id: "c1", server: "graph", tool: "app_only", arguments: { a: 1 }, readOnly: false, asked: true })).toBe(true);
  await settle();
  expect(s.full.request).toHaveBeenCalledTimes(1);
  expect(s.full.request).toHaveBeenCalledWith({ subtype: "mcp_call", tool: "mcp__graph__app_only", arguments: { a: 1 }, check_permissions: true,
    result_not_for_model: true, soft_error_result: true }, expect.anything());
  expect(s.lines).toEqual([{ type: "unicrew_app_response", id: "c1", result: { content: [{ type: "text", text: "ok" }] } }]);
  expect(s.apps.receive({ type: "user" })).toBe(false);
});

it("AI 専用の道具・無い道具・切れた接続・古い Claude では送らない", async () => {
  const s = setup();
  await s.init();
  for (const [id, body, error] of [["1", { tool: "model_only" }, "tool"], ["2", { tool: "none" }, "tool"], ["3", { server: "other" }, "server"], ["4", { arguments: [] }, "invalid"], ["5", { tool: 3 }, "invalid"]] as const) {
    s.apps.receive({ type: "unicrew_app_call", id, ...{ server: "graph", tool: "show" }, ...body });
    await settle();
    expect(s.lines.at(-1), id).toEqual({ type: "unicrew_app_response", id, error });
  }
  const old = setup({}, CAPS.filter((c) => c !== "mcp_call_check_permissions_v1"));
  await old.init();
  old.apps.receive({ type: "unicrew_app_call", id: "1", server: "graph", tool: "show" });
  await settle();
  expect(old.lines).toEqual([{ type: "unicrew_app_response", id: "1", error: "unsupported" }]);
  expect(s.full.request).not.toHaveBeenCalled();
  expect(old.full.request).not.toHaveBeenCalled();
});

it("許可の問い合わせには、本人が認めた呼び出しと中身が同じときに1回だけ答える", async () => {
  const s = setup({ request: () => new Promise(() => {}) });
  await s.init();
  s.apps.receive({ type: "unicrew_app_call", id: "c1", server: "graph", tool: "show", arguments: { a: 1 }, asked: true });
  await settle();
  expect(s.apps.decide("toolu_01", "mcp__graph__show", { a: 1 }, true)).toBeNull();
  expect(s.apps.decide("toolu_mcp_call_1", "mcp__graph__show", { a: 2 }, true)).toBe("deny");
  expect(s.apps.decide("toolu_mcp_call_1", "mcp__graph__wipe", { a: 1 }, true)).toBe("deny");
  expect(s.apps.decide("toolu_mcp_call_1", "mcp__graph__show", { a: 1 }, false)).toBe("allow");
  expect(s.apps.decide("toolu_mcp_call_2", "mcp__graph__show", { a: 1 }, true)).toBe("deny");
  expect(s.apps.quiet({ type: "system", subtype: "permission_denied", tool_use_id: "toolu_mcp_call_1" })).toBe(true);
  expect(s.apps.quiet({ type: "system", subtype: "permission_denied", tool_use_id: "toolu_01" })).toBe(false);
});

it("送った後に止めたものは「動いたか分からない」、送る前なら「やめた」と返す。文はそのまま渡さない", async () => {
  const hang = (_: unknown, extra?: { signal?: AbortSignal }) => new Promise((_r, reject) => extra?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  const s = setup({ request: hang });
  await s.init();
  s.apps.receive({ type: "unicrew_app_call", id: "c1", server: "graph", tool: "show" });
  await settle();
  s.apps.receive({ type: "unicrew_app_cancel", id: "c1" });
  await settle();
  expect(s.lines.at(-1)).toEqual({ type: "unicrew_app_response", id: "c1", error: "unknown" });
  let open: (v: unknown) => void = () => {};
  const early = setup({ mcpServerStatus: () => new Promise((r) => { open = r; }) });
  await early.init();
  early.apps.receive({ type: "unicrew_app_call", id: "c2", server: "graph", tool: "show" });
  early.apps.receive({ type: "unicrew_app_cancel", id: "c2" });
  open(raw());
  await settle();
  expect(early.lines).toEqual([{ type: "unicrew_app_response", id: "c2", error: "cancelled" }]);
  expect(early.full.request).not.toHaveBeenCalled();
  for (const [message, error] of [["The tool did not run: rule", "denied"], ["The tool ran, and its result was held back: x", "held"], ["C:/secret", "failed"]]) {
    const f = setup({ request: async () => { throw new Error(message); } });
    await f.init();
    f.apps.receive({ type: "unicrew_app_call", id: "c3", server: "graph", tool: "show" });
    await settle();
    expect(f.lines).toEqual([{ type: "unicrew_app_response", id: "c3", error }]);
  }
});

it("聞かずに送った呼び出しは、本人の規則が求めた問い合わせなら断って、聞き直すよう返す", async () => {
  for (const [asked, plain, error] of [[false, false, "confirm"], [false, true, "denied"], [true, false, "denied"]] as const) {
    let fail: (e: Error) => void = () => {};
    const s = setup({ request: () => new Promise((_r, reject) => { fail = reject; }) });
    await s.init();
    s.apps.receive({ type: "unicrew_app_call", id: "c1", server: "graph", tool: "show", arguments: {}, readOnly: true, asked });
    await settle();
    expect(s.apps.decide("toolu_mcp_call_1", "mcp__graph__show", {}, plain)).toBe(asked || plain ? "allow" : "deny");
    fail(new Error("The tool did not run: x"));
    await settle();
    expect(s.lines).toEqual([{ type: "unicrew_app_response", id: "c1", error }]);
  }
});

it("「読むだけ」と見せた道具が変わっていたら送らない。起動した直後は、古い版とは分けて返す", async () => {
  const s = setup();
  s.apps.receive({ type: "unicrew_app_call", id: "c0", server: "graph", tool: "show", asked: true });
  await settle();
  expect(s.lines.at(-1)).toEqual({ type: "unicrew_app_response", id: "c0", error: "starting" });
  await s.init();
  s.apps.receive({ type: "unicrew_app_call", id: "c1", server: "graph", tool: "wipe", readOnly: true, asked: true });
  await settle();
  expect(s.lines.at(-1)).toEqual({ type: "unicrew_app_response", id: "c1", error: "changed" });
  expect(s.full.request).not.toHaveBeenCalled();
  s.apps.receive({ type: "unicrew_app_call", id: "c2", server: "graph", tool: "wipe", readOnly: false, asked: true });
  await settle();
  expect(s.full.request).toHaveBeenCalledTimes(1);
});

it("接続先の確認が時間を過ぎてから返っても、「やめた」とは言わない", async () => {
  const s = setup({ mcpServerStatus: () => new Promise((r) => setTimeout(() => r(raw()), 30)) }, CAPS, { show: 10, call: 10 });
  await s.init();
  s.apps.receive({ type: "unicrew_app_call", id: "c1", server: "graph", tool: "show", asked: true });
  await new Promise((r) => setTimeout(r, 60));
  expect(s.lines).toEqual([{ type: "unicrew_app_response", id: "c1", error: "timeout" }]);
});

it("接続先の確認が返ってこなくても、時間切れと取り消しで枠を空ける", async () => {
  const s = setup({ mcpServerStatus: () => new Promise(() => {}) }, CAPS, { show: 10, call: 20 });
  await s.init();
  const ids = Array.from({ length: 16 }, (_, i) => `c${i}`);
  for (const id of ids) s.apps.receive({ type: "unicrew_app_call", id, server: "graph", tool: "show", asked: true });
  s.apps.receive({ type: "unicrew_app_call", id: "over", server: "graph", tool: "show", asked: true });
  s.apps.receive({ type: "unicrew_app_cancel", id: "c0" });
  await settle();
  expect(s.lines).toEqual([{ type: "unicrew_app_response", id: "over", error: "busy" }, { type: "unicrew_app_response", id: "c0", error: "cancelled" }]);
  await new Promise((r) => setTimeout(r, 60));
  expect(s.lines.slice(2)).toEqual(ids.slice(1).map((id) => ({ type: "unicrew_app_response", id, error: "timeout" })));
  s.apps.receive({ type: "unicrew_app_call", id: "again", server: "graph", tool: "show", asked: true });
  await new Promise((r) => setTimeout(r, 40));
  expect(s.lines.at(-1)).toEqual({ type: "unicrew_app_response", id: "again", error: "timeout" });
});

it("結果の形をそろえる", () => {
  expect(toolResult("x")).toEqual({ content: [{ type: "text", text: "x" }] });
  expect(toolResult([{ type: "text", text: "a" }, 1])).toEqual({ content: [{ type: "text", text: "a" }] });
  expect(toolResult({ content: "a", isError: true, secret: 1 })).toEqual({ content: [{ type: "text", text: "a" }], isError: true });
});

it("長すぎる名前の道具は、画面に使わせる一覧に入れない", async () => {
  const s = setup({ mcpServerStatus: async () => wide() });
  await s.init();
  await s.use();
  expect((s.lines[0].tools as { name: string }[]).map((t) => t.name.length)).toEqual([4, 8, 4, 256]);
});

it("道具と中身が同じ呼び出しは1つずつ送り、許可を別の呼び出しに使わない", async () => {
  const done: ((v: unknown) => void)[] = [];
  const s = setup({ request: vi.fn(() => new Promise((r) => { done.push(r); })) });
  await s.init();
  const call = (id: string, asked: boolean, a = 1) => s.apps.receive({ type: "unicrew_app_call", id, server: "graph", tool: "show", arguments: { a }, readOnly: true, asked });
  call("c1", false); call("c2", true); call("c3", true, 2);
  await settle();
  // 中身の違うものは待たせない。
  expect(s.full.request).toHaveBeenCalledTimes(2);
  // 1つ目は本人に聞いていない。2つ目で認めた分を、こちらに使わない。
  expect(s.apps.decide("toolu_mcp_call_1", "mcp__graph__show", { a: 1 }, false)).toBe("deny");
  expect(s.apps.decide("toolu_mcp_call_1", "mcp__graph__show", { a: 1 }, false)).toBe("deny");
  done[0]({ response: { content: "1" } });
  await settle();
  expect(s.full.request).toHaveBeenCalledTimes(3);
  expect(s.apps.decide("toolu_mcp_call_2", "mcp__graph__show", { a: 1 }, false)).toBe("allow");
  // 待っている間にやめたものは送らず、後ろも詰まらせない。
  call("c4", true); call("c5", true);
  s.apps.receive({ type: "unicrew_app_cancel", id: "c4" });
  await settle();
  expect(s.lines.at(-1)).toEqual({ type: "unicrew_app_response", id: "c4", error: "cancelled" });
  // c2 はまだ動いている。やめた c4 を飛ばして c5 を並べて送らない。
  expect(s.full.request).toHaveBeenCalledTimes(3);
  done[2]({ response: { content: "2" } });
  await settle();
  expect(s.full.request).toHaveBeenCalledTimes(4);
});

it("列の最後をやめた後に来た同じ呼び出しも、動いている分が終わるまで待つ", async () => {
  const done: ((v: unknown) => void)[] = [];
  const s = setup({ request: vi.fn(() => new Promise((r) => { done.push(r); })) });
  await s.init();
  const call = (id: string) => s.apps.receive({ type: "unicrew_app_call", id, server: "graph", tool: "show", asked: true });
  call("c1"); call("c2");
  s.apps.receive({ type: "unicrew_app_cancel", id: "c2" });
  await settle();
  call("c3");
  await settle();
  expect(s.full.request).toHaveBeenCalledTimes(1);
  done[0]({ response: { content: "1" } });
  await settle();
  expect(s.full.request).toHaveBeenCalledTimes(2);
});

it("依頼より先に取り消しが着いたら、後から来た依頼を動かさない。覚えるのは最近の分だけ", async () => {
  const s = setup();
  await s.init();
  const cancel = (id: string) => s.apps.receive({ type: "unicrew_app_cancel", id });
  const call = (id: string) => s.apps.receive({ type: "unicrew_app_call", id, server: "graph", tool: "show", asked: true });
  cancel("c1"); call("c1");
  await settle();
  expect(s.lines).toEqual([{ type: "unicrew_app_response", id: "c1", error: "cancelled" }]);
  expect(s.full.request).not.toHaveBeenCalled();
  // 覚えは1回で消える。終わった呼び出しの分が溜まり続けることもない。
  call("c1");
  cancel("old");
  for (let i = 0; i < 64; i++) cancel("n" + i);
  call("old"); call("n63");
  await settle();
  expect(s.full.request).toHaveBeenCalledTimes(2);
  expect(s.lines.slice(1).filter((l) => l.error).map((l) => l.id)).toEqual(["n63"]);
});

it("使えない接続先・名前の区切りが重なる接続先・大きすぎる結果・閉じた後は、その形で返す", async () => {
  const one = async (over: Partial<AppSession>, close = false) => {
    const s = setup(over);
    await s.init();
    s.apps.receive({ type: "unicrew_app_call", id: "c1", server: "graph", tool: "show", asked: true });
    if (close) s.apps.close();
    await settle();
    return s;
  };
  const failed = await one({ mcpServerStatus: async () => [{ ...raw()[0], status: "failed" }] });
  const twice = await one({ mcpServerStatus: async () => [raw()[0], { ...raw()[0], name: "graph__show" }] });
  for (const s of [failed, twice]) {
    expect(s.lines).toEqual([{ type: "unicrew_app_response", id: "c1", error: "server" }]);
    expect(s.full.request).not.toHaveBeenCalled();
  }
  const large = await one({ request: async () => ({ response: { content: "x".repeat(1024 * 1024) } }) });
  expect(large.lines).toEqual([{ type: "unicrew_app_response", id: "c1", error: "too_large" }]);
  expect((await one({}, true)).lines).toEqual([]);
});

it("同じ結果が2回流れても、画面の札は1枚だけ", async () => {
  const s = setup();
  await s.init();
  await s.use();
  await s.apps.after({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "r" }] } });
  expect(s.lines).toHaveLength(1);
});

it("画面の読み出しに2回答えなかった道具は、それ以上待たない。ほかの道具は読む", async () => {
  const read = vi.fn(() => new Promise(() => {}));
  const s = setup({ readMcpResource: read }, CAPS, { show: 10, call: 1000 });
  await s.init();
  for (let i = 0; i < 4; i++) await s.use();
  expect(read).toHaveBeenCalledTimes(2);
  await s.use("mcp__graph__app_only");
  expect(read).toHaveBeenCalledTimes(3);
});
