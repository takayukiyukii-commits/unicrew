"use client";

import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "@/lib/i18n";
import { useOfficeT } from "@/lib/office/i18n";
import { canSeparate } from "@/lib/office/projects";
import { BranchSuggestion } from "./BranchSuggestion";
import type { Office, OfficeRun } from "@/lib/office/types";
import type { AppSettings } from "@/lib/types";
import { readProjectRaw, subscribePreferences } from "@/lib/project-preferences";
import { parseWorktreeChanges, worktreeKey } from "@/lib/project-worktree";
import { moduleMode, type ModuleMode } from "@/lib/worktree-modules";
import { WorktreeModules } from "../WorktreeModules";
import { startsFromOrigin } from "@/lib/worktree-origin";
import { worktreeBases } from "@/lib/tauri";
import { baseName, validBranchPart, type WorktreeBase, type WorktreeOptions } from "@/lib/worktree";

export function WorktreeForm({ workspace, settings, office, run, creating, onSeparate }: {
  office: Office;
  workspace: string;
  settings: AppSettings;
  run: OfficeRun;
  creating: boolean;
  onSeparate: (name: string, options: WorktreeOptions, reviewSetup: boolean, move: boolean) => void;
}) {
  const { t } = useOfficeT();
  const { t: tr } = useTranslation();
  const [continueHere, setContinueHere] = useState(false);
  const move = !office.parkedWorktree && continueHere;
  const [reviewSetup, setReviewSetup] = useState(false);
  const [parallelChoice, setParallelChoice] = useState<boolean>();
  const parallelCheckout = parallelChoice ?? (settings.fastWorktreeCheckout === true);
  const [originChoice, setOriginChoice] = useState<boolean>();
  const [moduleChoice, setModuleChoice] = useState<ModuleMode>();
  const submodules = moduleChoice ?? moduleMode(settings);
  const fromRemote = startsFromOrigin(true, settings, originChoice);
  const [title, setTitle] = useState("");
  const [name, setName] = useState("");
  const [bases, setBases] = useState<WorktreeBase[] | null>(null);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const prefix = settings.worktreePrefix ?? "unicrew";
  const valid = validBranchPart(prefix) && (!name || validBranchPart(name));
  const base = bases?.find((b) => b.reference === selected);
  const refresh = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const list = await worktreeBases(workspace);
      setBases(list);
      // 選び直す前に、同名の別コミットや手元の先頭への切り替えを確定しない。
      if (base && !list.some((b) => b.reference === base.reference && b.commit === base.commit)) {
        setSelected("changed");
      }
    } catch (err) {
      console.warn("開始できるブランチを読めませんでした", err);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  const raw = useSyncExternalStore(subscribePreferences, () => readProjectRaw(worktreeKey(workspace)), () => null);
  const readable = !!parseWorktreeChanges(raw);
  const ready = canSeparate(run);
  return <details className="mb-3 px-1.5 py-2 text-xs">
    <summary className="cursor-pointer font-semibold">{t("split.title")}</summary>
    {!readable && <p role="alert">{tr("projectPrefs.invalid")}</p>}
    <fieldset hidden={!readable} disabled={creating || !readable} className="mt-2 min-w-0 space-y-2">
      <p>{t("split.hint")}</p>
      <p className="break-all font-mono">{workspace}</p>
      {!office.parkedWorktree && <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5" data-move-new="" checked={move} onChange={(e) => setContinueHere(e.target.checked)} />
        {t("split.continue")}
      </label>}
      {move ? <p>{t("transfer.moveHint")}</p> : <label className="block">{t("setup.step1")}
        <input data-worktree-title value={title} maxLength={48} onChange={(e) => setTitle(e.target.value)}
          className="mt-1 w-full rounded border p-2" />
      </label>}
      <p className="break-all">{t("split.destination", { folder: settings.worktreeParent || t("split.default") })}</p>
      <label className="block">{t("split.name")}
        <input data-worktree-name value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="chat"
          autoCapitalize="none" spellCheck={false} aria-invalid={!valid}
          className="mt-1 w-full rounded border p-2 font-mono" />
      </label>
      <BranchSuggestion office={office} run={run} title={move ? office.name : title} name={name} settings={settings}
        ready={ready && readable && !creating} onChange={setName} />
      <p className="break-all font-mono">{prefix}/{t(move ? "split.code" : "split.id")}/{name || "chat"}</p>
      {!valid && <p role="alert">{t("split.invalid")}</p>}
      <button type="button" onClick={refresh} disabled={loading} aria-busy={loading} className="underline">
        {t(bases ? "split.refresh" : "split.choose")}{loading ? "…" : ""}
      </button>
      {failed && <p role="alert">{t("split.baseError")}</p>}
      {bases && <>
        <label className="block">{t("split.startFrom")}
          <select className="mt-1 block w-full rounded border p-2" disabled={loading}
            value={selected} onChange={(e) => setSelected(e.target.value)}>
            <option value="">{t("split.current")}</option>
            {selected && !base && <option value={selected} disabled>{t("split.reselect")}</option>}
            {bases.map((b) => <option key={b.reference} value={b.reference}>
              {t(b.reference.startsWith("refs/heads/") ? "split.local" : "split.cached")} · {baseName(b)} · {b.commit.slice(0, 8)}
            </option>)}
          </select>
        </label>
        <p>{t("split.cachedHint")}</p>
        <p>{t("split.baseLimit")}</p>
      </>}
      <label className="flex items-start gap-2">
        <input className="mt-0.5" type="checkbox" checked={fromRemote} data-split-origin=""
          onChange={(e) => setOriginChoice(e.target.checked)} />
        {tr("settingsItem.worktreeOrigin")}
      </label>
      <p>{fromRemote ? tr("worktree.originHint") : base ? baseName(base) + " · " + base.commit.slice(0, 8) : t("split.current")}</p>
      <label className="flex items-start gap-2">
        <input className="mt-0.5" type="checkbox" checked={parallelCheckout} data-split-parallel=""
          onChange={(e) => setParallelChoice(e.target.checked)} aria-describedby="split-parallel-hint" />
        {tr("settingsItem.fastWorktreeCheckout")}
      </label>
      <p id="split-parallel-hint" hidden={!parallelCheckout}>{tr("worktree.parallelHint")}</p>
      <WorktreeModules scope="once" mode={submodules} onChange={setModuleChoice} />
      <label className="flex items-start gap-2">
        <input className="mt-0.5" type="checkbox" checked={reviewSetup} onChange={(e) => setReviewSetup(e.target.checked)} />
        {tr("projectAction.offerSetup")}
      </label>
      {!ready && <p>{t("split.wait")}</p>}
      <button type="button" disabled={loading || !ready || !valid || (!!selected && (!base || failed))} aria-busy={creating}
        onClick={() => onSeparate(move ? office.name : title, { prefix, directory: settings.worktreeParent, name: name || undefined, base, fromRemote, submodules, parallelCheckout }, reviewSetup, move)}
        className="rounded bg-indigo-600 px-3 py-2 text-white disabled:opacity-50">
        {t(creating ? "split.creating" : move ? "split.move" : "split.start")}
      </button>
    </fieldset>
  </details>;
}
