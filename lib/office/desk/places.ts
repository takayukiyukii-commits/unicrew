import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { getLocale } from "../../i18n";
import { catalogRaw } from "../../project-catalog";
import { projectRoot } from "../../project-preferences";
import { folderName, listProjects } from "../project-list";
import { folderProject } from "../projects";
import { shareable } from "../shareable";
import { closedProjects, PROJECTS_KEY } from "../store";
import type { Office } from "../types";

/** 端末に出す作業場所。root は PC の中だけで使う。 */
export interface DeskPlace { id: string; name: string; folder?: string; root: string }

const SALT = "unicrew.desk.place.v1";
const MAX_PLACES = 200;
let spare: string | undefined;

// この PC だけの文字。フォルダの名前から番号を言い当てられないようにする。
function salt() {
  try {
    const saved = localStorage.getItem(SALT);
    if (saved && /^[\w-]{20,80}$/.test(saved)) return saved;
    spare ??= crypto.randomUUID();
    localStorage.setItem(SALT, spare);
    return spare;
  } catch { return spare ??= crypto.randomUUID(); }
}

const marks = new Map<string, string>();
/**
 * 作業場所の印。同じフォルダなら、書き方（\ と /・大文字小文字）が違っても、つなぎ直しても、起動し直しても同じになる。
 * 場所の無い会話は、全部で1つの印にする（選べる場所には出さない）。
 */
export function placeMark(folder: string | null | undefined): string {
  const place = typeof folder === "string" && folder.trim() ? folder : "";
  const key = salt() + "\n" + place;
  const known = marks.get(key);
  if (known) return known;
  const id = bytesToHex(sha256(utf8ToBytes(salt() + "\n" + (place && folderProject(place))))).slice(0, 32);
  if (marks.size >= 2000) marks.clear();
  marks.set(key, id);
  return id;
}
export const placeOf = (office: Office) => placeMark(projectRoot(office));

const home = /^(?:[a-z]:[\\/]+users|\/users|\/home|\\\\wsl(?:\$|\.localhost)\\[^\\]+\\home)[\\/]+[^\\/]+/i;
/** 場所の末尾2つまで。PC のユーザー名は出さない。 */
export function folderLabel(root: string): string {
  const own = home.exec(root)?.[0];
  const parts = root.slice(own?.length ?? 0).split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts.slice(-2).join("/") : own ? getLocale() === "en" ? "Home folder" : "ホームフォルダ" : "";
}

function describe(name: string, named: boolean, root: string) {
  const folder = folderLabel(root);
  const text = !named && home.exec(root)?.[0].length === root.replace(/[\\/]+$/, "").length ? folder : name;
  return {
    name: shareable(text, 200) ? text : getLocale() === "en" ? "Visible on PC only" : "PCでのみ表示",
    ...(folder && folder !== text && shareable(folder, 400) ? { folder } : {}),
  };
}

let last: { offices: Office[]; raw: string | null; catalog: string | null | undefined; locale: string; salt: string; list: DeskPlace[] } | undefined;
/** PC の「新しい会話」と同じ場所を同じ順で。登録しただけの場所も入れ、一覧から外した場所は入れない。 */
export function listPlaces(offices: Office[]): DeskPlace[] {
  let raw: string | null;
  try { raw = localStorage.getItem(PROJECTS_KEY); } catch { raw = null; }
  const catalog = catalogRaw(), locale = getLocale(), seed = salt();
  if (last?.offices === offices && last.raw === raw && last.catalog === catalog && last.locale === locale && last.salt === seed) return last.list;
  const list = listProjects(offices, closedProjects()).slice(0, MAX_PLACES)
    .map(({ root, name, named }) => ({ id: placeMark(root), ...describe(name || folderName(root), named, root), root }));
  last = { offices, raw, catalog, locale, salt: seed, list };
  return list;
}
