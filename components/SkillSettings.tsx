"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useId, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { disabledSkills, parseSkillRules, saveSkills, setSkillChoice, skillChoice, validSkillName, type SkillState } from "@/lib/agent-skills";
import { useSkillRules } from "@/lib/use-skill-rules";
import { useTranslation } from "@/lib/i18n";
import { loadOffices } from "@/lib/office/store";
import { type ToolScope, sameProjectTarget, type ProjectTarget } from "@/lib/project-preferences";
import { referenceNames } from "@/lib/tauri";

const link = "inline-block py-1 font-medium underline underline-offset-4 disabled:opacity-50";
const field = "min-w-0 max-w-full rounded-md bg-[var(--color-panel)] px-2 py-1.5";

export function SkillSettings({ target }: { target?: ProjectTarget }) {
  const { t } = useTranslation();
  const hintId = useId();
  const [scope, setScope] = useState<ToolScope>("shared");
  const snap = useSkillRules(target?.root,target);
  const [list, setList] = useState<string[]>([]);
  const [notice, setNotice] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [count, setCount] = useState(12);
  const shared = parseSkillRules(snap.shared);
  const project = parseSkillRules(snap.project);
  const chat = parseSkillRules(snap.chat);
  const rules = scope === "chat" ? chat : scope === "shared" ? shared : project;
  const inherited = shared && project && disabledSkills(shared,project);
  const wasOff = (name:string) => scope === "chat"
    ? inherited?.some(n=>n.toLowerCase() === name.toLowerCase()) : shared && skillChoice(shared,name) === "off";
  const scopeName = scope === "chat" ? t("skillSettings.chat") : scope === "shared" ? t("skillSettings.shared") : target?.root ?? "";
  const names = new Map<string, string>();
  const add = (name: string) => names.set(name.toLowerCase(), name);
  const q = filter.trim();
  if (q && validSkillName(q)) add(q);
  list.forEach(add);
  Object.keys(shared ?? {}).forEach(add);
  if (scope !== "shared") Object.keys(project ?? {}).forEach(add);
  if (scope === "chat") Object.keys(chat ?? {}).forEach(add);
  const choices = [...names.values()].filter((name) => name.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(b.toLowerCase() === q.toLowerCase()) - Number(a.toLowerCase() === q.toLowerCase())
      || Number(skillChoice(rules ?? {}, b) !== "inherit") - Number(skillChoice(rules ?? {}, a) !== "inherit") || a.localeCompare(b));
  const offCount = scope === "chat" ? snap.disabled?.length : scope === "project" ? inherited?.length : Object.keys(shared ?? {}).length;
  const read = async () => {
    if (!target?.workspace || loading) return;
    setNotice(undefined);
    if (!sameProjectTarget(target, loadOffices())) { setStatus("projectPrefs.missing"); return; }
    setLoading(true);
    try {
      const results = await Promise.allSettled((["claude", "codex"] as const).map((kind) => referenceNames(target.workspace!, "", kind)));
      if (!sameProjectTarget(target, loadOffices())) { setStatus("projectPrefs.missing"); return; }
      const values = results.flatMap((r) => r.status === "fulfilled" && Array.isArray(r.value?.entries) ? [r.value] : []);
      const entries = values.flatMap((v) => v.entries).filter((v) => v.kind === "project" || v.kind === "user");
      const unique = entries.map((v) => v.name).filter((n) => typeof n === "string" && validSkillName(n));
      setList([...new Set(unique)]);
      setStatus(values.length < 2 ? "skillSettings.failed" : values.some((v) => v.truncated) || unique.length < entries.length ? "skillSettings.truncated" : undefined);
    } finally { setLoading(false); }
  };
  const change = (name?: string, value?: SkillState) => {
    const next = name && value && rules ? setSkillChoice(rules, name, value) : {};
    if (!next) { setNotice("skillSettings.limit"); return; }
    const result = saveSkills(scope, target, loadOffices(), snap, next, !rules && !name);
    setNotice(result === "limit" ? "skillSettings.limit" : "projectPrefs." + result);
  };
  return <details className="min-w-0 text-xs [overflow-wrap:anywhere]">
    <summary data-testid="setting-agentSkills" className="cursor-pointer py-2 text-sm font-medium"><SettingTile item="agentSkills" />
      {t("settingsItem.agentSkills")}
      {!!snap.disabled?.length && <span className="ms-2 text-xs">{t("skillSettings.count", { n: snap.disabled.length })}</span>}
    </summary>
    <div className="grid min-w-0 gap-2 p-1" data-skill-settings="">
      <p>{t("skillSettings.use")} {t("skillSettings.note")}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <select data-skill-scope="" className={field} aria-label={t("skillSettings.scope")} value={scope}
          onChange={(e) => { setScope(e.target.value as ToolScope); setNotice(undefined); }}>
          <option value="shared">{t("skillSettings.shared")}</option>
          {target && <option value="project">{t("skillSettings.project")}</option>}
          {target && <option value="chat">{t("skillSettings.chat")}</option>}
        </select>
        {scope === "project" && <bdi className="min-w-0">{scopeName}</bdi>}
        {offCount != null && <span>{t("skillSettings.count", { n: offCount })}</span>}
      </div>
      {scope === "chat" && <p>{t("skillSettings.chatHint")}</p>}
      {!target && <p>{t("projectPrefs.empty")}</p>}
      {notice && <p role={notice === "projectPrefs.saved" ? "status" : "alert"}>{t(notice)}</p>}
      {rules && <>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <input type="search" data-skill-search="" className={field + " flex-1 basis-48"} maxLength={128}
            placeholder={t("skillSettings.search")} aria-label={t("skillSettings.search")} value={filter}
            onChange={(e) => { setFilter(e.target.value); setCount(12); setNotice(undefined); }} />
          {target?.workspace && <>
            <button type="button" className={link} title={t("skillSettings.hint")}
              aria-describedby={hintId} disabled={loading} onClick={() => void read()}>
              {t(loading ? "skillSettings.reading" : "skillSettings.load")}</button>
            <span id={hintId} className="sr-only">{t("skillSettings.hint")}</span>
          </>}
        </div>
        {status && <p role="status">{t(status)}</p>}
        {!choices.length && <p>{t(q ? "skillSettings.unsupported" : "skillSettings.none")}</p>}
        {choices.slice(0, count).map((name) => {
          const choice = skillChoice(rules, name);
          return <label key={name} className="flex min-w-0 flex-wrap items-center justify-between gap-1 py-0.5">
            <bdi className="min-w-0">{name}</bdi>
            <select data-skill-name={name} value={choice} className={field} onChange={(e) => change(name, e.target.value as SkillState)}>
              <option value="inherit">{scope === "shared" ? t("skillSettings.cli") : t(scope === "chat" ? "skillSettings.inherit" : "projectPrefs.use",
                { value: t(wasOff(name) ? "projectPrefs.off" : "projectPrefs.on") })}</option>
              {scope !== "shared" && <option value="cli">{t("skillSettings.cli")}</option>}
              <option value="off">{t("projectPrefs.off")}</option>
            </select>
          </label>;
        })}
        {choices.length > count && <button className={link} type="button" onClick={() => setCount(count + 12)}>{t("skillSettings.more")}</button>}
      </>}
      {(!shared || !project || !chat) && <p role="alert">{t("projectPrefs.invalid")}</p>}
      {shared && project && chat && !snap.disabled && <p role="alert">{t("skillSettings.limit")}</p>}
      {(!rules || !!Object.keys(rules).length) && <button type="button" className={link + " justify-self-start"} onClick={async () => {
        if (await askUser(t("skillSettings.confirm", { name: scopeName }))) change();
      }}>{t(rules ? "skillSettings.restore" : "skillSettings.repair")}</button>}
    </div>
  </details>;
}
