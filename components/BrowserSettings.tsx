"use client";

import { SettingGroup, SettingRow } from "@/components/SettingsLayout";
import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import {
  engineKey, profileKey, profiles, searchEngines, validTemplate, type BrowserPrefs,
} from "@/lib/web-address";
import { useBrowserSupport } from "@/lib/web-view";

const field = "min-w-0 max-w-full rounded-lg bg-[var(--color-surface)] p-1.5 text-xs text-[var(--color-text)]";

export function BrowserSettings({ settings, onChange }: {
  settings: BrowserPrefs;
  onChange: (patch: BrowserPrefs) => boolean;
}) {
  const { t } = useTranslation();
  const supported = useBrowserSupport();
  const engine = engineKey(settings.browserSearchEngine);
  const [unfinished, setUnfinished] = useState<{ engine: typeof engine; text: string }>();
  const template = settings.browserCustomSearchUrl ?? (unfinished?.engine === engine ? unfinished?.text : "") ?? "";
  const invalid = (!engine || engine === "custom" || !!template) && !validTemplate(template);
  return <>
    <SettingGroup item="browserLinkTarget" heading={<h4 id="web-heading">{t("web.title")}</h4>} className="set-fields">
      <fieldset aria-labelledby="web-heading" aria-describedby="web-link-hint" disabled={!supported}>
        <SettingRow item="browserLinkTarget">{t("settingsItem.browserLinkTarget")}
          <select data-testid="setting-browserLinkTarget" className={field}
            value={settings.browserLinkTarget === "app" ? "app" : "system"}
            onChange={(e) => onChange({ browserLinkTarget: e.target.value === "app" ? "app" : undefined })}>
            <option value="system">{t("web.system")}</option>
            <option value="app">{t("web.app")}</option>
          </select>
        </SettingRow>
        <SettingRow item="browserPulls">
          <input type="checkbox" role="switch" data-testid="setting-browserPulls" checked={settings.browserPulls === true}
            onChange={(e) => onChange({ browserPulls: e.target.checked || undefined })} />
          {t("settingsItem.browserPulls")}
        </SettingRow>
        <p className="text-[var(--color-secondary-text)]" id="web-link-hint">
          {supported === false ? t("web.notAvailable") : t("web.linkHint")}
        </p>
        <SettingRow item="browserFloating">{t("settingsItem.browserFloating")}
          <select data-testid="setting-browserFloating" className={field}
            value={settings.browserFloating === true ? "floating" : "side"}
            onChange={(e) => onChange({ browserFloating: e.target.value === "floating" || undefined })}>
            <option value="side">{t("web.side")}</option>
            <option value="floating">{t("web.floating")}</option>
          </select>
        </SettingRow>
        <SettingRow item="browserProfile">{t("settingsItem.browserProfile")}
          <select data-testid="setting-browserProfile" className={field}
            value={profileKey(settings.browserProfile)} aria-describedby="web-profile-hint"
            onChange={(e) => {
              const value = profileKey(e.target.value);
              onChange({ browserProfile: value === "default" ? undefined : value });
            }}>
            {profiles.map((key) => <option key={key} value={key}>{t("web.profile." + key)}</option>)}
          </select>
        </SettingRow>
        <p className="text-[var(--color-secondary-text)]" id="web-profile-hint">{t("web.profileHint")}</p>
        <SettingRow item="browserSearchEngine">{t("settingsItem.browserSearchEngine")}
          <select data-testid="setting-browserSearchEngine" className={field}
            value={engine ?? "custom"} onChange={(e) => {
              const key = engineKey(e.target.value);
              if (onChange({ browserSearchEngine: key === "duckduckgo" ? undefined : key })) setUnfinished(undefined);
            }}>
            {Object.entries(searchEngines).map(([key, [name]]) => <option key={key} value={key}>{name}</option>)}
            <option value="custom">{t("web.custom")}</option>
          </select>
        </SettingRow>
        <SettingRow item="browserCustomSearchUrl">{t("settingsItem.browserCustomSearchUrl")}
          <input dir="ltr" className={field + " flex-1 basis-48"} data-testid="setting-browserCustomSearchUrl"
            spellCheck={false} autoComplete="off" placeholder="https://example.org/?q=%s"
            aria-invalid={invalid} aria-describedby="web-template-hint" value={template}
            onChange={(e) => {
              const text = e.target.value;
              const complete = validTemplate(text);
              // 入力途中の文字や送信先として使えない値は保存しない。
              if (onChange({ browserCustomSearchUrl: complete ? text : undefined }))
                setUnfinished(complete || !text ? undefined : { engine, text });
            }} />
        </SettingRow>
        <p className="text-[var(--color-secondary-text)]" id="web-template-hint" role={invalid ? "alert" : undefined}>
          {t(invalid && (engine === "custom" || !engine) ? "web.invalidTemplate" : "web.templateHint")}
        </p>
      </fieldset>
    </SettingGroup>
    <SettingGroup item="pageRecording" heading={<h4 id="web-record">{t("web.record")}</h4>} className="set-fields">
      <fieldset data-testid="setting-pageRecording" tabIndex={-1} aria-labelledby="web-record" disabled={!supported}>
        {(["browserShowClicks", "browserShowKeys"] as const).map((key) =>
          <SettingRow item={key} key={key}>
            <input type="checkbox" role="switch" data-testid={"setting-" + key} checked={settings[key] === true}
              onChange={(e) => onChange({ [key]: e.target.checked || undefined })} />
            {t("settingsItem." + key)}
          </SettingRow>)}
        <p className="text-[var(--color-secondary-text)]">{t("record.inputs")}</p>
      </fieldset>
    </SettingGroup>
  </>;
}
