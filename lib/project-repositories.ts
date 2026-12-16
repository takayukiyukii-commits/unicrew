import {
  preferenceKey, readProjectRaw, saveProjectSection, sectionPreferenceKey, type ProjectTarget,
} from "./project-preferences";
import type { Office } from "./office/types";

// T3 Code 64fe9a63 packages/contracts/src/workspaceFolders.ts の TaskFolderRepository を参照。
// 登録はこの端末の一覧だけ。会話の作業場所や AI の権限は書き換えない。
export interface ProjectRepository { path: string; identity: string; shared: string }
export interface RelatedRepository { project: string; repository: ProjectRepository }
export interface RepositoryList { folders?: ProjectRepository[] }
export const maxRepositories = 32;
export const repositoryListKey = (project: string | null) => sectionPreferenceKey(project, "repositories");
const keyFormat = /^[0-9a-f]{64}$/;

function valid(entry: ProjectRepository) {
  return entry && typeof entry === "object" && Object.keys(entry).length === 3 &&
    typeof entry.path === "string" && !!preferenceKey(entry.path) &&
    !/[\u202a-\u202e\u2066-\u2069]/.test(entry.path) &&
    typeof entry.identity === "string" && keyFormat.test(entry.identity) &&
    typeof entry.shared === "string" && keyFormat.test(entry.shared);
}

export function duplicate(folders: ProjectRepository[], repository: ProjectRepository) {
  return folders.some((r) => r.shared === repository.shared || r.identity === repository.identity ||
    preferenceKey(r.path) === preferenceKey(repository.path));
}

export function parseRepositories(raw: string | null | undefined): RepositoryList | null {
  if (raw == null) return raw === null ? {} : null;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((k) => k !== "folders")) return null;
    if (!Object.hasOwn(data, "folders")) return {};
    if (!Array.isArray(data.folders) || data.folders.length > maxRepositories) return null;
    const folders: ProjectRepository[] = [];
    for (const entry of data.folders) {
      if (!valid(entry) || duplicate(folders, entry)) return null;
      folders.push(entry);
    }
    return { folders };
  } catch { return null; }
}

export function saveRepositories(target: ProjectTarget, offices: Office[], previous: string | null | undefined,
                                 folders: ProjectRepository[], repair = false) {
  if (folders.some((r) => preferenceKey(r.path) === preferenceKey(target.root))) return "invalid";
  return saveProjectSection<RepositoryList>("repositories", parseRepositories, target, offices,
    previous, folders.length ? { folders } : {}, repair);
}

export async function probeRepository(project: string, path: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<ProjectRepository>("project_repository", { project, path });
}

export function sameRepository(a: ProjectRepository, b: ProjectRepository) {
  return a.identity === b.identity && a.shared === b.shared && a.path === b.path;
}

// 読み取りの前後で同じ登録・同じフォルダを照合する。外した直後や再作成後の応答も使わない。
export async function readRelated<T>(scope: RelatedRepository | undefined, workspace: string, read: () => Promise<T>,
                                      probe = probeRepository): Promise<T> {
  if (!scope) return read();
  const { project, repository } = scope;
  const verify = async () => {
    if (workspace !== repository.path || preferenceKey(project) === preferenceKey(workspace)) throw Error("REPOSITORY_CHANGED");
    const fresh = await probe(project, workspace).catch(() => null);
    const list = parseRepositories(readProjectRaw(repositoryListKey(project)));
    if (!fresh || !sameRepository(fresh, repository) || !list?.folders?.some((r) => sameRepository(r, repository))) {
      throw Error("REPOSITORY_CHANGED");
    }
  };
  await verify();
  const result = await read();
  await verify();
  return result;
}

export function repositoryCaption(item: ProjectRepository) {
  return (item.path.split(/[\\/]/).filter(Boolean).at(-1) ?? item.path) + " · " + item.identity.slice(0, 8);
}
