"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { loadOffices } from "@/lib/office/store";
import { useOfficeT } from "@/lib/office/i18n";
import { isTauri, pickWorkspace } from "@/lib/tauri";
import { readProjectRaw, subscribePreferences, type ProjectTarget } from "@/lib/project-preferences";
import {
  contextPaths, duplicate, maxRepositories, parseRepositories, probeRepository, repositoryCaption,
  repositoryListKey, saveRepositories, type ProjectRepository, type RelatedRepository,
} from "@/lib/project-repositories";

function useFolders(project: string | null) {
  const key = repositoryListKey(project);
  const raw = useSyncExternalStore(subscribePreferences, () => readProjectRaw(key), () => null);
  return { raw, list: parseRepositories(raw) };
}
const action = "py-1 text-left font-medium underline underline-offset-4 disabled:opacity-50";

export function ProjectRepositories({ target }: { target: ProjectTarget }) {
  const { t } = useTranslation();
  const { raw, list } = useFolders(target.root);
  const [notice, setNotice] = useState<string>();
  const [checking, setChecking] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const request = useRef(0);
  const folders = list?.folders ?? [];
  useEffect(() => () => { request.current++; }, []);
  const save = (next: ProjectRepository[], repair = false) => {
    setNotice("projectPrefs." + saveRepositories(target, loadOffices(), raw, next, repair));
  };
  const sharing = list?.shareFrom === target.root;
  const changeSharing = async () => {
    const op = ++request.current;
    const current = () => details.current?.open && request.current === op;
    const paths = contextPaths(folders);
    if (!sharing && !paths) return setNotice("repos.tooMany");
    setChecking(true);
    try {
      if (!sharing && !await askUser(t("repos.confirmPaths", { folder:target.root }) + "\n\n" + paths!.join("\n"))) return;
      if (current()) setNotice("projectPrefs." + saveRepositories(target,loadOffices(),raw,folders,false,!sharing));
    } finally { if (current()) setChecking(false); }
  };
  const add = async () => {
    const n = ++request.current;
    setChecking(true);
    setNotice(undefined);
    const current = () => request.current === n && details.current?.open;
    try {
      const path = await pickWorkspace({ defaultPath: target.root, title: t("repos.add") });
      if (!current() || !path) return;
      const record = await probeRepository(target.root, path);
      if (!current()) return;
      if (record.path !== path) setNotice("repos.invalid");
      else if (duplicate(folders, record)) setNotice("repos.duplicate");
      else save([...folders, record]);
    } catch (e) {
      if (current()) setNotice(String(e).includes("REPOSITORY_SAME") ? "repos.duplicate" : "repos.invalid");
    } finally {
      if (request.current === n) setChecking(false);
    }
  };
  return <details ref={details} onToggle={(e) => {
    if (!e.currentTarget.open) {
      request.current++;
      setChecking(false);
      setNotice(undefined);
    }
  }}>
    <summary tabIndex={0} data-testid="setting-projectRepositories" className="cursor-pointer py-1 font-medium"><SettingTile item="projectRepositories" />
      {t("settingsItem.projectRepositories")}{folders.length > 0 && ` (${folders.length})`}
    </summary>
    <div className="space-y-2 pt-1 text-xs [overflow-wrap:anywhere]">
      <p>{t("repos.hint")}</p>
      {notice && <p role={notice === "projectPrefs.saved" ? "status" : "alert"}>{t(notice)}</p>}
      {!list ? <>
        <p role="alert">{t("projectPrefs.invalid")}</p>
        {typeof raw === "string" && <button type="button" className={action} onClick={async () => {
          if (await askUser(t("repos.repair", { folder: target.root }))) save([], true);
        }}>{t("repos.repairAction")}</button>}
      </> : <fieldset disabled={checking} className="min-w-0" aria-busy={checking}>
        {folders.map((folder) => <div key={folder.identity} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1">
          <bdi dir="ltr" className="min-w-0 select-text">{folder.path}</bdi>
          <button type="button" className={action} aria-label={t("repos.remove") + " · " + folder.path} onClick={async () => {
            if (await askUser(t("repos.removeConfirm", { folder: folder.path }))) save(folders.filter((f) => f !== folder));
          }}>{t("repos.remove")}</button>
        </div>)}
        {!!folders.length && <>
          <label className="flex items-start gap-2 py-1">
            <input type="checkbox" role="switch" data-repository-paths="" checked={sharing} onChange={() => void changeSharing()} />
            {t("repos.sharePaths")}
          </label>
          <p>{t("repos.shareHint")}</p>
        </>}
        {folders.length >= maxRepositories ? <p>{t("repos.limit")}</p> :
          <button type="button" className={action} disabled={!isTauri()} onClick={() => void add()}>{t("repos.add")}{checking && "…"}</button>}
      </fieldset>}
    </div>
  </details>;
}

// 参照の選択はこのパネルだけに置く。他の会話・コマンド・送信先には渡さない。
export function RepositorySelection({ project, children }: {
  project: string | null; children: (selected?: RelatedRepository) => ReactNode;
}) {
  const { t } = useTranslation();
  const { t: chat } = useOfficeT();
  const { list } = useFolders(project);
  const [id, setId] = useState("");
  const all = list?.folders ?? [];
  const found = all.find((r) => r.identity === id);
  if (!project || (!all.length && !id)) return children();
  return <div data-repository-selection="" className="min-w-0 space-y-2 text-xs [overflow-wrap:anywhere]">
    <label className="block">{t("repos.pick")}
      <select value={id} onChange={(e) => setId(e.target.value)}
        className="mt-1 block w-full min-w-0 max-w-full rounded-lg bg-[var(--color-panel)] px-2 py-2 text-[var(--color-text)]">
        <option value="">{t("repos.current")}</option>
        {id && !found && <option value={id} disabled>—</option>}
        {all.map((repo) => <option key={repo.identity} value={repo.identity}>{repositoryCaption(repo)}</option>)}
      </select>
    </label>
    {found ? <>
      <bdi dir="ltr" className="block select-text">{found.path}</bdi>
      <p>{t("repos.linked")}</p>
      {children({ project, repository: found })}
    </> : id ? <p role="alert">{chat("repos.changed")}</p> : children()}
  </div>;
}
