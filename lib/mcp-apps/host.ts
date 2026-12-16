// MCP の道具が返す画面と話す側（2026-01-26 版の手順・追補636）。T3 Code 64fe9a63 packages/client-runtime/src/mcpApps/host.ts を移植し、
// 使わない口（資料の読み取り・AI への書き込み・ファイルの保存・表示の切り替え）を外した。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)

export const APP_PROTOCOL = "2026-01-26";
const MAX_MESSAGE = 256 * 1024;
const MAX_PENDING = 16;
const TEARDOWN_MS = 2000;
export const MIN_HEIGHT = 80;
export const MAX_HEIGHT = 1200;

type Dict = Record<string, unknown>;
type Id = string | number;
export interface AppResult { content: unknown[]; structuredContent?: Dict; isError?: boolean; _meta?: Dict }
export interface AppContext {
  theme: "light" | "dark"; styles: { variables: Record<string, string> }; displayMode: "inline"; availableDisplayModes: ["inline"];
  containerDimensions: { width: number; maxHeight: number }; platform: "desktop"; locale: string; timeZone: string;
  toolInfo: { tool: { name: string; inputSchema: { type: "object" } } };
}
/** 画面に返してよい断りの文。ほかの失敗は決まった文だけにして、中の事情を渡さない。 */
export class AppRefusal extends Error {}

export interface HostOptions {
  version: string;
  call: { arguments: Dict; result: AppResult };
  sandbox: { csp?: { connectDomains?: string[]; resourceDomains?: string[] } };
  context(): AppContext;
  post(message: unknown): void;
  callTool(name: string, args: Dict): Promise<AppResult>;
  openLink(url: string): Promise<void>;
  sendMessage(text: string): Promise<void>;
  resize(height: number): void;
  close(): void;
  /** 通信の口を閉じられていない窓だった。画面は自分で止まっている。 */
  unguarded?(): void;
  ready?(): void;
}

const dict = (x: unknown): x is Dict => !!x && typeof x === "object" && !Array.isArray(x);
const isId = (x: unknown): x is Id => typeof x === "string" || (typeof x === "number" && Number.isFinite(x));
const FIELDS: Record<string, string[]> = { text: ["text"], image: ["data", "mimeType"], audio: ["data", "mimeType"], resource_link: ["uri", "name"] };
function block(x: unknown): boolean {
  if (!dict(x) || typeof x.type !== "string") return false;
  if (x.type === "resource") return dict(x.resource) && typeof x.resource.uri === "string" && (typeof x.resource.text === "string" || typeof x.resource.blob === "string");
  const own = x;
  return Object.hasOwn(FIELDS, x.type) && FIELDS[x.type].every((f) => typeof own[f] === "string");
}
/** 相手の部品は、決まりに無い形が1つあると結果ごと捨てる。知っている形だけ残す。 */
export function cleanResult(raw: unknown): AppResult {
  const r = dict(raw) ? raw : {};
  return {
    content: Array.isArray(r.content) ? r.content.filter(block) : [],
    ...(dict(r.structuredContent) ? { structuredContent: r.structuredContent } : {}),
    ...(r.isError === true ? { isError: true } : {}),
    ...(dict(r._meta) ? { _meta: r._meta } : {}),
  };
}
export const clampHeight = (h: number) => Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, h)));

export function makeHost(options: HostOptions) {
  let started = false;
  let done = false;
  let pending = 0;
  let sent: AppContext | null = null;
  let closing: (() => void) | null = null;
  const post = (message: Dict) => { if (!done) options.post({ jsonrpc: "2.0", ...message }); };
  const fail = (id: Id, code: number, message: string) => post({ id, error: { code, message } });
  const answer = (id: Id, run: () => Promise<unknown>) => {
    if (pending >= MAX_PENDING) return fail(id, -32000, "Too many requests in flight.");
    pending += 1;
    run().then((result) => post({ id, result }), (error: unknown) => fail(id, -32000, error instanceof AppRefusal ? error.message : "Request failed."))
      .finally(() => { pending -= 1; });
  };

  const request = (id: Id, method: string, params: Dict) => {
    switch (method) {
      case "ui/initialize":
        sent = options.context();
        return post({ id, result: { protocolVersion: APP_PROTOCOL, hostInfo: { name: "unicrew", version: options.version },
          hostCapabilities: { openLinks: {}, serverTools: {}, logging: {}, message: { text: {} }, sandbox: options.sandbox }, hostContext: sent } });
      case "ping": return post({ id, result: {} });
      case "tools/call": {
        const name = params.name;
        const args = params.arguments ?? {};
        if (typeof name !== "string" || !name.trim() || !dict(args)) return fail(id, -32602, "tools/call needs a tool name and object arguments.");
        if (!started) return fail(id, -32002, "The app is not initialized.");
        return answer(id, () => options.callTool(name, args).then(cleanResult));
      }
      case "ui/open-link": {
        const url = params.url;
        if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return fail(id, -32602, "Only http(s) links can be opened.");
        return answer(id, () => options.openLink(url).then(() => ({})));
      }
      case "ui/message": {
        // 部品は配列で、仕様の文は1つで送ってくる。
        const blocks = Array.isArray(params.content) ? params.content : [params.content];
        const texts = blocks.map((b) => dict(b) && b.type === "text" && typeof b.text === "string" ? b.text : null);
        const text = texts.join("\n").trim();
        if (params.role !== "user" || texts.includes(null) || !text) return fail(id, -32602, "Only text messages from the user role are supported.");
        return answer(id, () => options.sendMessage(text).then(() => ({})));
      }
      case "ui/request-display-mode": return post({ id, result: { mode: "inline" } });
      default: return fail(id, -32601, "Method not found.");
    }
  };

  return {
    /** 画面の言葉を1つ受け取る。どの窓から来たかは、呼ぶ側が確かめてある。 */
    receive(data: unknown) {
      if (done || !dict(data) || data.jsonrpc !== "2.0") return;
      let json: string | undefined;
      try { json = JSON.stringify(data); } catch { /* 下で断る */ }
      const id = isId(data.id) ? data.id : null;
      if (json === undefined || new TextEncoder().encode(json).byteLength > MAX_MESSAGE) {
        if (id !== null && typeof data.method === "string") fail(id, -32600, "Message is not JSON or is too large.");
        return;
      }
      // undefined などを落とした JSON の形だけを使う。
      const { method, params } = JSON.parse(json) as Dict;
      if (typeof method !== "string") {
        if (id === "unicrew-teardown") closing?.();
        return;
      }
      const body = dict(params) ? params : {};
      if (id !== null) return request(id, method, body);
      if (method === "ui/notifications/initialized" && !started && sent) {
        started = true;
        post({ method: "ui/notifications/tool-input", params: { arguments: options.call.arguments } });
        post({ method: "ui/notifications/tool-result", params: cleanResult(options.call.result) });
        options.ready?.();
      } else if (method === "ui/notifications/size-changed" && typeof body.height === "number" && Number.isFinite(body.height)) {
        options.resize(clampHeight(body.height));
      } else if (method === "ui/notifications/request-teardown") options.close();
      else if (method === "unicrew/unguarded" && !sent) options.unguarded?.();
    },
    /** 明暗や幅が変わった。変わった項目だけを伝える。 */
    update() {
      if (!started || !sent) return;
      const before = sent;
      const next = options.context();
      const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k as keyof AppContext])));
      sent = next;
      if (Object.keys(changed).length) post({ method: "ui/notifications/host-context-changed", params: changed });
    },
    /** 閉じる前に片付けを頼む。返事が無くても2秒で閉じる。 */
    async teardown() {
      if (!done && started) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, TEARDOWN_MS);
          closing = () => { clearTimeout(timer); resolve(); };
          post({ id: "unicrew-teardown", method: "ui/resource-teardown", params: {} });
        });
      }
      done = true;
    },
    dispose() { done = true; closing?.(); },
  };
}
export type AppHost = ReturnType<typeof makeHost>;
