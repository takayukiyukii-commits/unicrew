"use client";

import { SettingTile, type Mark } from "@/components/SettingsLayout";
import { useState } from "react";
import { Plus, Search, X } from "lucide-react";
import { askUser } from "@/lib/ask-user";
import { t as translate, useTranslation } from "@/lib/i18n";
import { isPreviewAction, bindingsFrom, checkBindings, eventKey, officeShortcut, saveBindings, shortcutActions, shortcutPlaces, shortcutSystem,
  type Binding, type ShortcutAction, type ShortcutPlace, type ShortcutSystem } from "@/lib/shortcuts";
import { labelKeywords } from "@/lib/display-names/search";
import { useShortcuts } from "@/lib/use-shortcuts";
import { showToast } from "@/lib/toast";

const labels: Record<ShortcutAction, string> = {
  palette: "keys.palette", file: "editor.open", preferred: "preferred.choose", settings: "palette.settings.open", sidebar: "keys.sidebar",
  explorer: "sidebar.explorer", terminal: "sidebar.terminal", office: "sidebar.office", new: "menu.file.new",
  previewIn: "keys.previewIn", previewOut: "keys.previewOut", previewReset: "keys.previewReset",
  previewFind: "web.find", previewAddress: "keys.previewAddress", previewReload: "web.refresh",
  back: "keys.back", forward: "keys.forward", worktree: "keys.worktree", previousAI: "keys.previousAI",
  nextAI: "keys.nextAI", copyReference: "keys.copyReference", branch: "keys.branch", modelPicker: "keys.modelPicker",
  threadFind: "find.chat", projectFind: "find.project",
  regenerateTitle: "title.regenerate", capture: "settingsItem.windowCapture", dictation: "settingsItem.voiceInput", routines: "palette.routines.open", addons: "sidebar.addons", runner: "sidebar.runner", focus: "keys.focus",
};
const shortcutMarks = {
  palette: { icon: "Command", tone: "slate" },
  settings: { icon: "Settings2", tone: "slate" },
  routines: { icon: "CalendarClock", tone: "slate" },
  addons: { icon: "Puzzle", tone: "slate" },
  runner: { icon: "ListChecks", tone: "slate" },
  back: { icon: "ArrowLeft", tone: "blue" },
  forward: { icon: "ArrowRight", tone: "blue" },
  previousAI: { icon: "ArrowUp", tone: "blue" },
  nextAI: { icon: "ArrowDown", tone: "blue" },
  copyReference: { icon: "Copy", tone: "blue" },
  branch: { icon: "GitBranch", tone: "blue" },
  modelPicker: { icon: "Bot", tone: "blue" },
  threadFind: { icon: "Search", tone: "blue" },
  office: { icon: "UsersRound", tone: "blue" },
  new: { icon: "MessageSquarePlus", tone: "blue" },
  regenerateTitle: { icon: "Heading", tone: "blue" },
  sidebar: { icon: "PanelLeft", tone: "cyan" },
  terminal: { icon: "SquareTerminal", tone: "cyan" },
  focus: { icon: "ArrowRightToLine", tone: "cyan" },
  worktree: { icon: "FolderGit2", tone: "amber" },
  projectFind: { icon: "FolderSearch", tone: "amber" },
  file: { icon: "FileText", tone: "amber" },
  preferred: { icon: "SquarePen", tone: "amber" },
  explorer: { icon: "FolderTree", tone: "amber" },
  dictation: { icon: "Mic", tone: "purple" },
  capture: { icon: "Crop", tone: "teal" },
  previewFind: { icon: "Search", tone: "indigo" },
  previewIn: { icon: "ZoomIn", tone: "indigo" },
  previewOut: { icon: "ZoomOut", tone: "indigo" },
  previewReset: { icon: "RotateCcw", tone: "indigo" },
  previewAddress: { icon: "Link", tone: "indigo" },
  previewReload: { icon: "RefreshCw", tone: "indigo" },
} satisfies Record<ShortcutAction, Mark>;

const field = "max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-xs text-[var(--color-text)]";
const btn = field + " hover:bg-slate-50 disabled:opacity-50";
type Snapshot = { common: string | null; local: string | null };
type Editor = Snapshot & ({ kind: "json"; value: string } |
  { kind: "row"; index: number; row: Binding; original: Binding[] });

function BindingList({ folder, system }: { folder: string | null; system: ShortcutSystem }) {
  const { t, locale, nameSets } = useTranslation();
  const { bindings, common, local } = useShortcuts(folder, system);
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<Editor>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = folder ? local : common;
  const bad = current !== null && !bindingsFrom(current, system);
  const changed = edit && (edit.common !== common || edit.local !== local);
  const label = (action: ShortcutAction) => t(labels[action]);
  const place = (when: ShortcutPlace) => t("keys.where." + when);
  const matches = (words: string[]) => words.join(" ").normalize("NFKC").toLowerCase()
    .includes(query.trim().normalize("NFKC").toLowerCase());
  const results = bindings.map((b, index) => ({ ...b, index })).filter((b) =>
    matches([b.action, label(b.action), translate(labels[b.action], locale), translate(labels[b.action], locale === "ja" ? "en" : "ja"),
      ...labelKeywords(labels[b.action], nameSets), b.key, place(b.when), translate("keys.where." + b.when, locale)]));
  const open = (editor?: Editor) => { setError(""); setEdit(editor); };
  const draft = (index: number, row: Binding) => open({ kind: "row", common, local, original: bindings, index, row });

  const apply = async (next: Binding[] | null, snapshot: Snapshot = { common, local }) => {
    if (busy) return;
    if (next !== null) {
      const problem = checkBindings(next, system);
      if (problem) {
        const other = problem.other === undefined ? null : next[problem.other];
        const item = next[problem.index];
        const conflicting = edit?.kind === "row" && edit.index === problem.other ? item : other;
        setError(t("keys." + problem.reason, { n: problem.index + 1,
          name: conflicting ? label(conflicting.action) + " · " + place(conflicting.when) : "" }));
        return;
      }
    }
    setBusy(true);
    try {
      const result = await saveBindings(system, folder, snapshot.common, snapshot.local, next);
      if (result !== "saved") {
        setError(t("keys." + result, { n: 1 }));
        return;
      }
      open();
      showToast(t("keys.saved"));
    } catch (cause) {
      console.warn("キー操作を保存できませんでした", cause);
      setError(t("keys.failed"));
      showToast(t("keys.failed"), "error");
    } finally { setBusy(false); }
  };
  const submit = () => {
    if (!edit || changed) return;
    if (edit.kind === "json") {
      let parsed;
      try { parsed = JSON.parse(edit.value); } catch { setError(t("keys.badJson")); return; }
      if (!Array.isArray(parsed)) return setError(t("keys.badJson"));
      void apply(parsed, edit);
      return;
    }
    const next = [...edit.original];
    next[edit.index] = edit.row;
    void apply(next, edit);
  };
  const reset = async () => {
    if (await askUser(t(folder ? "keys.resetProjectConfirm" : "keys.resetConfirm"))) void apply(null);
  };
  const row = edit?.kind === "row" ? edit.row : undefined;
  const update = (patch: Partial<Binding>) => {
    if (edit?.kind !== "row") return;
    const next = { ...edit.row, ...patch };
    if (isPreviewAction(next.action)) next.when = "preview";
    else if (officeShortcut(next.action)) next.when = "office";
    else if (next.when === "preview") next.when = "outside";
    setError("");
    setEdit({ ...edit, row: next });
  };
  return <div className="min-w-0 space-y-3 text-xs">
    <p className="break-all text-[var(--color-secondary-text)]">{folder ? t(local === null ? "keys.inherited" : "keys.projectOnly", { folder }) : t("keys.shared")}</p>
    {bad && <p role="alert" className="text-amber-900">{t("keys.corrupt")}</p>}
    {edit ? <fieldset data-testid="setting-shortcuts" tabIndex={-1} disabled={busy} className="min-w-0 space-y-2 rounded-md border bg-slate-50 p-3">
      {row && <>
        <div className="flex flex-wrap gap-2">
          <label className="grid min-w-0 gap-1">{t("keys.action")}
            <select className={field} value={row.action} onChange={(e) => update({ action: e.target.value as ShortcutAction })}>
              {shortcutActions.map((a) => <option key={a} value={a}>{label(a)}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1">{t("keys.where")}
            <select className={field} value={row.when} disabled={officeShortcut(row.action) || isPreviewAction(row.action)}
              onChange={(e) => update({ when: e.target.value as ShortcutPlace })}>
              {shortcutPlaces.filter((p) => p !== "preview" || isPreviewAction(row.action)).map((p) => <option key={p} value={p}>{place(p)}</option>)}
            </select>
          </label>
        </div>
        <label className="block font-semibold">{t("keys.record")}
          <input data-record-shortcut readOnly autoFocus className={field + " mt-1 block w-full font-mono"}
            placeholder={t("keys.press")} value={row.key} onKeyDown={(e) => {
              if (e.key === "Tab" || e.nativeEvent.isComposing || e.keyCode === 229) return;
              const value = eventKey(e.nativeEvent, shortcutSystem());
              e.preventDefault();
              e.stopPropagation();
              if (e.key === "Escape") return open();
              if (["Control", "Meta", "Shift", "Alt"].includes(e.key)) return;
              update({ key: value?.replace(/^(Cmd|Ctrl)\+/, system === "mac" ? "Cmd+" : "Ctrl+") ?? "" });
              if (!value) setError(t("keys.press"));
            }} />
        </label>
        <p>{t(isPreviewAction(row.action) ? "keys.previewHelp" : "keys.help")}</p>
      </>}
      {edit.kind === "json" && <>
        <label className="block">{t("keys.jsonLabel")}
          <textarea rows={10} spellCheck={false} className={field + " mt-1 block w-full font-mono"} value={edit.value}
            onChange={(e) => open({ ...edit, value: e.target.value })} />
        </label>
        <p className="break-words">{t("keys.jsonHint")} {shortcutActions.join(", ")} · {shortcutPlaces.join(", ")}</p>
      </>}
      {changed && <p role="alert" className="text-amber-900">{t("keys.changed")}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-md bg-indigo-700 px-3 py-2 font-medium text-white disabled:opacity-50"
          disabled={changed || !!(row && !row.key)} onClick={submit}>{t("keys.apply")}</button>
        <button type="button" className={btn} onClick={() => open()}>{t("keys.cancel")}</button>
      </div>
    </fieldset> : <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative flex min-w-0 flex-1 items-center">
          <Search size={14} aria-hidden className="pointer-events-none absolute left-2.5" />
          <input data-testid="setting-shortcuts" className="set-search min-w-0 flex-1" type="search" value={query} aria-label={t("keys.search")}
            onChange={(e) => setQuery(e.target.value)} placeholder={t("keys.search")} />
        </label>
        <button className={btn + " flex items-center gap-1"} type="button" disabled={busy || bad} onClick={() =>
          draft(bindings.length, { action: "routines", when: "outside", key: "" })}><Plus size={14} aria-hidden />{t("keys.add")}</button>
        <button className={btn} type="button" disabled={busy} onClick={() =>
          open({ kind: "json", common, local, value: bad && current ? current : JSON.stringify(bindings, null, 2) })}>{t("keys.json")}</button>
      </div>
      <ul className="divide-y divide-slate-200 rounded-md border border-slate-200">
        {results.map(({ action, key, when, index }) => <li key={index} className="flex flex-wrap items-center gap-x-[13px] gap-y-1 px-2 py-1.5">
          <SettingTile item={shortcutMarks[action]} />
          <span className="min-w-28 flex-1 break-words">{label(action)}<span className="block text-[var(--color-secondary-text)]">{place(when)}</span></span>
          <button type="button" className={btn + " font-mono"} disabled={busy || bad}
            aria-label={t("keys.edit", { name: label(action), key })} onClick={() => draft(index, { action, key, when })}>{key}</button>
          <button type="button" className="rounded p-1.5 hover:bg-red-50" disabled={busy || bad}
            aria-label={t("keys.remove", { name: label(action), key })}
            onClick={() => void apply(bindings.filter((_, i) => i !== index))}><X size={14} aria-hidden /></button>
        </li>)}
        {!results.length && <li className="p-3">{t("keys.none")}</li>}
      </ul>
      {current !== null && <button type="button" className={btn} disabled={busy} onClick={reset}>{t(folder ? "keys.resetProject" : "keys.reset")}</button>}
    </>}
    {error && <p role="alert" className="text-red-800">{error}</p>}
  </div>;
}

export function ShortcutSettings({ project }: { project: string | null }) {
  const { t } = useTranslation();
  const [system, setSystem] = useState(shortcutSystem);
  const [local, setLocal] = useState(false);
  const folder = local && project ? project : null;
  return <section className="space-y-3 rounded-xl border border-[var(--color-border)] p-4">
    <div className="flex flex-wrap items-center gap-2">
      <SettingTile item="shortcuts" />
      <select aria-label={t("keys.scope")} value={folder ? "project" : "device"} className={field}
        onChange={(e) => setLocal(e.target.value === "project")}>
        <option value="device">{t("keys.device")}</option>
        <option value="project" disabled={!project}>{t("keys.project")}</option>
      </select>
      <select aria-label={t("keys.system")} value={system} className={field} onChange={(e) => setSystem(e.target.value as ShortcutSystem)}>
        <option value="pc">Windows / Linux</option><option value="mac">macOS</option>
      </select>
    </div>
    <BindingList key={system + ":" + folder} folder={folder} system={system} />
  </section>;
}
