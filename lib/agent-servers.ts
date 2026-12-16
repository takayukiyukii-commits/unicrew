// T3 Code 64fe9a63 packages/contracts/src/agentTools.ts と
// apps/web/src/components/settings/mcpServerForm.logic.ts を端末内の登録と二段階の確認用に変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { preferencesPrefix, projectRoot, readProjectRaw, saveProjectSection, saveSharedSection, sectionPreferenceKey,
  type ProjectTarget } from "./project-preferences";
import type { McpProvider, McpScope, McpSnapshot } from "./agent-mcp";
import type { Office } from "./office/types";

export type ExtraTransport = { kind: "http" | "stdio"; value: string };
export type ExtraServer = ExtraTransport & { name: string };
export type SavedExtra = ExtraTransport & { id: string; enabled: boolean };
export type ExtraRules = Record<string, SavedExtra | { ref: string; enabled: boolean }>;
const names = /^[a-z][a-z0-9_-]{0,31}$/;
const id = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
export function extraPrefix(scope: McpScope) {
  return scope === "shared" ? "uc-all-" : "uc-project-";
}
export function extraSection(provider: McpProvider) {
  return provider === "claude" ? "mcp-added-claude" : "mcp-added-codex";
}
export function extraCommonKey(provider: McpProvider) {
  return preferencesPrefix + extraSection(provider) + ".all";
}

// CLI の登録と混同しないよう範囲を付ける。既存の記録を置き換えず別名を案内する。
export function extraName(scope: McpScope, slug: string) {
  return names.test(slug) ? extraPrefix(scope) + slug : null;
}
export function suggestExtra(scope: McpScope, slug: string, taken: ReadonlySet<string>) {
  const base = slug.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z]+/, "").replace(/-+$/, "").slice(0, 32) || "server";
  if (!taken.has(extraPrefix(scope) + base)) return base;
  for (let suffix = 2; ; suffix++) {
    const next = base.slice(0, 31 - String(suffix).length) + "-" + suffix;
    if (!taken.has(extraPrefix(scope) + next)) return next;
  }
}

// ヘッダー・引数・環境変数・URLの認証欄やクエリは受け取らない。値をログに残さない。
export function extraValue(kind: ExtraTransport["kind"], raw: string): string | null {
  if (typeof raw !== "string" || !raw || raw.length > 320 || raw.trim() !== raw ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}"'`<>|?#%]/u.test(raw)) return null;
  if (kind === "stdio") {
    if (/(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(raw)) return null;
    return /^([a-zA-Z]:[\\/][^:*.\\/][^:*]*\.exe|\/[^\\/:*][^\\:*]*)$/i.test(raw) ? raw : null;
  }
  if (kind !== "http" || !/^https?:\/\/(?:[a-zA-Z0-9.-]+|\[::1\])(?::[0-9]+)?(?:\/[a-zA-Z0-9._~/-]*)?$/.test(raw)) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && !["localhost", "[::1]", "127.0.0.1"].includes(u.hostname)) return null;
    return u.href === raw || u.href === raw + "/" ? u.href : null;
  } catch { return null; }
}

export function parseExtra(raw: McpSnapshot["shared"], scope: McpScope): ExtraRules | null {
  if (raw === null) return {};
  if (!raw || raw.length > 24000) return null;
  try {
    const rows: unknown = JSON.parse(raw);
    if (!rows || typeof rows !== "object" || Array.isArray(rows) || Object.keys(rows).length > 24) return null;
    const own = extraPrefix(scope);
    const shared = extraPrefix("shared");
    for (const [name, row] of Object.entries(rows)) {
      if (!row || typeof row !== "object" || Array.isArray(row) || typeof row.enabled !== "boolean") return null;
      if (Object.hasOwn(row, "ref")) {
        if (scope !== "project" || !name.startsWith(shared) || !names.test(name.slice(shared.length)) ||
          typeof row.ref !== "string" || !id.test(row.ref) || Object.keys(row).length !== 2) return null;
      } else if (!name.startsWith(own) || !names.test(name.slice(own.length)) || typeof row.id !== "string" ||
          !id.test(row.id) || Object.keys(row).length !== 4 || typeof row.value !== "string" ||
          extraValue(row.kind, row.value) !== row.value) return null;
    }
    return rows as ExtraRules;
  } catch { return null; }
}

export function extraSnapshot(provider: McpProvider, root?: string | null): McpSnapshot {
  return { shared: readProjectRaw(extraCommonKey(provider)), project: readProjectRaw(sectionPreferenceKey(root, extraSection(provider))) };
}

export function combinedExtra(common: ExtraRules, project: ExtraRules) {
  const rows: Record<string, SavedExtra> = {};
  for (const [name, row] of Object.entries(common)) {
    if (!("id" in row)) continue;
    const own = project[name];
    // 削除して同じ名前で追加し直した別の接続先には、以前の有効化を引き継がない。
    rows[name] = own && "ref" in own && own.ref === row.id ? { ...row, enabled: own.enabled } : row;
  }
  for (const [name, row] of Object.entries(project)) if ("id" in row) rows[name] = row;
  return rows;
}

export function activeExtra(data: McpSnapshot): ExtraServer[] | null {
  const common = parseExtra(data.shared, "shared");
  const project = parseExtra(data.project, "project");
  if (!common || !project) return null;
  const all = combinedExtra(common, project);
  const active = Object.keys(all).sort().filter((name) => all[name].enabled)
    .map((name) => ({ name, kind: all[name].kind, value: all[name].value }));
  return active.length <= 8 && JSON.stringify(active).length <= 3072 ? active : null;
}

export function officeExtra(office: Pick<Office, "workspace" | "worktree">, provider: string) {
  return provider === "claude" || provider === "codex" ? activeExtra(extraSnapshot(provider, projectRoot(office))) : [];
}

export function saveExtra(provider: McpProvider, scope: McpScope, target: ProjectTarget | undefined, offices: Office[],
  before: McpSnapshot, next: ExtraRules, repair = false) {
  const current = extraSnapshot(provider, target?.root);
  if (before.shared !== current.shared || before.project !== current.project) return "conflict";
  const parse = (raw: McpSnapshot["shared"]) => parseExtra(raw, scope);
  const raw = JSON.stringify(next);
  if (!parse(raw)) return "limit";
  // 共通設定の変更で上限を超えた場合も、オフにして減らす操作は続けられる。
  const after = { ...before, [scope]: raw };
  if (!repair && !activeExtra(after)) {
    const old = parse(before[scope]);
    if (!old || Object.entries(next).some(([k, r]) => r.enabled && !old[k]?.enabled)) return "limit";
  }
  if (scope === "project") return target ? saveProjectSection(extraSection(provider), parse, target, offices, before.project, next, repair) : "missing";
  return saveSharedSection(extraCommonKey(provider), parse, before.shared, next, repair);
}
