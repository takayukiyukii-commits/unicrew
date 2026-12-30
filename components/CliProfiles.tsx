"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { HIDDEN_PROVIDERS } from "@/lib/types";
import { cliProfiles, type CliChange, type CliEntry, type CliProvider } from "@/lib/tauri";
import { ApiRegistration } from "./VoiceDestinations";
import { startupDescriptions, startupOptions, type StartupOption } from "@/lib/office/cli-startup";
import { availableCliEntries, validGoogleProject, profileProvider } from "@/lib/office/cli-profile";
import { agentTitle } from "@/lib/office/agents";
import { forgetUsage } from "@/lib/office/usage-watch";

const success = { list:"", check:"signedIn", add:"saved", forget:"forgot", login:"started" };
const errors: Record<string,string> = {
  CLI_PROFILE_KEY:"cloudFailed", CLI_PROFILE_PAID:"cloudFailed", CLI_PROFILE_EMPTY:"empty",
  BUSY:"busy", CLI_PROFILE_LOGIN:"offline", CLI_PROFILE_PROGRAM:"program", CLI_PROFILE_DUPLICATE:"duplicate",
};
const button = "rounded-md border border-[var(--color-border)] px-2.5 py-1.5 hover:bg-black/5 disabled:opacity-50";
const field = "rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5";

// 設定フォルダと実行ファイルは OS の画面で選ぶ。ここには登録名と操作結果だけを返す。
export function CliProfiles() {
  const { t } = useTranslation();
  const [list,setList] = useState<CliEntry[]>([]);
  const [provider,setProvider] = useState<CliProvider>("codex");
  const [name,setName] = useState("");
  const [custom,setCustom] = useState(false);
  const [startup,setStartup] = useState<StartupOption[]>([]);
  const [method,setMethod] = useState<"gemini"|"platform">("gemini");
  const [project,setProject] = useState("");
  const [region,setRegion] = useState("global");
  const showGoogle = !HIDDEN_PROVIDERS.has("antigravity");
  const google = showGoogle && provider === "antigravity";
  const target = !google ? undefined : method === "gemini" ? {kind:"gemini" as const} :
    {kind:"platform" as const, project, location:region};
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const valid = /^[\p{L}\p{N} ._・（）()-]{1,24}$/u.test(name.trim()) &&
    (!google || method==="gemini" || validGoogleProject(project,region));
  async function change(request:CliChange, label?:string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    const prefix = label ? label + " · " : "";
    try {
      const rows = availableCliEntries(await cliProfiles(request));
      setList(rows);
      if (request.action === "add") { setName(""); setCustom(false); setStartup([]); setProject(""); setRegion("global"); }
      if (request.action !== "list") {
        const key = request.provider === "antigravity" && request.action === "check" ? "cloudReady" : success[request.action];
        setNotice(prefix + t("cliProfiles." + key));
        forgetUsage();
        window.dispatchEvent(new Event("unicrew:cli-profiles-changed"));
      }
    } catch (err) {
      const key = String(err).replace(/^Error: /,"");
      if (request.action === "list") setList([]);
      if (key !== "CLI_PROFILE_CANCEL")
        setNotice(prefix + t("cliProfiles." + (request.action === "check" && request.provider==="antigravity" ?
            "cloudFailed" : Object.hasOwn(errors,key) ? errors[key] : "failed")));
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return <details className="rounded-lg border border-[var(--color-border)] px-3 py-2 text-xs" data-cli-profiles=""
    onToggle={e => { if (e.currentTarget.open) void change({action:"list"}); }}>
    <summary className="cursor-pointer text-[13px] font-semibold" data-testid="setting-cliProfiles"><SettingTile item="cliProfiles" />{t("settingsItem.cliProfiles")}</summary>
    <div className="mt-2 space-y-2 leading-relaxed">
      <p>{t("cliProfiles.help")}</p>
      <p className="text-[var(--color-muted)]">{t("cliProfiles.privacy")}</p>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        {list.filter(p=>!HIDDEN_PROVIDERS.has(p.provider)).map(p => <div key={p.id} data-cli-account={p.provider} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-2">
          <div className="min-w-0 [overflow-wrap:anywhere]"><strong>{agentTitle(p.provider)} · {p.name}</strong>
            {p.billing && <p>{p.billing==="gemini" ? "Gemini API" : "Google Cloud"} · {t("cliProfiles.billed")}</p>}
            {p.startup?.map(id=><p className="text-xs" key={id}>{startupDescriptions[id]}</p>)}
            {p.custom && <p className="text-[var(--color-muted)]">{t("cliProfiles.chosen")}</p>}</div>
          <div className="flex flex-wrap gap-1.5">{(["check","login","forget"] as const).filter(action=>!p.billing || action!=="login").map(action =>
            <button type="button" key={action} data-cli-action={action} className={button}
              onClick={() => void change({action,id:p.id,provider:p.provider},agentTitle(p.provider) + " · " + p.name)}>
              {t("cliProfiles." + (p.billing && action==="check" ? "cloudCheck" : action))}
            </button>)}</div>
        </div>)}
        <div className="flex flex-wrap items-end gap-2 border-t border-[var(--color-border)] pt-2">
          <label className="grid gap-1">{t("cliProfiles.ai")}
            <select data-cli-provider="" className={field} value={provider} onChange={e=>{if(profileProvider(e.target.value)){
                setProvider(e.target.value); setCustom(false); setStartup([]);
              }}}>
              <option value="codex">Codex</option><option value="claude">Claude</option>{showGoogle && <option value="antigravity">Antigravity</option>}
            </select>
          </label>
          <label className="grid min-w-0 flex-1 gap-1">{t("cliProfiles.name")}
            <input data-cli-name="" className={field + " min-w-0"} autoComplete="off" value={name} maxLength={24}
              placeholder={t("cliProfiles.hint")} onChange={e=>setName(e.target.value)} />
          </label>
        </div>
        <p className="text-[var(--color-muted)]">{t("cliProfiles.invalid")}</p>
        {google ? <div className="space-y-2" data-cli-google="">
          <p>{t("cliProfiles.google")}</p>
          <label className="grid gap-1">{t("cliProfiles.method")}
            <select data-google-method="" className={field + " w-full"} value={method}
              onChange={e=>setMethod(e.target.value==="platform" ? "platform" : "gemini")}>
              <option value="gemini">Gemini API</option><option value="platform">Google Cloud</option>
            </select>
          </label>
          {method==="gemini" ? <ApiRegistration slot="gemini" disabled={busy} /> : <>
            <label className="grid gap-1">{t("cliProfiles.project")}
              <input data-google-project="" type="text" className={field + " min-w-0"} value={project}
                maxLength={30} autoComplete="off" spellCheck={false} onChange={e=>setProject(e.target.value)} />
            </label>
            <label className="grid gap-1">{t("cliProfiles.location")}
              <input data-google-location="" type="text" className={field + " min-w-0"} value={region}
                maxLength={35} autoComplete="off" spellCheck={false} onChange={e=>setRegion(e.target.value)} />
            </label>
            <p>{t("cliProfiles.platform")}</p>
          </>}
        </div> : <details key={provider} data-cli-advanced="">
          <summary className="cursor-pointer py-1 font-medium"><SettingTile item="cliProfiles" />{t("cliProfiles.advanced")}</summary>
          <div className="mt-1 space-y-2 [overflow-wrap:anywhere]">
            <label className="flex items-start gap-2">
              <input type="checkbox" role="switch" checked={custom} className="mt-1" data-cli-custom=""
                onChange={e=>setCustom(e.target.checked)} />{t("cliProfiles.custom")}
            </label>
            <p className="text-xs text-[var(--color-muted)]">{t("cliProfiles.startup")}</p>
            {startupOptions(provider).map(id=><label key={id} className="flex items-start gap-2">
              <input type="checkbox" role="switch" className="mt-1" data-cli-option={id} checked={startup.includes(id)}
                onChange={e=>setStartup(e.target.checked?[...startup,id]:startup.filter(key=>key!==id))} />
              <span className="min-w-0">{t("cliProfiles."+id)}
                <code className="block text-xs text-[var(--color-muted)]">{startupDescriptions[id]}</code>
              </span>
            </label>)}
          </div>
        </details>}
        <button type="button" data-cli-action="add" className={button} disabled={!valid || list.length>=16}
          onClick={() => void change({ action:"add",name:name.trim(),custom:!google && custom,provider,...(target && {google:target}), ...(!google && startup.length ? {startup} : {}) })}>{t("cliProfiles.add")}</button>
      </fieldset>
      <p role="status" className="[overflow-wrap:anywhere]">{busy ? t("cliProfiles.wait") : notice}</p>
    </div>
  </details>;
}
