"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useState, useSyncExternalStore } from "react";
import { askUser } from "@/lib/ask-user";
import { agentMcpNames } from "@/lib/tauri";
import { mcpCommonKey, mcpSection, parseMcpRules, resolveMcp, saveMcpRules, validServer,
  type McpRules, type McpNames, type McpProvider } from "@/lib/agent-mcp";
import { useTranslation } from "@/lib/i18n";
import { agentTitle } from "@/lib/office/agents";
import { loadOffices } from "@/lib/office/store";
import { activeExtra, extraCommonKey, extraSection } from "@/lib/agent-servers";
import { chatPreferenceKey, type ToolScope, readProjectRaw, sameProjectTarget, sectionPreferenceKey, subscribePreferences, type ProjectTarget } from "@/lib/project-preferences";
import { McpServices } from "./McpAccess";
import { McpAdditions } from "./McpAdditions";
import { AgentIcon } from "./office/AgentIcon";

const field = "min-w-0 max-w-full rounded-md bg-[var(--color-surface)] px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]";
const link = "inline-block py-1 font-medium underline underline-offset-4 disabled:opacity-50";

export function McpSettings({ target }: { target?: ProjectTarget }) {
  const { t } = useTranslation();
  const [provider, setProvider] = useState<McpProvider>("claude");
  return <details className="min-w-0 text-xs [overflow-wrap:anywhere]">
    <summary data-testid="setting-mcpServers" className="cursor-pointer py-2 text-sm font-medium"><SettingTile item="mcpServers" />{t("settingsItem.mcpServers")}</summary>
    <div role="group" aria-label={t("mcpSettings.agent")} className="flex flex-wrap gap-2 py-1">
      {(["claude", "codex"] as const).map((p) => <button key={p} type="button" data-mcp-ai={p}
        className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 aria-pressed:bg-[var(--color-panel)] aria-pressed:font-bold aria-pressed:underline"
        aria-pressed={p === provider} onClick={() => setProvider(p)}>
        <AgentIcon provider={p} />{agentTitle(p)}
      </button>)}
    </div>
    <McpList key={JSON.stringify([provider, target])} provider={provider} target={target} />
  </details>;
}

function McpList({ provider, target }: { provider: McpProvider; target?: ProjectTarget }) {
  const { t } = useTranslation();
  const [scope, setScope] = useState<ToolScope>("shared");
  const [data, setData] = useState<McpNames>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("");
  const [count, setCount] = useState(12);
  const shared = useSyncExternalStore(subscribePreferences, () => readProjectRaw(mcpCommonKey(provider)), () => null);
  const project = useSyncExternalStore(subscribePreferences,
    () => readProjectRaw(sectionPreferenceKey(target?.root, mcpSection(provider))), () => null);
  const chat = useSyncExternalStore(subscribePreferences,
    () => readProjectRaw(chatPreferenceKey(target,mcpSection(provider))), () => null);
  const extra = useSyncExternalStore(subscribePreferences, () => readProjectRaw(extraCommonKey(provider)), () => null);
  const local = useSyncExternalStore(subscribePreferences,
    () => readProjectRaw(sectionPreferenceKey(target?.root,extraSection(provider))), () => null);
  const additions = scope === "chat" ? activeExtra({ shared:extra, project:local })?.map(r=>r.name) ?? [] : [];
  const before = { shared, project, chat };
  const common = parseMcpRules(provider, shared, "shared");
  const rules = parseMcpRules(provider, before[scope], scope);
  const disabled = resolveMcp(provider, scope === "chat" ? before : { shared,project });
  const parent = scope === "chat" ? { ...common, ...parseMcpRules(provider,project) } : common;
  const agent = agentTitle(provider);
  const names = [...new Set([...Object.keys(data?.entries ?? {}), ...Object.keys(rules ?? {}), ...Object.keys(parent ?? {}), ...additions])]
    .filter((name) => validServer(provider, name) && name.toLowerCase().includes(filter.trim().toLowerCase())).sort();
  const folder = scope === "chat" ? t("skillSettings.chat") : scope === "project" ? target?.root : undefined;
  const valid = () => !target || sameProjectTarget(target, loadOffices());
  const load = async () => {
    if (loading) return;
    setData(undefined);
    setNotice("");
    setError("");
    if (!valid()) { setError("projectPrefs.missing"); return; }
    setLoading(true);
    try {
      const list = await agentMcpNames(provider, target?.workspace);
      if (!valid()) { setError("projectPrefs.missing"); return; }
      if (!list?.entries || typeof list.entries !== "object" || Array.isArray(list.entries)) throw Error("MCP_NAMES_FAILED");
      setData(list);
    } catch {
      setError("mcpSettings.error");
    } finally { setLoading(false); }
  };
  const save = (next: McpRules, repair = false) => {
    if (scope === "chat" && (extra !== readProjectRaw(extraCommonKey(provider)) ||
      local !== readProjectRaw(sectionPreferenceKey(target?.root,extraSection(provider))))) return setNotice("projectPrefs.conflict");
    const result = saveMcpRules(provider, scope, target, loadOffices(), before, next, repair);
    setNotice(result === "limit" ? "mcpSettings.limit" : "projectPrefs." + result);
  };
  async function change(name: string, value: string) {
    if (!rules) return;
    const next = { ...rules };
    if (value === "inherit") delete next[name];
    else next[name] = value === "off";
    const wasOff = Object.hasOwn(rules, name) ? rules[name] : parent?.[name] === true;
    const nowOff = Object.hasOwn(next, name) ? next[name] : scope !== "shared" && parent?.[name] === true;
    if (wasOff && !nowOff && !await askUser(t("mcpSettings.enable", { agent, server: name }))) return;
    save(next);
  }
  return <div data-mcp-settings="" className="grid min-w-0 gap-2 p-1">
    <p>{t("mcpSettings.use")}</p>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <select data-mcp-scope="" aria-label={t("skillSettings.scope")} className={field} value={scope}
        onChange={(e) => { setScope(e.target.value as ToolScope); setNotice(""); }}>
        <option value="shared">{t("skillSettings.shared")}</option>
        {target && <option value="project">{t("skillSettings.project")}</option>}
        {target && <option value="chat">{t("skillSettings.chat")}</option>}
      </select>
      {folder && <bdi className="min-w-0">{folder}</bdi>}
      {disabled && <span>{t("mcpSettings.count", { n: scope !== "shared" ? disabled.length : Object.keys(common ?? {}).length })}</span>}
    </div>
    {!target && <p>{t("projectPrefs.empty")}</p>}
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <button type="button" className={link} disabled={loading} data-mcp-read="" onClick={() => void load()}>
        {t(loading ? "skillSettings.reading" : "mcpSettings.read")}</button>
      <span>{t("mcpSettings.local")}</span>
    </div>
    {error && <p role="alert">{t(error)}</p>}
    {notice && <p role={notice === "projectPrefs.saved" ? "status" : "alert"}>{t(notice)}</p>}
    {data?.partial && <p>{t("mcpSettings.partial")}</p>}
    {!disabled && <p role="alert">{t(!rules || !common || !parseMcpRules(provider, project) ? "projectPrefs.invalid" : "mcpSettings.limit")}</p>}
    {scope === "shared" && data?.canAdd && !data.partial && <McpServices provider={provider} data={data}/>}
    {scope === "chat" ? <p>{t("skillSettings.chatHint")}</p> : <McpAdditions key={scope} provider={provider} scope={scope} target={target} data={data}
      disabled={scope === "shared" && common ? Object.keys(common) : disabled} />}
    {(data || names.length || filter) ? <input type="search" className={field + " border border-[var(--color-border)]"}
      placeholder={t("mcpSettings.filter")} aria-label={t("mcpSettings.filter")} value={filter}
      onChange={(e) => { setFilter(e.target.value); setCount(12); }} /> : null}
    {data && !names.length && <p>{t("mcpSettings.empty")}</p>}
    {rules && names.slice(0, count).map((name) => {
      const row = data && Object.hasOwn(data.entries, name) ? data.entries[name] : undefined;
      const has = Object.hasOwn(rules, name);
      const inherited = scope === "shared" ? "mcpSettings.cli" : parent?.[name] === true ? "mcpSettings.off" : additions.includes(name) ? "projectPrefs.on" : "mcpSettings.cli";
      return <label key={name} className="flex min-w-0 flex-wrap items-center justify-between gap-1">
        <span className="min-w-0"><bdi className="font-medium">{name}</bdi> · {t(additions.includes(name) ? "mcpSettings.added" : !row ? "mcpSettings.unknown"
          : row.user && row.project ? "mcpSettings.both" : row.user ? "mcpSettings.user" : "mcpSettings.file")}
          {row?.disabledInCli && <> · {t("mcpSettings.configOff")}</>}
        </span>
        <select data-mcp-name={name} className={field} value={!has ? "inherit" : rules[name] ? "off" : "cli"}
          onChange={(e) => change(name, e.target.value)}>
          <option value="inherit">{scope === "shared" ? t(inherited) : t(scope === "chat" ? "skillSettings.inherit" : "projectPrefs.use", { value: t(inherited) })}</option>
          {scope !== "shared" && !additions.includes(name) && <option value="cli">{t("mcpSettings.cli")}</option>}
          <option value="off">{t("mcpSettings.off")}</option>
        </select>
      </label>;
    })}
    {names.length > count && <button type="button" className={link} onClick={() => setCount(count + 12)}>{t("skillSettings.more")}</button>}
    {(!rules || !!Object.keys(rules).length) && <button className={link + " justify-self-start"} type="button" onClick={async () => {
      if (await askUser(t("mcpSettings.reset", { scope: folder ?? t("skillSettings.shared"), agent }))) save({}, !rules);
    }}>{t(!rules ? "skillSettings.repair" : "skillSettings.restore")}</button>}
  </div>;
}
