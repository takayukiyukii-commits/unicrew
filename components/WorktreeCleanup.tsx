"use client";

import { SettingGroup, SettingRow } from "@/components/SettingsLayout";
import { useEffect, useRef, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import type { AppSettings } from "@/lib/types";
import { subscribePreferences } from "@/lib/project-preferences";
import { cleanReleased, cleanupPlan, cleanupEnabled, type CleanupPlan, forgetReleased, listReleased, matchCleanup, periods, reviewReleased,
  type CleanupReview, type CleanupRules, type Released } from "@/lib/worktree-cleanup";

type Row = { entry: Released; review?: CleanupReview; plan?: CleanupPlan; error?: string };

export function WorktreeCleanup({ settings, onChange }: {
  settings: AppSettings; onChange: (patch: Pick<AppSettings, "worktreeCleanup">) => void;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef(false);
  const waiting = useRef<HTMLDialogElement>(null);
  const rules = settings.worktreeCleanup ?? {};
  const enabled = cleanupEnabled(rules);
  const revision = useRef(0);
  useEffect(() => {
    const invalidate = () => { revision.current++; setRows(null); };
    invalidate();
    return subscribePreferences(invalidate);
  }, [settings.worktreeParent, settings.worktreeCleanup]);
  const change = (patch?: CleanupRules) => {
    setRows(null);
    setMessage("");
    onChange({ worktreeCleanup: patch });
  };
  const act = async (task: () => Promise<void>) => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage("");
    try { await task(); }
    catch (error) {
      console.warn("片付けの対象を確認できませんでした", error);
      setMessage(t(String(error).includes("CLEANUP_BUSY") ? "cleanup.windows" : "cleanup.retry"));
      setRows(null);
    } finally { setBusy(false); active.current = false; }
  };
  const review = () => act(async () => {
    const result: Row[] = [];
    const version = revision.current;
    setRows(null);
    for (const entry of listReleased()) {
      if (version !== revision.current) throw new Error("CLEANUP_CHANGED");
      const plan = cleanupPlan(entry, settings);
      if (!plan) { result.push({ entry, error: t("projectPrefs.invalid") }); continue; }
      if (!cleanupEnabled(plan.rules)) { result.push({ entry, error: t("cleanup.off") }); continue; }
      try { result.push({ entry, plan, review: await reviewReleased(entry, plan.parent) }); }
      catch (error) {
        const code = String(error);
        const why = code.includes("CLEANUP_BUSY") ? "shared" : code.includes("CLEANUP_PARENT") ? "parent" : "unknown";
        result.push({ entry, error: t("cleanup." + why) });
      }
    }
    if (version !== revision.current) throw new Error("CLEANUP_CHANGED");
    setRows(result);
  });
  const finish = (entry: Released, checked?: CleanupReview, plan?: CleanupPlan) => act(async () => {
    const pair = entry.target.pair;
    if (!await askUser(t(checked ? "cleanup.confirm" : "cleanup.forgetConfirm", { folder: pair.root, branch: pair.branch }))) return;
    if (checked) {
      if (!plan) throw new Error("CLEANUP_CHANGED");
      waiting.current?.showModal();
      try { await cleanReleased(entry, checked, plan); }
      finally { waiting.current?.close(); }
    } else forgetReleased(entry);
    setRows((previous) => previous?.filter((item) => item.entry !== entry) ?? null);
    setMessage(t(checked ? "cleanup.done" : "cleanup.forgot"));
  });

  return <SettingGroup item="worktreeCleanup" heading={<h4 id="worktree-cleanup">{t("settingsItem.worktreeCleanup")}</h4>} className="set-fields">
    <fieldset aria-labelledby="worktree-cleanup" disabled={busy} className="space-y-2 text-[12.5px]">
      <p>{t("cleanup.about")}</p>
      {(["removed", "merged"] as const).map((key) => <SettingRow item="worktreeCleanup" key={key}>
        <input type="checkbox" role="switch" checked={rules[key] === true} data-testid={key === "removed" ? "setting-worktreeCleanup" : "cleanup-merged"}
          onChange={(e) => change({ ...rules, [key]: e.target.checked || undefined })} />
        {t("cleanup." + key)}
      </SettingRow>)}
      <label className="flex flex-wrap items-center gap-2">{t("cleanup.idle")}
        <select className="rounded border bg-transparent px-2 py-1" value={rules.idleDays ?? 0}
          onChange={(e) => change({ ...rules, idleDays: Number(e.target.value) || undefined })}>
          <option value={0}>{t("cleanup.off")}</option>
          {periods.map((days) => <option key={days} value={days}>{t("cleanup.days", { days })}</option>)}
        </select>
      </label>
      <p>{t("cleanup.keep")}</p>
      <button type="button" disabled={!isTauri()} onClick={review} className="rounded-md border px-3 py-1.5 disabled:opacity-50">
        {t(enabled ? "cleanup.review" : "cleanup.saved")}
      </button>
      {enabled && <button type="button" className="ms-3 underline" onClick={() => change()}>{t("appearance.reset")}</button>}
      <dialog ref={waiting} onCancel={(event) => event.preventDefault()} className="m-auto rounded-lg p-4 backdrop:bg-black/30">
        {t("cleanup.wait")}
      </dialog>
      <p role="status">{busy ? t("cleanup.wait") : message}</p>
      {rows && <>
        {!rows.length && <p>{t("cleanup.empty")}</p>}
        {rows.map(({ entry, review, plan, error }) => {
          const reason = review && plan && matchCleanup(entry, review, plan.rules);
          const pair = entry.target.pair;
          return <div key={entry.target.folderId ?? entry.target.id} className="space-y-1 break-all rounded-md border p-3">
            <p className="font-medium">{pair.branch}</p>
            <p>{pair.root}</p>
            <p className="text-xs">{t("worktree.origin")} · <bdi>{pair.source}</bdi></p>
            <p>{error || (review && t("cleanup." + (review.reason || reason || "later")))}</p>
            <div className="flex flex-wrap items-center gap-3">
              {reason && <button type="button" className="rounded-md border px-2 py-1" onClick={() => finish(entry, review, plan)}>{t("cleanup.remove")}</button>}
              <button type="button" className="underline" onClick={() => finish(entry)}>{t("cleanup.forget")}</button>
            </div>
          </div>;
        })}
      </>}
    </fieldset>
  </SettingGroup>;
}
