// T3 Code 64fe9a63 packages/shared/src/agentTools.ts と projectSettings.ts の適用順を CLI ごとに分けた。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { chatPreferenceKey, sameProjectTarget, type ToolScope, type ToolOffice, preferencesPrefix, projectRoot, readProjectRaw, saveProjectSection, saveSharedSection, sectionPreferenceKey,
  type ProjectTarget } from "./project-preferences";
import type { Office } from "./office/types";
import { officeExtra } from "./agent-servers";

export type McpProvider = "claude" | "codex";
export type McpNames = {
  entries: Record<string, { user: boolean; project: boolean; disabledInCli: boolean; service?: "slack" | "docs" }>;
  partial: boolean;
  canAdd?: boolean;
};
export type McpRules = Record<string, boolean>;
type Raw = string | null | undefined;
export type McpScope = "shared" | "project";
export type McpSnapshot = Record<McpScope, Raw> & { chat?: Raw };
export function mcpSection(provider: McpProvider) {
  return provider === "claude" ? "mcp-claude" : "mcp-codex";
}
export function mcpCommonKey(provider: McpProvider) {
  return preferencesPrefix + mcpSection(provider) + ".all";
}

export function validServer(provider: McpProvider, name: string) {
  return !["constructor", "prototype", "__proto__"].includes(name) &&
    (provider === "claude" ? /^[a-zA-Z0-9_.:-]{1,100}$/ : /^[a-zA-Z0-9_-]{1,100}$/).test(name);
}

function fits(list: string[]) {
  return list.length <= 32 && list.join("").length <= 1024;
}
export function parseMcpRules(provider: McpProvider, raw: Raw, scope: ToolScope = "project"): McpRules | null {
  if (raw === null) return {};
  if (!raw || raw.length > 8192) return null;
  try {
    const rows: unknown = JSON.parse(raw);
    if (!rows || typeof rows !== "object" || Array.isArray(rows) || !fits(Object.keys(rows)) ||
        !Object.entries(rows).every(([name, off]) => validServer(provider, name) && typeof off === "boolean" && (scope !== "shared" || off))) return null;
    return rows as McpRules;
  } catch { return null; }
}

export function mcpSnapshot(provider: McpProvider, root?: string | null): McpSnapshot {
  return { shared: readProjectRaw(mcpCommonKey(provider)), project: readProjectRaw(sectionPreferenceKey(root, mcpSection(provider))) };
}

function offNames(provider: McpProvider, data: McpSnapshot) {
  const common = parseMcpRules(provider, data.shared, "shared");
  const override = parseMcpRules(provider, data.project);
  const chat = parseMcpRules(provider, "chat" in data ? data.chat : null);
  if (!common || !override || !chat) return null;
  // 名前には大文字の違いがある。別のサーバーをオンにしないよう完全一致で判断する。
  const rows = { ...common, ...override, ...chat };
  return Object.keys(rows).filter((name) => rows[name]).sort();
}

export function resolveMcp(provider: McpProvider, data: McpSnapshot) {
  const off = offNames(provider, data);
  return off && fits(off) ? off : null;
}

export function mcpList(office: ToolOffice, provider: string) {
  if (provider !== "claude" && provider !== "codex") return [];
  return resolveMcp(provider,{ ...mcpSnapshot(provider,projectRoot(office)),
    chat:readProjectRaw(chatPreferenceKey(office,mcpSection(provider))) });
}

export function mcpSession(office: ToolOffice, provider: string) {
  const off = mcpList(office, provider);
  const added = officeExtra(office, provider);
  if (!off || !added) return null;
  const chat = provider === "claude" || provider === "codex"
    ? parseMcpRules(provider,readProjectRaw(chatPreferenceKey(office,mcpSection(provider)))) : {};
  if (!chat) return null;
  // 追加した接続先は会話単位で一時停止できる。停止中の接続先を新たに起動することはない。
  // 後から同名の CLI 設定が増えても、利用者が止めた名前の指定は残す。
  const disabled = off;
  const extra = added.filter(item => chat[item.name] !== true);
  if (extra.some(({ name }) => disabled.includes(name))) return null;
  // この照合値は実行中の接続にだけ保持し、会話や再開用の履歴に書かない。
  const key = disabled.length || extra.length ? JSON.stringify([disabled, extra]) : undefined;
  return { disabled, extra, key };
}

export function mcpKey(office: ToolOffice, provider: string) {
  const session = mcpSession(office, provider);
  return session === null ? null : session.key;
}

function sharedOverLimit(provider: McpProvider, shared: string): "limit" | "failed" | null {
  const head = preferencesPrefix + mcpSection(provider) + ".";
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(head) || key === mcpCommonKey(provider)) continue;
      const project = localStorage.getItem(key);
      // 読めない記録は、もともと設定画面で直す対象なので、ここでは数えない。
      if (!parseMcpRules(provider, project)) continue;
      if (!resolveMcp(provider, { shared, project })) return "limit";
    }
    return null;
  } catch { return "failed"; }
}

export function saveMcpRules(provider: McpProvider, scope: ToolScope, target: ProjectTarget | undefined, offices: Office[],
  before: McpSnapshot, next: McpRules, repair = false) {
  const current = mcpSnapshot(provider, target?.root);
  const key = chatPreferenceKey(target,mcpSection(provider));
  if ("chat" in before && readProjectRaw(key) !== before.chat) return "conflict";
  if (before.shared !== current.shared || before.project !== current.project) return "conflict";
  const parse = (raw: Raw) => parseMcpRules(provider, raw, scope);
  const raw = JSON.stringify(next);
  if (scope === "shared" && Object.values(next).includes(false)) return "invalid";
  if (!parse(raw)) return "limit";
  // 上限を超えていても、止める名前を増やさない変更（戻す操作）は続けられる。
  const after = { ...before, [scope]: raw };
  const was = offNames(provider, before);
  const grows = !was || !!offNames(provider, after)?.some((name) => !was.includes(name));
  if (!repair && grows && !resolveMcp(provider, after)) return "limit";
  // 共通の指定は、ほかのフォルダの個別の指定とも重なる。止める名前を足すときは、どこかで上限を超えるなら保存しない。
  const old = parse(before.shared);
  if (scope === "shared" && !repair && (!old || Object.keys(next).some((name) => old[name] !== true))) {
    const over = sharedOverLimit(provider, raw);
    if (over) return over;
  }
  if (scope === "chat") {
    if (!target || !key || !sameProjectTarget(target,offices)) return "missing";
    return saveSharedSection(key,parse,before.chat,next,repair);
  }
  if (scope === "project") return target ? saveProjectSection(mcpSection(provider), parse, target, offices, before.project, next, repair) : "missing";
  return saveSharedSection(mcpCommonKey(provider), parse, before.shared, next, repair);
}
