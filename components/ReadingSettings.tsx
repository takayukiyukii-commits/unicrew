"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useId, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { fontRoles, fontSize, fontStack, localFontName, textSizes, type FontRole, type ReadingSettings as Reading } from "@/lib/reading";

type Props = { settings: Reading; change: (patch: Reading) => void };
const bodyFamilies = ["Segoe UI", "Yu Gothic UI", "Meiryo UI", "Yu Mincho", "Hiragino Sans", "Arial", "Georgia", "Noto Sans JP"];
const fixedFamilies = ["Consolas", "Cascadia Mono", "Menlo", "Courier New", "BIZ UDGothic", "Noto Sans Mono"];
const control = "rounded-lg min-w-0 max-w-full bg-[var(--color-surface)] px-2 py-2 focus-visible:outline-2 focus-visible:outline-[var(--color-panel-accent)]";
const example = "const itinerary = [\"Kyoto\", \"Uji\", \"Nara\", \"Osaka\", \"Kobe\"];";

function FontRow({ role, settings, change }: Props & { role: FontRole }) {
  const { t } = useTranslation();
  const key = `${role}Font` as const;
  const sizeKey = `${role}Size` as const;
  const current = localFontName(settings[key]);
  const size = fontSize(role, settings[sizeKey]);
  const { min, max, regular } = textSizes[role];
  const [draft, setDraft] = useState<string | null>(null);
  const input = draft ?? current;
  const face = localFontName(input);
  const invalid = !!input.trim() && !face;
  const id = useId();
  const mono = role === "code" || role === "terminal";
  const title = t("settingsItem." + key);
  const save = () => {
    if (draft === null || invalid) return;
    if (face !== current) change({ [key]: face || undefined });
    setDraft(null);
  };
  return <div className="space-y-1.5" data-font-row={role}>
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-[2_1_11rem]">{title}
        <input className={control + " mt-1 block w-full"} data-testid={"setting-" + key}
          list={id} value={input} placeholder={t("reading.default")} autoComplete="off" spellCheck={false}
          maxLength={80} aria-invalid={invalid} aria-describedby={invalid ? id + "-err" : "reading-help"}
          onChange={(e) => setDraft(e.target.value)} onBlur={save}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") { event.preventDefault(); save(); }
            if (event.key === "Escape" && draft !== null) {
              event.preventDefault();
              event.stopPropagation();
              setDraft(null);
            }
          }} />
      </label>
      <datalist id={id}>{(mono ? fixedFamilies : bodyFamilies).map((v) => <option key={v} value={v} />)}</datalist>
      <label className="min-w-0 flex-[1_1_8rem]">{t("settingsItem." + sizeKey)}
        <select className={control + " mt-1 block w-full"} data-testid={"setting-" + sizeKey} value={size}
          onChange={(e) => {
            const value = Number(e.target.value);
            change({ [sizeKey]: value === regular && role !== "terminal" ? undefined : value });
          }}>
          {Array.from({ length: max - min + 1 }, (_, i) => min + i).map((v) =>
            <option key={v} value={v}>{v} px{v === regular ? " · " + t("reading.default") : ""}</option>)}
        </select>
      </label>
      {(current || draft !== null || size !== regular) && <button type="button" className="py-2 text-xs underline"
        aria-label={t("reading.restore", { label: title })}
        onClick={() => {
          setDraft(null);
          change({ [key]: undefined, [sizeKey]: role === "terminal" ? regular : undefined });
        }}>{t("appearance.reset")}</button>}
    </div>
    {invalid && <div id={id + "-err"} role="alert">{t("reading.invalid")}</div>}
    <div aria-hidden className="min-w-0 overflow-auto px-2 py-1 leading-relaxed"
      style={{ fontFamily: fontStack(role, invalid ? current : face), fontSize: size }} data-reading-example={role}>
      {role === "terminal" ? <div className="whitespace-pre">{"$ git status\nOn branch main"}</div>
        : role === "code" ? <div data-code-example="">
          <div>− const itinerary = [];</div>
          <div>+ {example}</div>
        </div> : role === "interface" ? t("reading.title") : t("reading.example")}
    </div>
  </div>;
}

export function ReadingSettings({ settings, change }: Props) {
  const { t } = useTranslation();
  return <details className="min-w-0 space-y-3 text-[13px]">
    <summary className="text-sm font-semibold"><SettingTile item="interfaceFont" />{t("reading.title")}</summary>
    <p id="reading-help" className="text-xs leading-relaxed text-[var(--color-muted)]">{t("reading.local")}</p>
    {fontRoles.map((role) => <FontRow key={role} role={role} settings={settings} change={change} />)}
    {(["wordWrap", "fontSmoothing"] as const).map((key) =>
      <label key={key} className="flex items-start gap-2">
        <input type="checkbox" role="switch" className="mt-1" data-testid={"setting-" + key} checked={settings[key] !== false}
          onChange={(e) => change({ [key]: e.target.checked ? undefined : false })} />
        <span>{t("settingsItem." + key)}
          <span className="mt-1 block text-xs text-[var(--color-muted)]">{t(key === "wordWrap" ? "reading.wrap" : "reading.smooth")}</span>
        </span>
      </label>)}
  </details>;
}
