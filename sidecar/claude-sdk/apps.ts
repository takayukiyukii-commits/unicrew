// MCP の道具が返す画面（MCP Apps・追補636）を、動いている Claude のつなぎ役から UNICREW に渡す。
// T3 Code 64fe9a63 apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts と packages/shared/src/mcpApp.ts の
// 道具の照合・画面の読み出し・呼び出しの確認を移植。Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// ここでは MCP に直接つながない。接続先の設定・鍵・ヘッダーは読み取り結果に入りうるので、必要な項目だけを写して渡す。

type Dict = Record<string, unknown>;
export interface AppSession {
  mcpServerStatus(): Promise<unknown>;
  readMcpResource(server: string, uri: string): Promise<unknown>;
  /** 型には無い。SDK 自身の readMcpResource も同じ口を使う。 */
  request?(body: Dict, extra?: { signal?: AbortSignal }): Promise<unknown>;
}

/** 道具に画面が付いているかを知り、画面を読むのに要る。 */
const SHOW = ["mcp_tool_ui_meta_v1", "mcp_read_resource_v1"];
/** 画面から道具を呼ぶのに要る。古い Claude は確認の指定を無視して実行するので、無ければ呼ばない。 */
const CALL = [...SHOW, "mcp_call_result_not_for_model_v1", "mcp_call_check_permissions_v1"];
const MIME = "text/html;profile=mcp-app";
export const MAX_HTML = 5 * 1024 * 1024;
export const MAX_JSON = 1024 * 1024;
const MAX_CALLS = 16;
/** 先に着いた取り消しを覚えておく数と、読み出しに答えない道具を見限る回数。 */
const EARLY = 64;
const SILENT = 2;
/** 画面から始めた呼び出しの許可の問い合わせには、Claude がこの頭の番号を付ける。 */
const OWN = "toolu_mcp_call_";

const dict = (x: unknown): x is Dict => !!x && typeof x === "object" && !Array.isArray(x);
const bytes = (x: unknown) => Buffer.byteLength(typeof x === "string" ? x : JSON.stringify(x) ?? "", "utf8");
const part = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");

/** Claude が道具に付ける名前の頭（claude.ai の接続先だけ _ をまとめる）。 */
export function toolPrefix(server: string): string {
  const s = part(server);
  return `mcp__${server.startsWith("claude.ai ") ? s.replace(/_+/g, "_").replace(/^_|_$/g, "") : s}__`;
}
export const toolName = (server: string, tool: string) => toolPrefix(server) + part(tool);

export type AppTool = { name: string; readOnly: boolean; uri?: string; forApp: boolean };
export type AppServer = { name: string; connected: boolean; tools: AppTool[] };

/** 状態の一覧から、使う項目だけを写す。設定・環境変数・ヘッダーはここで落とす。 */
export function readServers(raw: unknown): AppServer[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(dict).filter((s) => typeof s.name === "string").map((s) => ({
    name: s.name as string,
    connected: s.status === "connected",
    tools: (Array.isArray(s.tools) ? s.tools : []).filter(dict).filter((t) => typeof t.name === "string").map((t) => {
      const meta = dict(t._meta) ? t._meta : {};
      const ui = dict(meta.ui) ? meta.ui : {};
      const uri = ui.resourceUri ?? meta["ui/resourceUri"];
      return {
        name: t.name as string,
        readOnly: dict(t.annotations) && t.annotations.readOnly === true && t.annotations.destructive !== true,
        // 使える相手を書いていない道具は、AI と画面の両方が使える。読めない書き方のときは画面に使わせない。
        forApp: "visibility" in ui ? Array.isArray(ui.visibility) && ui.visibility.includes("app") : !("ui" in meta) || dict(meta.ui),
        ...(typeof uri === "string" && uri.startsWith("ui://") && uri.length <= 4096 ? { uri } : {}),
      };
    }),
  }));
}

/** `mcp__a__b__tool` は名前の区切りがあいまいになりうる。1つに決まらないときは使わない。 */
export function ambiguous(servers: AppServer[], server: string): boolean {
  const own = toolPrefix(server);
  return servers.filter((s) => s.name === server).length !== 1 || servers.some((s) => {
    if (s.name === server) return false;
    const other = toolPrefix(s.name);
    return other.startsWith(own) || own.startsWith(other);
  });
}

export function findTool(servers: AppServer[], name: string): { server: AppServer; tool: AppTool } | null {
  const hits = servers.filter((s) => s.connected).flatMap((server) =>
    server.tools.filter((tool) => toolName(server.name, tool.name) === name).map((tool) => ({ server, tool })));
  return hits.length === 1 && !ambiguous(servers, hits[0].server.name) ? hits[0] : null;
}

const domains = (x: unknown) => (Array.isArray(x) ? x : []).filter((d): d is string => typeof d === "string" && d.length <= 256).slice(0, 32);

/** 読み出した画面。形が違う・大きすぎるときは null（今までどおり文字の結果だけを出す）。 */
export function readScreen(raw: unknown, uri: string) {
  const item = (dict(raw) && Array.isArray(raw.contents) ? raw.contents : []).filter(dict).find((c) => c.uri === uri);
  if (!item || typeof item.mimeType !== "string" || item.mimeType.toLowerCase().replace(/[\s"]/g, "") !== MIME) return null;
  let html: string;
  if (typeof item.text === "string") html = item.text;
  else if (typeof item.blob === "string" && item.blob.length <= MAX_HTML * 1.4) html = Buffer.from(item.blob, "base64").toString("utf8");
  else return null;
  if (!html.trim() || bytes(html) > MAX_HTML) return null;
  const ui = dict(item._meta) && dict(item._meta.ui) ? item._meta.ui : {};
  const csp = dict(ui.csp) ? ui.csp : {};
  return { html, connect: domains(csp.connectDomains), resource: domains(csp.resourceDomains), border: ui.prefersBorder !== false };
}

/** AI の番で使った道具の結果を、画面が受け取る MCP の形に直す。 */
export function toolResult(value: unknown) {
  const r = dict(value) ? value : undefined;
  const content = r ? r.content : value;
  return {
    content: typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content.filter(dict) : [],
    ...(dict(r?.structuredContent) ? { structuredContent: r.structuredContent } : {}),
    ...(r?.isError === true ? { isError: true } : {}),
    ...(dict(r?._meta) ? { _meta: r._meta } : {}),
  };
}

/** sent＝Claude に渡した。asked＝本人がこの中身を見て認めた。answered＝問い合わせに答えた。confirm＝本人に聞くよう Claude の規則が求めた。 */
type Call = { abort: AbortController; tool: string; args: string; asked: boolean; sent: boolean; answered: boolean; confirm: boolean };

export class Apps {
  private caps = new Set<string>();
  private ready = false;
  private uses = new Map<string, { name: string; input: unknown }>();
  private calls = new Map<string, Call>();
  /** 道具と中身が同じ呼び出しは1つずつ送る。問い合わせには、どの呼び出しの物かの番号が付いてこないため。 */
  private lanes = new Map<string, Promise<unknown>>();
  /** 依頼より先に着いた取り消し。 */
  private early = new Set<string>();
  /** 画面の読み出しに答えなかった回数（道具ごと）。 */
  private silent = new Map<string, number>();
  private ended = false;

  constructor(private session: AppSession, private write: (line: Dict) => void,
    private wait = { show: 15_000, call: 120_000 }) {}

  /** 画面からの呼び出しを断った知らせは、会話の出来事ではないので流さない。 */
  quiet(message: unknown): boolean {
    return dict(message) && message.type === "system" && message.subtype === "permission_denied"
      && typeof message.tool_use_id === "string" && message.tool_use_id.startsWith(OWN);
  }

  /** 会話の出来事を1つ流した後に呼ぶ。画面の付いた結果なら、読み終わるまで次を待たせる（順番を守るため。上限つき）。 */
  async after(message: unknown): Promise<void> {
    if (!dict(message)) return;
    if (message.type === "system" && message.subtype === "init") {
      this.caps = new Set(Array.isArray(message.capabilities) ? message.capabilities.filter((c): c is string => typeof c === "string") : []);
      this.ready = true;
      return;
    }
    if (message.type === "result") { this.uses.clear(); return; }
    if (message.parent_tool_use_id || !SHOW.every((c) => this.caps.has(c))) return;
    const blocks = dict(message.message) && Array.isArray(message.message.content) ? message.message.content.filter(dict) : [];
    if (message.type === "assistant") {
      for (const b of blocks) if (b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string" && b.name.startsWith("mcp__")) {
        this.uses.set(b.id, { name: b.name, input: b.input });
      }
      return;
    }
    if (message.type !== "user") return;
    const done = blocks.filter((b) => b.type === "tool_result" && typeof b.tool_use_id === "string");
    for (const b of done) {
      const use = this.uses.get(b.tool_use_id as string);
      this.uses.delete(b.tool_use_id as string);
      if (!use || b.is_error === true || (this.silent.get(use.name) ?? 0) >= SILENT) continue;
      // 結果が1つのときだけ、元の形の結果（画面だけが使う値を含む）を対応付けられる。
      const value = done.length === 1 && message.tool_use_result !== undefined ? message.tool_use_result : b.content;
      try {
        const card = await this.limited(this.card(use, value), this.wait.show);
        // 読み出しに答えない接続先を毎回待つと、そのたびに会話の表示が止まる。
        if (card === undefined) this.silent.set(use.name, (this.silent.get(use.name) ?? 0) + 1);
        if (card && !this.ended) this.write({ type: "unicrew_app_card", tool_use_id: b.tool_use_id, ...card });
      } catch { /* 読めないときは、今までどおり文字の結果だけを出す。 */ }
    }
  }

  private async card(use: { name: string; input: unknown }, value: unknown) {
    const found = findTool(readServers(await this.session.mcpServerStatus()), use.name);
    if (!found?.tool.uri) return null;
    const result = toolResult(value);
    const input = dict(use.input) ? use.input : {};
    if (bytes(input) > MAX_JSON || bytes(result) > MAX_JSON) return null;
    const screen = readScreen(await this.session.readMcpResource(found.server.name, found.tool.uri), found.tool.uri);
    return screen && { server: found.server.name, tool: found.tool.name, uri: found.tool.uri, ...screen, input, result,
      tools: found.server.tools.filter((t) => t.forApp && t.name.length <= 256).slice(0, 200).map((t) => ({ name: t.name, readOnly: t.readOnly })) };
  }

  /** 時間切れは undefined。 */
  private limited<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([work, new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), ms); })]).finally(() => clearTimeout(timer));
  }

  /**
   * 画面からの呼び出しの許可の問い合わせに答える。ほかの問い合わせなら null。
   * 本人が中身を見て認めた呼び出しだけを、道具と中身が同じときに1回通す。2回目から聞かない約束の呼び出しは、
   * 本人の設定（毎回聞く）やフックが求めた問い合わせ（plain でない）なら断り、UNICREW の画面で聞き直す。
   */
  decide(id: string, tool: string, input: unknown, plain: boolean): "allow" | "deny" | null {
    if (!id.startsWith(OWN)) return null;
    const args = JSON.stringify(input ?? {});
    const call = [...this.calls.values()].find((c) => c.sent && !c.answered && c.tool === tool && c.args === args);
    if (!call) return "deny";
    call.answered = true;
    if (call.asked || plain) return "allow";
    call.confirm = true;
    return "deny";
  }

  /** UNICREW からの依頼。自分の物なら true。 */
  receive(line: Dict): boolean {
    if (line.type === "unicrew_app_cancel") {
      if (typeof line.id !== "string") return true;
      const call = this.calls.get(line.id);
      if (call) call.abort.abort();
      else {
        // 保存の読み直しを待っている間に閉じると、取り消しのほうが先に着く。後から来た依頼を動かさない。
        if (this.early.size >= EARLY) this.early.delete([...this.early][0]);
        this.early.add(line.id);
      }
      return true;
    }
    if (line.type !== "unicrew_app_call") return false;
    if (typeof line.id === "string" && line.id) void this.call(line.id, line);
    return true;
  }

  private async call(id: string, line: Dict) {
    const reply = (body: Dict) => { if (!this.ended) this.write({ type: "unicrew_app_response", id, ...body }); };
    if (this.early.delete(id)) return reply({ error: "cancelled" });
    const { server, tool } = line;
    const args = line.arguments ?? {};
    if (typeof server !== "string" || typeof tool !== "string" || !dict(args) || bytes(args) > MAX_JSON || this.calls.has(id)) return reply({ error: "invalid" });
    if (this.calls.size >= MAX_CALLS) return reply({ error: "busy" });
    const abort = new AbortController();
    const entry: Call = { abort, tool: toolName(server, tool), args: JSON.stringify(args), asked: line.asked === true, sent: false, answered: false, confirm: false };
    this.calls.set(id, entry);
    const lane = entry.tool + "\0" + entry.args;
    const before = this.lanes.get(lane);
    let leave = () => {};
    const own = new Promise<void>((done) => { leave = done; });
    // 待っている間にやめた分が、まだ動いている前の分を飛ばして後ろへ順番を渡さないようにする。
    const turn: Promise<unknown> = Promise.all([before, own]).then(() => { if (this.lanes.get(lane) === turn) this.lanes.delete(lane); });
    this.lanes.set(lane, turn);
    let late = false;
    const timer = setTimeout(() => { late = true; abort.abort(); }, this.wait.call);
    // 相手が黙ったままでも、時間切れと取り消しで必ずここから抜けて、待ちの枠を空ける。
    const stopped = new Promise<never>((_, fail) => abort.signal.addEventListener("abort", () => fail(new Error("stopped")), { once: true }));
    stopped.catch(() => {});
    try {
      await Promise.race([before, stopped]);
      // 起動した直後は、何ができる Claude かをまだ聞いていない。古い版とは分けて伝える。
      if (!this.ready) return reply({ error: "starting" });
      if (!this.session.request || !CALL.every((c) => this.caps.has(c))) return reply({ error: "unsupported" });
      // 開いたときから接続先や道具が変わっていることがあるので、呼ぶたびに確かめ直す。
      const servers = readServers(await Promise.race([this.session.mcpServerStatus(), stopped]));
      const target = servers.find((s) => s.name === server);
      if (!target?.connected || ambiguous(servers, server)) return reply({ error: "server" });
      const same = target.tools.filter((t) => toolName(server, t.name) === entry.tool);
      if (same.length !== 1 || same[0].name !== tool || !same[0].forApp) return reply({ error: "tool" });
      // 「読むだけ」と見せて認めてもらった道具が、いまは違う。見せ直してから送る。
      if (line.readOnly === true && !same[0].readOnly) return reply({ error: "changed" });
      entry.sent = true;
      const raw = await Promise.race([stopped, this.session.request({ subtype: "mcp_call", tool: entry.tool, arguments: args, check_permissions: true,
        result_not_for_model: true, ...(this.caps.has("mcp_call_soft_error_result_v1") ? { soft_error_result: true } : {}) }, { signal: abort.signal })]);
      const result = toolResult(dict(raw) && "response" in raw ? raw.response : raw);
      reply(bytes(result) > MAX_JSON ? { error: "too_large" } : { result });
    } catch (error) {
      const text = error instanceof Error ? error.message : "";
      // 文はそのまま渡さない（接続先の都合の文や場所が入りうる）。送った後に止めたものは、動いたか分からない。
      reply({ error: abort.signal.aborted ? (entry.sent ? "unknown" : late ? "timeout" : "cancelled")
        : text.startsWith("The tool did not run: ") ? (entry.confirm ? "confirm" : "denied") : text.startsWith("The tool ran, and its result was held back: ") ? "held" : "failed" });
    } finally {
      clearTimeout(timer);
      this.calls.delete(id);
      leave();
    }
  }

  close() {
    this.ended = true;
    for (const call of this.calls.values()) call.abort.abort();
    this.calls.clear();
  }
}
