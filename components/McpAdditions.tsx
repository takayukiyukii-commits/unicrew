"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useState, useSyncExternalStore } from "react";
import { McpAccess } from "./McpAccess";
import { addedService } from "@/lib/mcp-access";
import { askUser } from "@/lib/ask-user";
import { activeExtra, combinedExtra, extraCommonKey, extraName, extraPrefix, extraSection, extraValue, parseExtra,
  saveExtra, suggestExtra, type ExtraRules, type ExtraTransport } from "@/lib/agent-servers";
import type { McpNames, McpProvider, McpScope } from "@/lib/agent-mcp";
import { useTranslation } from "@/lib/i18n";
import { agentTitle } from "@/lib/office/agents";
import { loadOffices } from "@/lib/office/store";
import { readProjectRaw, sectionPreferenceKey, subscribePreferences, type ProjectTarget } from "@/lib/project-preferences";
import { pickEditorFile } from "@/lib/tauri";

const field = "min-w-0 max-w-full rounded-md bg-[var(--color-surface)] px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]";
const link = "inline-block py-1 font-medium underline underline-offset-4 disabled:opacity-50";

export function McpAdditions({ provider, scope, target, data, disabled }: {
  provider: McpProvider; scope: McpScope; target?: ProjectTarget; data?: McpNames; disabled: string[] | null;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<ExtraTransport["kind"]>("http");
  const [slug, setSlug] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [program, setProgram] = useState("");
  const [notice, setNotice] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [picking, setPicking] = useState(false);
  const shared = useSyncExternalStore(subscribePreferences, () => readProjectRaw(extraCommonKey(provider)), () => null);
  const project = useSyncExternalStore(subscribePreferences,
    () => readProjectRaw(sectionPreferenceKey(target?.root, extraSection(provider))), () => null);
  const before = { shared, project };
  const common = parseExtra(shared, "shared");
  const local = parseExtra(project, "project");
  const rules = scope === "shared" ? common : local;
  const records = combinedExtra(common ?? {}, scope === "shared" ? {} : local ?? {});
  const stale = Object.keys(rules ?? {}).filter((name) => {
    const rule = rules?.[name];
    const source = common?.[name];
    return rule && "ref" in rule && (!source || !("id" in source) || rule.ref !== source.id);
  });
  const label = scope === "shared" ? t("skillSettings.shared") : target?.root;
  const ready = !!data?.canAdd && !data.partial && !!disabled && !!common && !!rules;
  const external = new Set([...Object.keys(data?.entries ?? {}), ...(disabled ?? [])].map((name) => name.toLowerCase()));
  const agent = agentTitle(provider);

  function save(next: ExtraRules, repair = false) {
    const result = saveExtra(provider, scope, target, loadOffices(), before, next, repair);
    setNotice(result === "limit" ? "mcpAdd.limit" : "projectPrefs." + result);
    return result === "saved";
  }
  function add() {
    if (!ready || !rules || !label) return;
    const name = extraName(scope, slug.trim());
    if (!name) { setNotice("mcpAdd.hint"); return; }
    const taken = new Set([...external, ...Object.keys(records)]);
    if (taken.has(name)) {
      setSuggestion(suggestExtra(scope, slug, taken));
      setNotice("mcpAdd.taken");
      return;
    }
    const value = extraValue(kind, kind === "http" ? endpoint : program);
    if (!value) { setNotice(kind === "http" ? "mcpAdd.badUrl" : "mcpAdd.program"); return; }
    if (!save({ ...rules, [name]: { id: crypto.randomUUID(), kind, value, enabled: false } })) return;
    setEndpoint(""); setProgram(""); setSlug(""); setSuggestion("");
  }
  async function pick() {
    setPicking(true);
    setNotice("");
    try {
      const picked = await pickEditorFile(t("mcpAdd.pick"), null);
      if (picked) setProgram(picked);
    } catch { setNotice("mcpAdd.pickError"); } finally { setPicking(false); }
  }
  async function change(name: string, value: string) {
    const record = records[name];
    if (!record || !rules || !label) return;
    const next = { ...rules };
    if (value === "inherit") delete next[name];
    else if (name.startsWith(extraPrefix(scope))) next[name] = { ...record, enabled: value === "on" };
    else next[name] = { ref: record.id, enabled: value === "on" };
    const turnOn = value === "inherit" ? common?.[name]?.enabled : value === "on";
    if (turnOn && !record.enabled) {
      if (!ready || external.has(name)) { setNotice("mcpAdd.conflict"); return; }
      const info = [t("mcpAdd.allow", { agent, server: name }), label, record.value];
      if (record.kind === "stdio") info.push(t("mcpAdd.run"));
      if (!await askUser(info.join("\n\n"))) return;
    }
    save(next);
  }
  async function remove(name: string) {
    const row = rules?.[name];
    if (!row || !rules || !label || !await askUser([t("mcpAdd.remove", { server: name }), agent, label, "value" in row ? row.value : ""].join("\n"))) return;
    const next = { ...rules };
    delete next[name];
    save(next);
  }
  return <div className="grid min-w-0 gap-2" data-mcp-added="">
    {data && !data.canAdd && <p>{t("mcpAdd.local")}</p>}
    {(!common || !rules) && <p role="alert">{t("projectPrefs.invalid")}</p>}
    {rules && common && !activeExtra(before) && local && <p role="alert">{t("mcpAdd.limit")}</p>}
    {!rules && label && <button type="button" className={link + " justify-self-start"} onClick={async () => {
      if (await askUser(t("mcpAdd.repair", { scope: agent + " · " + label }))) save({}, true);
    }}>{t("skillSettings.repair")}</button>}
    {rules && Object.entries(records).map(([name, row]) => {
      const own = name.startsWith(extraPrefix(scope));
      const override = rules[name];
      const inherited = !own && (!override || !("ref" in override) || override.ref !== row.id);
      const clash = external.has(name);
      const access = ready && !clash ? addedService(provider, { name, kind: row.kind, value: row.value }) : null;
      return <div className="grid min-w-0 gap-1" key={name}>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
          <bdi className="min-w-0 font-medium">{name}</bdi>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <select data-mcp-extra={name} aria-label={t("mcpAdd.label", { name })} className={field}
              value={inherited ? "inherit" : row.enabled ? "on" : "off"} onChange={(e) => change(name, e.target.value)}>
              {!own && <option value="inherit" disabled={!!common?.[name]?.enabled && !row.enabled && (!ready || clash)}>
                {t("projectPrefs.use", { value: t(common?.[name]?.enabled ? "mcpAdd.on" : "mcpSettings.off") })}
              </option>}
              <option value="off">{t("mcpSettings.off")}</option>
              <option value="on" disabled={!ready || clash}>{t("mcpAdd.on")}</option>
            </select>
            {own && <button className={link} type="button" data-mcp-remove={name} aria-label={t("mcpAdd.delete", { name })}
              onClick={() => remove(name)}>{t("common.delete")}</button>}
          </div>
        </div>
        <bdi dir="ltr" className="min-w-0 select-text">{row.value}</bdi>
        {access && <McpAccess key={row.id} access={access}/>}
        {clash && <span role="alert">{t("mcpAdd.conflict")}</span>}
      </div>;
    })}
    {stale.map((name) => <div key={name}>{name} · {t("mcpAdd.stale")}{" "}
      <button type="button" className={link} onClick={() => remove(name)} aria-label={t("mcpAdd.delete", { name })}>{t("common.delete")}</button>
    </div>)}
    {(!data || ready) && <details className="min-w-0" data-mcp-add="">
      <summary className="cursor-pointer py-1 font-medium"><SettingTile item="mcpServers" />{t("mcpAdd.title")}</summary>
      {!data ? <p>{t("mcpAdd.load")}</p> : <div className="grid min-w-0 gap-2 py-1">
        <p>{t("mcpAdd.info")}</p>
        <label className="flex min-w-0 flex-wrap items-center gap-1">{t("mcpAdd.name")}
          <span className="ml-1">{extraPrefix(scope)}</span>
          <input data-mcp-slug="" className={field + " flex-1 border border-[var(--color-border)]"} placeholder="example" value={slug} spellCheck={false}
            autoComplete="off" onChange={(e) => { setSlug(e.target.value); setNotice(""); setSuggestion(""); }} />
        </label>
        <select className={field + " justify-self-start"} aria-label={t("mcpAdd.type")} data-mcp-kind="" value={kind}
          onChange={(e) => { setKind(e.target.value === "stdio" ? "stdio" : "http"); setNotice(""); }}>
          <option value="http">HTTP</option><option value="stdio">{t("mcpAdd.stdio")}</option>
        </select>
        {kind === "http" ? <>
          <label className="grid min-w-0 gap-1">{t("mcpAdd.url")}
            <input className={field + " border border-[var(--color-border)]"} type="url" data-mcp-url="" value={endpoint} spellCheck={false} autoComplete="off"
              onChange={(e) => { setEndpoint(e.target.value); setNotice(""); }} placeholder="https://example.org/mcp" />
          </label>
          <p>{t("mcpAdd.http")}</p>
        </> : <>
          <p>{t("mcpAdd.program")}</p>
          <button type="button" data-mcp-pick="" className={link + " justify-self-start"} disabled={picking}
            onClick={() => void pick()}>{t("mcpAdd.pick")}</button>
          {program && <bdi dir="ltr" className="min-w-0">{program}</bdi>}
        </>}
        <button data-mcp-save="" className={field + " justify-self-start font-medium underline underline-offset-4"} type="button" disabled={picking}
          onClick={add}>{t("mcpAdd.save")}</button>
      </div>}
    </details>}
    {notice && <div role={notice === "projectPrefs.saved" ? "status" : "alert"}>{t(notice)}
      {notice === "mcpAdd.taken" && suggestion && <button type="button" className={link + " ml-1"} data-mcp-suggest=""
        onClick={() => { setSlug(suggestion); setNotice(""); setSuggestion(""); }}>{t("mcpAdd.suggest", { name: suggestion })}</button>}
    </div>}
  </div>;
}
