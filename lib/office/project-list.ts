import { catalogRaw, parseCatalog } from "../project-catalog";
import { folderProject, groupProjects, type Project } from "./projects";
import type { Office } from "./types";

/** 画面に出すプロジェクト。名前を付けて登録した物と、会話のフォルダから分かる物を一つにそろえる。 */
export interface NamedProject {
  /** 会話の一覧の束（groupProjects）と同じ番号 */
  key: string;
  root: string;
  name: string;
  /** 本人が名前を付けたか（付けていなければフォルダ名） */
  named: boolean;
  conversations: Office[];
  latest: number;
}

export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/**
 * 前の版から続く会話も、登録し直さずにここへ出る。一覧から外した物（closed）は、残った会話が無い限り出さない。
 * 新しい順。latest を渡さなければ会話の記録の日時で並べる。
 */
export function listProjects(offices: Office[], closed: Project[] | null, latest: (o: Office) => number = (o) => o.updatedAt || o.createdAt): NamedProject[] {
  const found = new Map<string, NamedProject>();
  for (const { id, workspace, conversations } of groupProjects(offices)) {
    if (!workspace) continue;
    found.set(id, { key: id, root: workspace, name: folderName(workspace), named: false, conversations,
      latest: Math.max(...conversations.map(latest).map((n) => Number.isFinite(n) ? n : 0)) });
  }
  const hidden = new Set(closed?.map((p) => p.id));
  for (const saved of parseCatalog(catalogRaw()) ?? []) {
    const key = folderProject(saved.root);
    const open = found.get(key);
    if (!open && hidden.has(key)) continue;
    found.set(key, { key, root: open?.root ?? saved.root, name: saved.name ?? folderName(saved.root), named: !!saved.name,
      conversations: open?.conversations ?? [], latest: Math.max(open?.latest ?? 0, saved.createdAt) });
  }
  return [...found.values()].sort((a, b) => b.latest - a.latest || a.name.localeCompare(b.name));
}

export const projectAt = (list: NamedProject[], folder: string | null | undefined) =>
  folder ? list.find((p) => p.key === folderProject(folder)) : undefined;

/** 選ぶ欄の文字。同じ名前が2つあるときだけ場所を添える。 */
export function projectTitle(project: NamedProject, list: NamedProject[]) {
  return list.some((p) => p !== project && p.name === project.name) ? project.name + " · " + project.root : project.name;
}

const scopeKey = "unicrew.project.scope.v1";
const scopeChanged = "unicrew:project-scope";
/** 会話の一覧をどのプロジェクトに絞っているか（空＝すべて）。 */
export function readScope() {
  try { return localStorage.getItem(scopeKey) ?? ""; } catch { return ""; }
}
export function saveScope(key: string) {
  try {
    if (key) localStorage.setItem(scopeKey, key);
    else localStorage.removeItem(scopeKey);
  } catch { /* 次に開いたときは、すべてを出す */ }
  window.dispatchEvent(new Event(scopeChanged));
}
export function subscribeScope(changed: () => void) {
  // 別の窓で絞り込みを変えたときも、表示と、新しい会話の始まりの場所を食い違わせない。
  const other = (e: StorageEvent) => { if (e.key === scopeKey || e.key === null) changed(); };
  window.addEventListener(scopeChanged, changed);
  window.addEventListener("storage", other);
  return () => {
    window.removeEventListener(scopeChanged, changed);
    window.removeEventListener("storage", other);
  };
}

/** 絞り込みに使えるのは、会話のあるプロジェクトだけ。一覧の表示と、新しい会話の始まりの場所で同じ決まりを使う。 */
export const scopedProject = (list: NamedProject[], key = readScope()) =>
  list.find((p) => p.key === key && p.conversations.length);

/** 戻した・足した会話が絞り込みで隠れないようにする。 */
export function revealProject(folder: string | null | undefined) {
  const scope = readScope();
  if (scope && (!folder || scope !== folderProject(folder))) saveScope("");
}
