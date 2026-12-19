// T3 Code 64fe9a63 apps/server/src/mcp/toolkits/environment/tools.ts の t3_mcp_servers_read と t3_mcp_server_update を参照。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// UNICREW では、すでにある登録名の「オフ／CLI に従う」だけを扱う。追加・削除・コマンド・環境変数・鍵は扱わず、
// AI の案は本人が画面で確かめてから保存する（追補630）。
import { mcpSection, mcpSnapshot, parseMcpRules, resolveMcp, saveMcpRules, validServer,
  type McpProvider, type McpRules, type McpSnapshot } from "../agent-mcp";
import { officeExtra } from "../agent-servers";
import { chatPreferenceKey, projectTarget, readProjectRaw, type ProjectTarget, type ToolScope as McpScope } from "../project-preferences";
import type { AppSettings } from "../types";
import type { Office } from "./types";

export const MCP_ACTIONS = ["mcp_read", "mcp_propose"];
export type McpUse = "off" | "cli" | "default";
export type McpView = { provider: McpProvider; target?: ProjectTarget; names: string[]; before: McpSnapshot };
export type McpProposal = {
  source: Office; provider: McpProvider; scope: McpScope; target?: ProjectTarget;
  name: string; use: McpUse; from: McpUse; before: McpSnapshot;
  /** 共通の指定（作業場所の「共通に従う」の中身を見せるため）。 */
  shared: "off" | "cli";
  /** この会話の作業場所で、保存の前と後に止まっているか（個別の指定が共通より優先される）。 */
  offNow: boolean; offAfter: boolean;
  /** 使わせる方向になりうるか。共通の「CLI に従う」はほかの作業場所でも接続しうる。 */
  opening: boolean;
};

export function mcpEnabled(s: Pick<AppSettings, "mcpTools" | "conversationTools">) {
  return s.conversationTools === true && s.mcpTools === true;
}

function rulesOf(provider: McpProvider, before: McpSnapshot) {
  const shared = parseMcpRules(provider, before.shared, "shared");
  const project = parseMcpRules(provider, before.project);
  const chat = parseMcpRules(provider,"chat" in before ? before.chat : null);
  return shared && project && chat ? { shared, project, chat } : null;
}

function stateOf(rules: McpRules, name: string, scope: McpScope): McpUse {
  if (!Object.hasOwn(rules, name)) return scope === "shared" ? "cli" : "default";
  return rules[name] ? "off" : "cli";
}

/** AI に見せる一覧の元。名前は CLI の登録と、この端末で指定した名前だけ。接続先・コマンド・パスは含めない。 */
export function mcpView(office: Office, provider: string, listed: readonly string[]): McpView | null {
  if (provider !== "claude" && provider !== "codex") return null;
  const target = projectTarget(office);
  const before = { ...mcpSnapshot(provider, target?.root), chat:readProjectRaw(chatPreferenceKey(target,mcpSection(provider))) };
  const rules = rulesOf(provider, before);
  if (!rules || !resolveMcp(provider, before)) return null;
  const names = [...new Set([...listed, ...Object.keys(rules.shared), ...Object.keys(rules.project), ...Object.keys(rules.chat)])]
    .filter((name) => validServer(provider, name)).sort();
  return { provider, target, names, before };
}

export function mcpPage(view: McpView, args: Record<string, unknown>) {
  const offset = Object.hasOwn(args, "offset") ? args.offset : 0;
  if (Object.keys(args).some((k) => k !== "offset") || typeof offset !== "number" || !Number.isSafeInteger(offset) ||
      offset < 0 || (offset > 0 && offset >= view.names.length)) return null;
  const rules = rulesOf(view.provider, view.before);
  const off = resolveMcp(view.provider, view.before);
  if (!rules || !off) return null;
  const page = view.names.slice(offset, offset + 20);
  return JSON.stringify({
    projectScope: !!view.target,
    servers: page.map((name) => ({
      name, shared: stateOf(rules.shared, name, "shared"),
      ...(view.target ? { project: stateOf(rules.project, name, "project") } : {}),
      ...(view.target && Object.hasOwn(rules.chat,name) ? { chat:stateOf(rules.chat,name,"chat") } : {}),
      effective: off.includes(name) ? "off" : "cli",
    })),
    nextOffset: offset + page.length < view.names.length ? offset + page.length : null,
  });
}

/** AI の案を確かめる。読んだ時点から設定が変わっていたり、UNICREW で足した接続先なら出さない。 */
export function mcpProposal(source: Office, view: McpView, args: Record<string, unknown>): McpProposal | string {
  const keys = Object.keys(args);
  const { name, use, scope } = args;
  if (keys.length !== 3 || !keys.every((k) => ["name", "use", "scope"].includes(k)) || typeof name !== "string" ||
      (scope !== "shared" && scope !== "project" && scope !== "chat") || (use !== "off" && use !== "cli" && use !== "default"))
    return "Pass exactly name, use (off, cli or default) and scope (shared, project or chat).";
  if (!view.names.includes(name)) return "Use a server name returned by mcp_read.";
  if (scope !== "shared" && !view.target) return "This conversation has no project folder. Use scope shared.";
  if (scope === "shared" && use === "default") return "Use off or cli for scope shared.";
  if (officeExtra(source, view.provider)?.some((s) => s.name === name)) return "This server was added in UNICREW. The user can change it in Settings.";
  const current = mcpSnapshot(view.provider, view.target?.root);
  const rules = rulesOf(view.provider, view.before);
  if (!rules || current.shared !== view.before.shared || current.project !== view.before.project ||
      readProjectRaw(chatPreferenceKey(view.target,mcpSection(view.provider))) !== view.before.chat)
    return "Settings changed. Call mcp_read again.";
  const from = stateOf(rules[scope], name, scope);
  if (from === use) return "Nothing to change. The setting already has this value.";
  const next = applyUse(rules[scope], name, scope, use);
  const now = resolveMcp(view.provider, view.before);
  const after = resolveMcp(view.provider, { ...view.before, [scope]: JSON.stringify(next) });
  if (!now || !after) return "Too many servers are off. The user can review them in Settings > MCP servers.";
  const offAfter = after.includes(name);
  // 止めたいのに、この作業場所の個別の指定が優先されて止まらない案は出さない。
  if (scope !== "chat" && Object.hasOwn(rules.chat,name)) return "This conversation has its own setting. Use scope chat.";
  if (use === "off" && !offAfter) return "This folder's own setting for this server takes priority, so this would not turn it off here. Use scope project.";
  const offNow = now.includes(name);
  const opening = (offNow && !offAfter) || (scope === "shared" && use === "cli");
  return { source, provider: view.provider, scope, target: view.target, name, use, from, before: view.before,
    shared: (scope === "chat" && Object.hasOwn(rules.project,name) ? rules.project[name] : rules.shared[name]) === true ? "off" : "cli", offNow, offAfter, opening };
}

function applyUse(rules: McpRules, name: string, scope: McpScope, use: McpUse) {
  const next = { ...rules };
  if (use === "off") next[name] = true;
  else if (scope !== "shared" && use === "cli") next[name] = false;
  else delete next[name];
  return next;
}

export function nextRules(p: McpProposal): McpRules | null {
  const rules = rulesOf(p.provider, p.before);
  return rules && applyUse(rules[p.scope], p.name, p.scope, p.use);
}

/** 案を出した後に、この会話の作業場所が変わっていないか。前後の表示はその場所で計算している。 */
export function mcpSamePlace(p: McpProposal, office: Office) {
  const now = projectTarget(office);
  const was = p.target;
  if (!now || !was) return !now && !was && office.id === p.source.id;
  return now.id === was.id && now.createdAt === was.createdAt && now.workspace === was.workspace &&
    now.folderVisit === was.folderVisit && now.root === was.root;
}

const offerIds = new WeakMap<McpProposal, number>();
let offerCount = 0;
/** 画面のカードを案ごとに作り直すための番号（同じ名前の案が続いても前の状態を持ち越さない）。 */
export function mcpOfferKey(p: McpProposal) {
  let id = offerIds.get(p);
  if (id === undefined) offerIds.set(p, id = ++offerCount);
  return id;
}

/** 本人が確かめた案だけを保存する。保存の結果は設定画面と同じ言葉で返す。 */
export function saveMcpProposal(p: McpProposal, offices: Office[]) {
  const next = nextRules(p);
  if (!next) return "invalid";
  return saveMcpRules(p.provider, p.scope, p.target, offices, p.before, next);
}
