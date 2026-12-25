"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDownToLine, GitBranch } from "lucide-react";
import { branchUpstream, currentBranch, fetchBranch, previewBranch, worktreeBases, planDefaultBranch, fetchDefaultBranch,
  advanceDefaultBranch, type DefaultBranchPlan } from "@/lib/tauri";
import { projectWorktree } from "@/lib/project-worktree";
import { loadSettings } from "@/lib/storage";
import { localBranches, type ApplyBranch, type BranchPlan } from "@/lib/office/branch";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import type { WorktreeBase } from "@/lib/worktree";

const errors: Record<string, OfficeKey> = {
  ACTION_BUSY: "git.busy", HANDOFF_BUSY: "git.busy", BRANCH_STOP: "git.stopError",
  BRANCH_BUSY: "git.busy", BRANCH_SHARED: "git.shared", BRANCH_TERMINAL: "git.terminal",
  BRANCH_CHANGED: "git.changed", BRANCH_DETACHED: "changes.detached", BRANCH_EMPTY: "changes.noHistory",
  BRANCH_LOCATION: "git.location", BRANCH_UPSTREAM: "git.noUpstream", BRANCH_FETCH: "git.fetchError",
  BRANCH_FORMAT: "git.format", BRANCH_TARGET: "git.targetError", BRANCH_BASE: "git.base",
  BRANCH_APPLY: "git.check", BRANCH_CHECK: "git.check", BRANCH_SAVE: "project.notSaved",
  BRANCH_SIZE: "git.large", HANDOFF_SIZE: "git.large",
};

export function branchError(error: unknown): OfficeKey {
  return errors[error instanceof Error ? error.message : String(error)] ?? "git.error";
}

const defaultErrors: Record<string, OfficeKey> = {
  DEFAULT_OPEN: "git.defaultOpen", DEFAULT_BUSY: "git.defaultBusy", DEFAULT_FETCH: "git.defaultFetch",
  DEFAULT_CHANGED: "git.defaultChanged", DEFAULT_DIVERGED: "git.defaultDiverged", DEFAULT_NOT_APPLIED: "git.defaultApply",
};
function defaultError(error: unknown): OfficeKey {
  return defaultErrors[error instanceof Error ? error.message : String(error)] ?? "git.defaultUnavailable";
}

const button = "flex items-center justify-center gap-1 rounded-md border bg-white px-2 py-2 font-semibold hover:bg-slate-50 disabled:opacity-50";
const primary = "rounded-md bg-indigo-600 px-3 py-2 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50";
const prefix = "refs/heads/";

type BranchProps = {
  project: string | null;
  workspace: string;
  blocked: boolean;
  onApply: ApplyBranch;
} & ({
  shortcut: { close: () => void };
  autoUpdateDefault?: never; branch?: never; head?: never; onRefresh?: never;
} | {
  shortcut?: never;
  autoUpdateDefault: boolean;
  branch: string;
  head: string;
  onRefresh: () => void;
});

export function BranchActions({ project, workspace, branch: shown, head: commit, shortcut,
  blocked, onApply, onRefresh, autoUpdateDefault = false }: BranchProps) {
  const { t } = useOfficeT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [update, setUpdate] = useState(false);
  const byKey = !!shortcut;
  const [position, setPosition] = useState<{ branch: string; head: string }>();
  const branch = shown ?? position?.branch ?? "";
  const head = commit ?? position?.head ?? "";
  const [reading, setReading] = useState(byKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<OfficeKey | null>(null);
  const [branches, setBranches] = useState<WorktreeBase[]>([]);
  const [limited, setLimited] = useState(false);
  const [selected, setSelected] = useState("");
  const [upstream, setUpstream] = useState("");
  const [fetched, setFetched] = useState(false);
  const [plan, setPlan] = useState<BranchPlan | null>(null);
  const [refresh, setRefresh] = useState(false);
  const [candidate, setCandidate] = useState<DefaultBranchPlan | null>(null);
  const [outcome, setOutcome] = useState<{ key: OfficeKey; name?: string; commit?: string } | null>(null);
  const eligible = useRef(false);
  eligible.current = autoUpdateDefault && !blocked;
  const allowed = () => dialog.current?.open && eligible.current && projectWorktree(project, loadSettings())?.autoUpdateDefault === true;

  // キーで開く時は確認前に取得・切り替えをしない。読み取り中にも閉じられる。
  useEffect(() => {
    if (!byKey) return;
    let live = true;
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    void Promise.all([currentBranch(workspace), worktreeBases(workspace)]).then(([name, all]) => {
      if (!live || !el?.open) return;
      const { choices, ...info } = localBranches(name, all);
      setPosition(info);
      setBranches(choices);
      setLimited(all.length >= 500);
    }).catch((error) => {
      if (live) setError(branchError(error));
    }).finally(() => { if (live) setReading(false); });
    return () => { live = false; };
  }, [byKey, workspace]);

  const perform = async (action: () => Promise<void>) => {
    if (busy || blocked) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setPlan(null);
      setError(branchError(e));
    } finally {
      setBusy(false);
    }
  };

  const open = (pull: boolean) => {
    setPlan(null);
    setUpdate(pull);
    setSelected("");
    setCandidate(null);
    setOutcome(null);
    setUpstream("");
    setBranches([]);
    setFetched(false);
    setLimited(false);
    if (!dialog.current?.open) {
      setRefresh(false);
      dialog.current?.showModal();
    }
    void perform(async () => {
      if (pull) {
        const target = await branchUpstream(workspace, branch, head);
        setUpstream(target);
        if (allowed()) {
          try {
            const info = await planDefaultBranch(workspace, branch, head);
            if (info.head !== head || info.branch !== branch || "origin/" + info.upstream !== target) throw new Error("DEFAULT_CHANGED");
            if (allowed()) setCandidate(info);
          } catch (error) { setOutcome({ key: defaultError(error) }); }
        }
      } else {
        const all = await worktreeBases(workspace);
        setLimited(all.length >= 500);
        setBranches(all.filter((b) => b.reference.startsWith(prefix) && b.reference !== prefix + branch));
      }
    });
  };

  const updateDefault = async (info: DefaultBranchPlan) => {
    // 取得中に設定を変えたり、画面を離れたりしたときは自動で反映しない。
    const name = info.target;
    setCandidate(null);
    try {
      if (!allowed()) return setOutcome({ key: "git.defaultCancelled" });
      const commit = await fetchDefaultBranch(workspace, info);
      if (!allowed()) return setOutcome({ key: "git.defaultCancelled" });
      await advanceDefaultBranch(workspace, info, commit);
      setOutcome({ key: commit === info.previous ? "git.defaultCurrent" : "git.defaultUpdated", name, commit: commit.slice(0, 10) });
    } catch (error) { setOutcome({ key: defaultError(error) }); }
  };

  const review = (download: boolean) => void perform(async () => {
    setPlan(null);
    if (download) {
      setRefresh(true);
      await fetchBranch(workspace, branch, head, upstream);
      setFetched(true);
      if (candidate) await updateDefault(candidate);
    }
    const next = await previewBranch(workspace, update ? null : selected);
    const base = branches.find((b) => b.reference === prefix + selected);
    if (next.workspace !== workspace || next.head !== head || next.branch !== branch || next.update !== update ||
        (update ? next.target !== upstream : next.target !== selected || next.commit !== base?.commit)) {
      throw new Error("BRANCH_CHANGED");
    }
    setPlan(next);
  });

  const submit = () => void perform(async () => {
    if (!plan?.canApply || blocked) return;
    setRefresh(true);
    await onApply(plan);
    dialog.current?.close();
  });

  const title = t(update ? "git.updateTitle" : "git.switchTitle");
  return (
    <>
      {!shortcut && <div className="grid gap-1.5 py-2">
        <button type="button" className={button} onClick={() => open(false)} disabled={busy || blocked}>
          <GitBranch size={14} aria-hidden="true" />{t("git.switchTitle")}
        </button>
        <button type="button" className={button} onClick={() => open(true)} disabled={busy || blocked}>
          <ArrowDownToLine size={14} aria-hidden="true" />{t("git.updateTitle")}
        </button>
        {blocked && <p>{t("git.wait")}</p>}
      </div>}
      <dialog ref={dialog} data-local-branches="" aria-label={title} onCancel={(e) => { if (busy) e.preventDefault(); }}
        onClose={() => { if (shortcut) shortcut.close(); else if (refresh) onRefresh?.(); }}
        className="m-auto max-h-[90vh] w-[min(92vw,42rem)] overflow-auto rounded-xl bg-white p-5 text-sm text-slate-900 shadow-xl backdrop:bg-black/40">
        <div className="grid min-w-0 gap-3">
          <h2 className="text-lg font-bold">{title}</h2>
          <p className="break-all rounded-lg bg-slate-100 p-3 font-mono text-xs">{workspace}{branch && <><br />{branch} · {head.slice(0, 10)}</>}</p>
          {!plan && (update ? upstream && <>
            {error && fetched && <button type="button" className={button} disabled={busy || blocked} onClick={() => open(true)}>{t("git.back")}</button>}
            <p className="break-all">{t("git.remoteHint", { name: upstream })}</p>
            {candidate && autoUpdateDefault && <p className="break-all rounded bg-indigo-50 p-2 text-indigo-950">
              {t("git.defaultBefore", { name: candidate.target, commit: candidate.previous.slice(0, 10) })}
            </p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primary} disabled={busy || blocked || (!!error && fetched)} onClick={() => review(true)}>{t("git.fetchReview")}</button>
              <button type="button" className={button} disabled={busy || blocked} onClick={() => review(false)}>{t("git.cached")}</button>
            </div>
          </> : <>
            {branches.length > 0 ? <label className="grid min-w-0 gap-1 font-semibold">{t("git.choose")}
              <select className="w-full min-w-0 rounded-md border p-2 font-mono text-sm" disabled={busy || blocked} value={selected}
                onChange={(e) => { setSelected(e.target.value); setError(null); }}>
                <option value="">{t("git.chooseHint")}</option>
                {branches.map((b) => <option key={b.reference} value={b.reference.slice(prefix.length)}>
                  {b.reference.slice(prefix.length)} · {b.commit.slice(0, 10)}
                </option>)}
              </select>
            </label> : !reading && !busy && !error && <p>{t("git.none")}</p>}
            {limited && <p>{t("split.baseLimit")}</p>}
          </>)}
          {fetched && <p role="status">{t("git.fetched")}</p>}
          {outcome && <p role="status" className="break-all rounded bg-slate-100 p-2">
            {t(outcome.key, { name: outcome.name ?? "", commit: outcome.commit ?? "" })}
          </p>}
          {plan && <>
            <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
              <p className="font-semibold">{t("git.whole", { root: plan.root })}</p>
              <p className="font-mono text-xs">{branch} · {head.slice(0, 10)} → {plan.target} · {plan.commit.slice(0, 10)}</p>
              <p>{t("git.count", { total: plan.files.length, added: plan.added.length, removed: plan.removed.length })}</p>
            </div>
            {!!plan.files.length && <ul className="max-h-[30vh] overflow-auto rounded-md border bg-slate-50 p-3 font-mono text-xs">
              {plan.files.map((file) => <li className="flex gap-2 py-0.5" key={file}>
                <span className="shrink-0 font-semibold">{t(plan.added.includes(file) ? "git.add" : plan.removed.includes(file) ? "git.remove" : "git.edit")}</span>
                <bdi className="break-all">{file}</bdi>
              </li>)}
            </ul>}
            {plan.reason && <p className="text-amber-900" role="alert">{t(("git." + plan.reason) as OfficeKey)}</p>}
            {plan.canApply && <>
              <p>{t(update ? "git.ffHint" : "git.switchHint")}</p>
              <p className="rounded-md bg-amber-50 p-3 text-xs leading-relaxed text-amber-950">{t("git.restart")}</p>
            </>}
          </>}
          {error && <p role="alert" className="text-red-800">{t(error)}</p>}
          {blocked && <p role="alert">{t("git.wait")}</p>}
          {(reading || busy) && <p role="status">{t("git.working")}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={button} disabled={busy} onClick={() => dialog.current?.close()}>{t("staff.close")}</button>
            {plan && <button type="button" className={button} disabled={busy || blocked} onClick={() => update ? open(true) : setPlan(null)}>{t("git.back")}</button>}
            {!update && !plan && selected && <button type="button" className={primary} disabled={busy || blocked} onClick={() => review(false)}>{t("git.review")}</button>}
            {plan?.canApply && <button type="button" className={primary + " min-w-0 [overflow-wrap:anywhere]"} disabled={busy || blocked} onClick={submit}>
              {t(update ? "git.applyUpdate" : "git.applySwitch", { name: plan.target })}
            </button>}
          </div>
        </div>
      </dialog>
    </>
  );
}
