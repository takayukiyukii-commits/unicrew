"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { CSS_LIMIT, paletteCss, parsePaletteCss } from "@/lib/palette-css";
import { ThemeLibrary } from "./ThemeLibrary";
import { askUser } from "@/lib/ask-user";
import type { AppSettings } from "@/lib/types";
import { APPEARANCE_PRESETS, appearancePreset, chatColors, darkPreference, pickedColor, resolveVars, themeVars,
  type AppearanceSettings } from "@/lib/appearance";
import { colorName, colorKey, exportColors, nextColorName, parseColorFile, readThemes, THEME_FILE_LIMIT, THEME_LIMIT,
  type ColorTheme, type NamedColors, type ThemeColors, type ThemeSide } from "@/lib/color-themes";
import { useTranslation } from "@/lib/i18n";
import { showToast } from "@/lib/toast";

type Props = { settings: AppSettings; onSave: (settings: AppSettings) => boolean };
type Draft = NamedColors & { id?: string; initial: string };

const control = "min-h-8 min-w-0 max-w-full rounded-lg px-2 py-1 text-xs hover:bg-[var(--color-picked)] disabled:opacity-50";
const strong = "rounded-lg bg-[var(--color-text)] px-3 py-2 text-[var(--color-panel)] disabled:opacity-50";

function watchDarkPreference(change: () => void) {
  const media = darkPreference();
  media?.addEventListener("change", change);
  return () => media?.removeEventListener("change", change);
}

function asColor(value: string) {
  return value.length === 4 ? value.replace(/[0-9a-f]/gi, (c) => c + c) : value;
}

function swatch({ bg, accent }: { bg: string; accent: string }) {
  return { background: `linear-gradient(130deg, ${bg} 60%, ${accent} 60%)` };
}

function Colors({ colors, change, reset }: {
  colors: ThemeColors; change: (patch: Partial<ThemeColors>) => void;
  reset?: Partial<Record<"canvas" | "accent", () => void>>;
}) {
  const { t } = useTranslation();
  return <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs">
    {(["canvas", "accent"] as const).map((key) => <div key={key} className="flex min-w-0 flex-wrap items-center gap-x-1">
      <label className="flex min-w-0 items-center gap-1.5">
        <input className="h-8 w-9 shrink-0 cursor-pointer bg-transparent" type="color"
          data-swatch={key} value={colors[key]} onChange={(e) => change({ [key]: e.target.value })} />
        {t(key === "canvas" ? "appearance.bg" : "appearance.accent")}
      </label>
      {reset?.[key] && <button type="button" className={control + " underline underline-offset-2"}
        aria-label={t(key === "canvas" ? "appearance.restoreBg" : "appearance.restoreAccent")}
        onClick={reset[key]}>{t("appearance.restoreColor")}</button>}
    </div>)}
  </div>;
}

function EditPalette({ initial, changed, themes, contrast, save, cancel }: {
  contrast: AppearanceSettings["contrast"];
  initial: Draft; changed: boolean; themes: ColorTheme[]; save: (item: NamedColors) => boolean; cancel: () => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(initial.name);
  const [variants, setVariants] = useState(initial.variants);
  const [failed, setFailed] = useState(false);
  const [css, setCss] = useState<string | null>(null);
  const parsed = css === null ? null : parsePaletteCss(css, variants);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector("input")?.select();
    return () => node.close();
  }, []);

  const clean = colorName(name);
  const duplicate = themes.some((item) => item.id !== initial.id && colorKey(item.name) === colorKey(clean));
  const problem = changed ? "palette.changed" : !clean ? "palette.nameError" : duplicate ? "palette.duplicate" : "";
  return <dialog ref={dialog} aria-labelledby="palette-title" data-edit-palette=""
    onCancel={(event) => { event.preventDefault(); cancel(); }}
    onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}
    className="m-auto max-h-[90dvh] w-[min(92vw,32rem)] overflow-auto rounded-2xl bg-[var(--color-panel)] p-5 text-[13px] text-[var(--color-text)] shadow-xl backdrop:bg-black/30">
    <form className="space-y-4 [overflow-wrap:anywhere]" onSubmit={(event) => {
      event.preventDefault();
      if (!problem && css === null) setFailed(!save({ name: clean, variants }));
    }}>
      <h3 className="text-base font-semibold" id="palette-title">{t(initial.id ? "palette.edit" : "palette.new")}</h3>
      <label className="block">{t("palette.name")}
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={128}
          aria-invalid={!!problem} aria-describedby={problem ? "palette-error" : undefined}
          className="mt-1 block w-full rounded-lg bg-[var(--color-surface)] px-3 py-2" />
      </label>
      {(["light", "dark"] as const).map((key) => {
        const v = themeVars(variants[key], contrast);
        return <fieldset key={key} disabled={css !== null} data-variant={key} className="min-w-0 space-y-1">
          <legend className="font-semibold">{t("palette." + key)}</legend>
          <div className="flex min-w-0 items-center gap-2 rounded-lg px-3 py-2" style={{ backgroundColor: v.bg, color: v.text, border: "1px solid " + v.border }}>
            <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: v.accent }} />
            <span className="shrink-0 rounded-lg px-2 py-1" style={{ backgroundColor: pickedColor(v, contrast) }}>{t("palette.example")}</span>
            <bdi className="truncate">{clean}</bdi>
          </div>
          <Colors colors={variants[key]} change={(patch) => setVariants((old) => ({
            ...old, [key]: { ...old[key], ...patch },
          }))} />
        </fieldset>;
      })}
      <details className="space-y-2" data-css-editor="">
        <summary>{t("paletteCss.title")}</summary>
        <p className="text-xs leading-relaxed">{t("paletteCss.hint")}</p>
        <textarea data-css-source="" className="w-full rounded-lg bg-[var(--color-surface)] p-2 font-mono text-xs"
          rows={10} aria-label={t("paletteCss.title")} autoComplete="off" spellCheck={false}
          autoCapitalize="none" value={css ?? paletteCss(variants)} aria-invalid={css !== null && !parsed}
          onChange={event => setCss(event.target.value)} />
        {css !== null && !parsed && <p role="alert">{t("paletteCss.invalid", { n: CSS_LIMIT })}</p>}
        <div className="flex flex-wrap gap-2">
          <button data-css-apply="" type="button" className={control} disabled={!parsed}
            onClick={() => { if (parsed) { setVariants(parsed); setCss(null); } }}>{t("paletteCss.preview")}</button>
          <button data-css-undo="" type="button" className={control} disabled={css === null}
            onClick={() => setCss(null)}>{t("paletteCss.undo")}</button>
          <button type="button" className={control} disabled={css !== null}
            onClick={() => setCss(paletteCss({ light: { canvas: variants.light.canvas, accent: variants.light.accent },
              dark: { canvas: variants.dark.canvas, accent: variants.dark.accent } }))}>{t("paletteCss.reset")}</button>
        </div>
      </details>
      {css !== null && <p role="status">{t("paletteCss.pending")}</p>}
      {(problem || failed) && <p role="alert" id="palette-error">{t(problem || "settings.saveFailed")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={control} onClick={cancel}>{t("common.cancel")}</button>
        <button type="submit" disabled={!!problem || css !== null} className={strong}>{t("palette.use")}</button>
      </div>
    </form>
  </dialog>;
}

export function PaletteSettings({ settings, onSave }: Props) {
  const { t, locale } = useTranslation();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<"read" | "write" | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const a = settings.appearance ?? {};
  const stored = readThemes(settings.colorThemes);
  const themes = stored ?? [];
  const item = themes.find((entry) => entry.id === a.themeId);
  const prefersDark = useSyncExternalStore(watchDarkPreference, () => darkPreference()?.matches ?? false, () => false);
  const preset = appearancePreset(a, prefersDark);
  const dark = preset === "dark" || preset === "midnight";
  const snapshot = JSON.stringify(settings.colorThemes ?? []);
  const full = themes.length >= THEME_LIMIT;
  const preview = (appearance: AppearanceSettings) => chatColors(appearance, resolveVars(appearance, prefersDark, themes));
  const current = preview(a);
  const custom = { canvas: asColor(current.bg), accent: asColor(current.accent) };
  const save = (appearance: AppearanceSettings, library?: ColorTheme[]) => {
    const next = { ...settings, appearance };
    if (library) next.colorThemes = library.length ? library : undefined;
    const ok = onSave(next);
    if (!ok && !draft) showToast(t("settings.saveFailed"), "error");
    return ok;
  };
  const select = (id: string) => save({ ...a, themeId: id, bg: undefined, accent: undefined });
  const restore = (key: "bg" | "accent") => {
    const next = { ...a };
    delete next[key];
    save(next);
  };
  const start = (source?: NamedColors, editing?: ColorTheme) => {
    const name = source?.name ?? t("palette.title");
    const other = preview({ preset: dark ? "default" : "dark" });
    const variants = source?.variants ?? {
      [dark ? "light" : "dark"]: { canvas: other.bg, accent: other.accent },
      [dark ? "dark" : "light"]: custom,
    } as NamedColors["variants"];
    setDraft({ name: editing ? name : nextColorName(name, themes), variants, id: editing?.id, initial: snapshot });
  };
  const store = (colors: NamedColors) => {
    if (!draft || draft.initial !== snapshot || !stored || (!draft.id && full)) return false;
    const next = { ...colors, id: draft.id ?? crypto.randomUUID() };
    const library = draft.id ? themes.map((entry) => entry.id === draft.id ? next : entry) : [...themes, next];
    if (!readThemes(library) || !save({ ...a, themeId: next.id, bg: undefined, accent: undefined }, library)) return false;
    setDraft(null);
    return true;
  };
  const read = async (input: File) => {
    if (busy) return;
    setBusy("read");
    try {
      const parsed = input.size <= THEME_FILE_LIMIT && input.name.toLowerCase().endsWith(".json")
        ? parseColorFile(await input.text()) : null;
      if (!parsed) showToast(t("palette.badFile"), "error");
      else start(parsed);
    } catch { showToast(t("palette.badFile"), "error"); }
    finally { setBusy(null); }
  };
  const write = async () => {
    if (busy || !item) return;
    setBusy("write");
    try {
      if (await exportColors(item, locale === "en")) showToast(t("palette.saved"));
    } catch { showToast(t("palette.writeError"), "error"); }
    finally { setBusy(null); }
  };

  return <div className="min-w-0 space-y-2 text-[13px] [overflow-wrap:anywhere]">
    <div className="set-palettes">
      {APPEARANCE_PRESETS.map((pr) => {
        const colors = preview({preset:pr.id,contrast:a.contrast});
        return <button key={pr.id} type="button" data-color-preset={pr.id}
          aria-pressed={!item && !a.mode && !a.bg && !a.accent && (a.preset ?? "default") === pr.id}
          onClick={() => save({ ...a, preset: pr.id, mode: undefined, themeId: undefined, bg: undefined, accent: undefined })}>
          <span aria-hidden style={{background:`linear-gradient(to bottom, ${colors.accent} 3px, ${colors.bg} 3px)`}}>
            <i style={{background:colors.accent}}/><i style={{background:pr.vars.text}}/>
          </span>
          {t("palette.preset." + pr.id)}
        </button>;
      })}
    </div>
    {!item && <Colors colors={custom}
      reset={{ canvas: a.bg ? () => restore("bg") : undefined, accent: a.accent ? () => restore("accent") : undefined }}
      change={(patch) => save({ ...a, ...(patch.canvas ? { bg: patch.canvas } : { accent: patch.accent }) })} />}
    <details className="space-y-2" data-palette-library="">
      <summary data-testid="setting-colorThemes" className="font-medium"><SettingTile item="colorThemes" />
        {t("settingsItem.colorThemes")}{item && <> · <bdi>{item.name}</bdi></>}
      </summary>
      {!stored ? <p role="alert">{t("palette.badLibrary")}</p> : <>
        {themes.length > 0 && <select aria-label={t("settingsItem.colorThemes")} value={item?.id ?? ""}
          className="w-full rounded-lg bg-[var(--color-surface)] p-2" onChange={(e) => select(e.target.value)}>
          <option value="" disabled>{t("palette.standby")}</option>
          {themes.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>}
        {item && <div className="flex min-w-0 flex-wrap gap-1">
          {(["light", "dark"] as const).map((side: ThemeSide) => <button key={side} type="button" data-use-side={side}
            className={control + " inline-flex items-center gap-2 aria-pressed:bg-[var(--color-picked)] aria-pressed:font-bold"}
            aria-pressed={!a.mode && dark === (side === "dark")} onClick={() => save({ ...a, preset: side === "dark" ? "dark" : "default", mode: undefined })}>
            <span aria-hidden className="size-5 shrink-0 rounded-full border border-[var(--color-border)]"
              style={swatch(themeVars(item.variants[side], a.contrast))} />
            {t("palette." + side)}
          </button>)}
        </div>}
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" disabled={!!busy || full} className={control + " bg-[var(--color-surface)]"} onClick={() => start()}>{t("palette.new")}</button>
          <button type="button" disabled={!!busy || full} className={control} onClick={() => file.current?.click()}>{t("palette.import")}</button>
          <input hidden ref={file} type="file" accept=".json,application/json" onChange={(e) => {
            const input = e.target.files?.[0];
            e.target.value = "";
            if (input) void read(input);
          }} />
          {item && <>
            <button type="button" className={control} disabled={!!busy} onClick={() => start(item, item)}>{t("palette.edit")}</button>
            <button type="button" className={control} disabled={!!busy || full} onClick={() => start(item)}>{t("palette.copy")}</button>
            <button type="button" className={control} disabled={!!busy} onClick={() => void write()}>{t("palette.export")}</button>
            <button type="button" className={control} disabled={!!busy} onClick={async () => {
              if (await askUser(t("palette.remove", { name: item.name }))) {
                save({ ...a, themeId: undefined }, themes.filter((entry) => entry.id !== item.id));
              }
            }}>{t("common.delete")}</button>
          </>}
        </div>
        <ThemeLibrary disabled={!!busy || full || !!draft} choose={start} />
        {busy === "read" && <p role="status">{t("palette.reading")}</p>}
        <p className="text-xs leading-relaxed text-[var(--color-muted)]">
          {full ? t("palette.limit") : item ? t("palette.fileHint") : t("palette.lifetime")}
        </p>
      </>}
    </details>
    {draft && <EditPalette initial={draft} themes={themes} contrast={a.contrast} changed={draft.initial !== snapshot}
      cancel={() => setDraft(null)} save={store} />}
  </div>;
}
