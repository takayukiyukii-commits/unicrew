"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { FolderClosed, FolderPlus, X } from "lucide-react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { useOfficeT } from "@/lib/office/i18n";
import { listProjects, type NamedProject } from "@/lib/office/project-list";
import type { Project } from "@/lib/office/projects";
import { closedProjects } from "@/lib/office/store";
import { validTitle } from "@/lib/office/thread-title";
import type { Office } from "@/lib/office/types";
import { catalogRaw, nameProject } from "@/lib/project-catalog";
import { preferenceKey, subscribePreferences } from "@/lib/project-preferences";
import { isTauri, pickWorkspace, workspaceMissing } from "@/lib/tauri";
import { ChatButton } from "./ChatHint";
import { ClosedProjects } from "./OfficeDialogs";
import { control, field } from "./TopicDialog";

/** できなかったときは、理由の文を返す。 */
export interface ProjectActions {
  remove: (project: NamedProject) => Promise<string | undefined>;
  /** 場所を選ぶ前から分かっている、変えられない理由。 */
  cannotMove: (project: NamedProject) => string | undefined;
  move: (project: NamedProject, to: string) => Promise<string | undefined>;
  restore: (project: Project) => boolean;
}

/** プロジェクト（名前の付いた作業場所）の一覧。会話とファイルはここからは消えない。 */
export function ProjectsDialog({ offices, actions, onNew, close }: {
  offices: Office[]; actions: ProjectActions; close: () => void;
  onNew?: (folder?: string, topic?: string, fresh?: boolean) => unknown;
}) {
  const { t: tr } = useTranslation();
  const { t } = useOfficeT();
  const dialog = useRef<HTMLDialogElement>(null);
  useSyncExternalStore(subscribePreferences, catalogRaw, () => null);
  const projects = listProjects(offices, closedProjects());
  const [editing, setEditing] = useState<{ key: string; name: string }>();
  const [problem, setProblem] = useState<{ key: string; text: string }>();
  const [working, setWorking] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  const roots = projects.map((p) => p.root).join("\n");
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    // 共有フォルダは、つながらないと長く待たされるので調べない。
    const local = roots.split("\n").filter((root) => root && !/^[\\/]{2}/.test(root));
    void Promise.all(local.map(async (root) => await workspaceMissing(root) ? root : ""))
      .then((gone) => { if (alive) setMissing(gone.filter(Boolean)); });
    return () => { alive = false; };
  }, [roots]);
  const start = (project?: NamedProject) => {
    if (onNew?.(project?.root, undefined, !project) === false) setProblem({ key: project?.key ?? "", text: tr("keys.busy") });
    else close();
  };
  const run = async (project: NamedProject, action: () => Promise<string | undefined>) => {
    setWorking(true);
    setProblem(undefined);
    try {
      const failed = await action();
      if (failed) setProblem({ key: project.key, text: failed });
    } finally { setWorking(false); }
  };
  const rename = (project: NamedProject) => {
    const name = editing!.name.trim();
    // 空にしたら、フォルダ名の表示に戻す。
    const result = name && !validTitle(name) ? "invalid" : nameProject(project.root, validTitle(name) ?? undefined);
    if (result === "saved") { setEditing(undefined); setProblem(undefined); }
    else setProblem({ key: project.key, text: t(result === "invalid" ? "projects.badName" : "projects.failed") });
  };
  const move = (project: NamedProject) => run(project, async () => {
    const reason = actions.cannotMove(project);
    if (reason) return reason;
    const to = await pickWorkspace({ title: t("projects.moveTo", { name: project.name }) });
    if (!to || !await askUser([t("projects.moveConfirm", { name: project.name, from: project.root, to }),
      project.conversations.some((o) => o.parkedWorktree) && t("projects.moveUnlink")].filter(Boolean).join("\n\n"))) return;
    return actions.move(project, to);
  });
  const remove = (project: NamedProject) => run(project, async () => {
    const n = project.conversations.length;
    if (!await askUser(n ? t("projects.removeConfirm", { name: project.name, n }) : t("projects.removeEmpty", { name: project.name }))) return;
    return actions.remove(project);
  });
  return createPortal(<dialog ref={dialog} data-projects-dialog="" aria-label={t("projects.title")}
    className="fixed inset-0 m-auto max-h-[87dvh] w-[34rem] max-w-[94vw] overflow-auto rounded-2xl bg-[var(--color-surface)] p-4 text-[13px] text-[var(--color-text)] shadow-xl backdrop:bg-black/30 [overflow-wrap:anywhere]"
    onCancel={(e) => { e.stopPropagation(); close(); }} onKeyDown={(e) => e.stopPropagation()}>
    <div className="flex items-center gap-2">
      <strong className="min-w-0 flex-1 text-sm">{t("projects.title")}</strong>
      <ChatButton label={tr("common.close")} onClick={close}><X size={16} aria-hidden /></ChatButton>
    </div>
    <p className="mt-1 text-xs text-[var(--color-secondary-text)]">{t("projects.hint")}</p>
    <button type="button" data-new-project="" disabled={!onNew || working} className={control + " mt-2 inline-flex items-center gap-2 font-semibold"}
      onClick={() => start()}><FolderPlus size={15} aria-hidden />{t("setup.newProject")}</button>
    {problem?.key === "" && <p role="alert">{problem.text}</p>}
    {!onNew && <p id="projects-busy" role="status" data-projects-busy="" className="mt-1 text-xs font-semibold">{t("projects.busy")}</p>}
    <ul className="mt-1 space-y-1">
      {projects.map((p) => <li key={p.key} data-project={p.key} className="rounded-lg border-t border-[var(--color-border)] py-2">
        {editing?.key === p.key ? <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); rename(p); }}>
          <label className="min-w-0 flex-1">{t("setup.projectName")}
            <input type="text" autoComplete="off" autoFocus data-project-name="" className={field} value={editing.name}
              placeholder={t("projects.folderName")} onChange={(e) => setEditing({ key: p.key, name: e.target.value.slice(0, 40) })} />
          </label>
          <button type="submit" className={control + " bg-[var(--color-text)] text-[var(--color-surface)]"}>{tr("common.save")}</button>
          <button type="button" className={control} onClick={() => setEditing(undefined)}>{tr("common.cancel")}</button>
        </form> : <div className="flex items-start gap-2 px-1">
          <FolderClosed size={15} aria-hidden className="mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <bdi className="block font-semibold">{p.name}</bdi>
            <bdi dir="ltr" className="block select-text text-xs text-[var(--color-secondary-text)]">{p.root}</bdi>
            <span className="text-xs">{t("projectOffer.count", { n: p.conversations.length })}</span>
            {missing.includes(p.root) && <p role="status" data-missing-folder="" className="text-xs font-semibold">{t("projects.missing")}</p>}
          </div>
        </div>}
        {editing?.key !== p.key && <div className="flex flex-wrap">
          {([
            ["new", tr("palette.thread.new"), !onNew, () => start(p)],
            // ドライブの直下などは、名前や設定を結び付けられない。
            ["rename", t("projects.rename"), !preferenceKey(p.root), () => { setProblem(undefined); setEditing({ key: p.key, name: p.named ? p.name : "" }); }],
            ["move", t("projects.move"), !onNew, () => void move(p)],
            ["remove", t("projects.remove"), !onNew, () => void remove(p)],
          ] as const).map(([id, label, off, press]) => <button key={id} type="button" data-project-action={id} className={control}
            aria-label={`${label} · ${p.name}`} aria-describedby={id !== "rename" && off ? "projects-busy" : undefined}
            disabled={off || working} onClick={press}>{label}</button>)}
        </div>}
        {!preferenceKey(p.root) && <p className="px-2.5 text-xs">{t("projects.rootFolder")}</p>}
        {problem?.key === p.key && <p role="alert" className="px-2.5">{problem.text}</p>}
      </li>)}
    </ul>
    <ClosedProjects restore={actions.restore} />
  </dialog>, document.body);
}
