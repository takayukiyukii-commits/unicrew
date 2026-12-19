import { findHiddenChars } from "./hidden-chars";
import { projectMatchPath } from "./project-search";

export type NameChannel = "picker" | "reference" | "explorer" | "draft";
export type NameResult = {paths:string[]; truncated:boolean; skipped:number};
export type AddFileToChat = (owner: import("./staff-terminal").StaffTerminal, relative: string) => boolean;

export function validProjectFile(path: unknown): path is string {
  if (typeof path !== "string" || path.length > 4096 || !projectMatchPath("/", path) ||
      /["\p{Cs}\p{Zl}\p{Zp}]/u.test(path) || findHiddenChars(path).length) return false;
  return path.split("/").every(part => !part.startsWith(".") && part === part.trim() &&
    !/^(?:credentials\.json|id_ed25519|id_rsa|node_modules|target|__pycache__|.*\.(?:key|pem|p12|pfx))$/i.test(part));
}

/** 一覧から入力するのは作業場所を基準にした名前だけ。似た名前の隣の場所は許さない。 */
export function projectFileWithin(folder: string, path: string) {
  const normalized = (v: string) => v.replace(/\\/g, "/");
  const prefix = normalized(folder).replace(/\/+$/, "") + "/";
  const target = normalized(path);
  if (!folder || !target.startsWith(prefix)) return null;
  const relative = target.slice(prefix.length);
  return validProjectFile(relative) ? relative : null;
}

export function asFileReference(path: string) {
  if (!validProjectFile(path) || path.length > 1024 || path.split("/").length > 33 ||
      path.includes("[[") || path.includes("]]")) return null;
  return /[\s、。）」】,)]/.test(path) ? '@"' + path + '"' : "@" + path;
}
