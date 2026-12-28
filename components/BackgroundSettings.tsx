"use client";

import { SettingGroup, SettingRow } from "@/components/SettingsLayout";
import { useEffect, useId, useRef, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { activityChoice, activityPolicy, grantFor, grants, profiles, replaceGrant, sameGrant, validSeconds,
  type Activity, type FetchGrant, type Profile } from "@/lib/background-activity";
import { activeFolder, type BackgroundStatus } from "@/lib/use-background-fetch";
import { isTauri, planWorktreeOrigin } from "@/lib/tauri";
import { loadSettings } from "@/lib/storage";
import { showToast } from "@/lib/toast";
import { useTranslation } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";

export type ActivityView = { id: string | null; workspace: string | null; status?: BackgroundStatus };
type Props = {
  settings: AppSettings;
  view?: ActivityView;
  save: (next: AppSettings, base?: AppSettings) => boolean;
};
const field = "max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[var(--color-text)]";
const row = "flex flex-wrap items-center justify-between gap-2";
const detail = "text-xs text-[var(--color-muted)] [overflow-wrap:anywhere]";
const action = "rounded-md py-1 font-medium underline underline-offset-2 disabled:no-underline disabled:opacity-50";

function Seconds({ seconds, set }: { seconds: number; set: (n: number) => void }) {
  const { t } = useTranslation();
  const hint = useId();
  const [draft, setDraft] = useState<string>();
  const valid = draft === undefined || (/^\d+$/.test(draft) && validSeconds(Number(draft)));
  const commit = () => {
    if (draft === undefined) return;
    if (valid && Number(draft) !== seconds) set(Number(draft));
    if (!valid) showToast(t("background.invalid"), "error");
    setDraft(undefined);
  };
  return <div>
    <label className={row}>
      {t("background.seconds")}
      <input data-fetch-seconds="" className={field + " w-24"} type="number" min={0} max={86400} step={1}
        value={draft ?? seconds} aria-describedby={hint} aria-invalid={!valid}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape" && draft !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            setDraft(undefined);
          }
        }} />
    </label>
    <p className={detail} id={hint}>{t("background.range")}</p>
  </div>;
}

export function BackgroundSettings({ settings, view, save }: Props) {
  const { t, locale } = useTranslation();
  const policy = activityPolicy(settings);
  const custom = activityChoice(policy, "custom");
  const { workspace, id, status } = view ?? {};
  const [checking, setChecking] = useState(false);
  const stamp = useRef(0);
  useEffect(() => () => { stamp.current++; }, []);
  const allowed = grants(settings);
  const ready = isTauri() && !!id && !!workspace;
  const timing = policy.seconds ? t("background.autoTime", { n: policy.seconds }) : t("background.off");
  const set = (next: Activity | undefined) => {
    if (!save({ ...settings, backgroundActivity: next })) showToast(t("settings.saveFailed"), "error");
  };
  const describe = (item: FetchGrant) => t("background.remote", {
    local: item.local, remote: item.remote, branch: item.branch,
  });
  const allow = (base: AppSettings, folder: string, next?: FetchGrant) => {
    const backgroundGit = replaceGrant(base, folder, next);
    if (!save({ ...base, backgroundGit }, base)) showToast(t("settings.saveFailed"), "error");
    else if (next) showToast(t("background.confirmed"));
  };
  const check = async () => {
    if (!ready || !workspace || !id || checking || !policy.seconds) return;
    const token = ++stamp.current;
    setChecking(true);
    try {
      // ここではネットワークに接続せず、手元の設定から取得先を確かめる。
      const next = grantFor(workspace, await planWorktreeOrigin(workspace));
      if (token !== stamp.current) return;
      if (!next) return showToast(t("background.unavailable"), "error");
      const current = () => activeFolder(id, workspace, next.local) &&
        JSON.stringify(activityPolicy(loadSettings())) === JSON.stringify(policy);
      if (!current()) return showToast(t("background.changed"), "error");
      if (!await askUser(t("background.approve", { folder: workspace, target: describe(next), timing }))) return;
      if (token !== stamp.current || !current()) return showToast(t("background.changed"), "error");
      // 同時に別の場所で取り消した許可を復活させない。
      allow(loadSettings(), workspace, next);
    } catch {
      if (stamp.current === token) showToast(t("background.unavailable"), "error");
    } finally {
      if (stamp.current === token) setChecking(false);
    }
  };
  return <>
    <section data-background-settings="" className="space-y-3 p-3 text-[13px]">
      <SettingRow item="backgroundActivity" className={row + " font-semibold"}>
        {t("settingsItem.backgroundActivity")}
        <select className={field} data-testid="setting-backgroundActivity" value={policy.profile}
          onChange={(event) => set(activityChoice(policy, event.target.value as Profile))}>
          {profiles.map((name) => <option key={name} value={name}>{t(`background.${name}`)}</option>)}
        </select>
      </SettingRow>
      <p className={detail} data-activity-timing="">{timing} · {policy.minutes ?
        t("background.aiTime", { n: policy.minutes }) : t("background.aiOff")}</p>
      {policy.profile === "custom" && custom?.profile === "custom" && <>
        <Seconds key={policy.seconds} seconds={policy.seconds} set={(seconds) => set({ ...custom, seconds })} />
        {(["pauseBattery", "pauseSaving"] as const).map((key) => <label key={key} className={row}>
          {t(key === "pauseBattery" ? "background.whenBattery" : "background.whenSaving")}
          <input type="checkbox" role="switch" data-pause={key} checked={custom[key]}
            onChange={(event) => set({ ...custom, [key]: event.target.checked })} />
        </label>)}
      </>}
      <p className={detail}>{t(typeof navigator !== "undefined" && /win/i.test(navigator.platform) ?
        "background.pause" : "background.otherPC")}</p>
    </section>
    <SettingGroup item="backgroundGit" heading={<h4 data-testid="setting-backgroundGit" tabIndex={-1}>{t("settingsItem.backgroundGit")}</h4>} className="space-y-2 text-[13px]">
      <div className={row}>
        <button type="button" data-grant-fetch="" className={action} disabled={checking || !ready || !policy.seconds}
          onClick={() => void check()}>{t("background.check")}</button>
      </div>
      <p className={detail}>{t(ready ? "background.note" : "background.without")}</p>
      {allowed.map((item, index) => <div key={index} data-fetch-grant="" className={row}>
        <div className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">
          <bdi dir="ltr" className="block">{item.workspace}</bdi>
          <bdi dir="ltr" className={detail}>{describe(item)}</bdi>
          {policy.seconds > 0 && status && sameGrant(item, status.target) &&
            <p className={detail} data-fetch-status="">{status.result === "updated"
              ? t("background.updated", { time: new Date(status.time).toLocaleTimeString(locale) })
              : t(`background.${status.result}`)}</p>}
        </div>
        <button type="button" className={action} onClick={() => allow(loadSettings(), item.workspace)}>
          {t("background.remove")}
        </button>
      </div>)}
    </SettingGroup>
  </>;
}
