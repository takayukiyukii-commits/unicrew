import { findHiddenChars } from "../hidden-chars";

export type ReferenceKind = "file" | "claude" | "codex";
export interface ReferenceEntry {
  name: string;
  kind: "file" | "directory" | "project" | "user";
  userInvocable?: boolean;
}
export interface ReferenceList { entries: ReferenceEntry[]; truncated: boolean }
export interface Trigger {
  kind: ReferenceKind;
  directory: string;
  query: string;
  start: number;
  end: number;
}
const invalidPart = (part: string) => !part || part.startsWith(".") || part !== part.trim() ||
  /[\\/:"]/.test(part) || /\p{Cc}|\p{Zl}|\p{Zp}/u.test(part) || findHiddenChars(part).length > 0;
const skillName = /^[\p{L}_-][\p{L}\p{M}\p{N}._-]*$/u;

// メールアドレス・金額・語の途中は対象外。空白を含む名前は @"資料 1/..." の形で扱う。
export function referenceAt(value: string, caret: number, provider: string): Trigger | undefined {
  if (caret < 1 || caret > value.length || (value[caret] && !/[\s、。）」】,)]/.test(value[caret]))) return;
  const prefix = value.slice(0, caret);
  const match = /(?:^|[\s（(「【])(@(?:"[^"\r\n]*|[^\s"]*)|\$[^\s$"]*)$/u.exec(prefix);
  if (!match) return;
  const token = match[1];
  const position = { start: caret - token.length, end: caret };
  if (token.startsWith("$")) {
    if (provider !== "claude" && provider !== "codex") return;
    const query = token.slice(1);
    if ((query && !skillName.test(query)) || findHiddenChars(query).length) return;
    return { kind: provider, directory: "", query, ...position };
  }
  const path = token.slice(token.startsWith('@"') ? 2 : 1);
  const parts = path.split("/");
  const query = parts.pop()!;
  if (path.length > 1024 || parts.length > 32 || parts.some(invalidPart) ||
      (query && invalidPart(query))) return;
  return { kind: "file", directory: parts.join("/"), query, ...position };
}

export function referenceChoices(list: ReferenceList, trigger: Trigger): ReferenceEntry[] {
  const lower = (s: string) => s.normalize("NFC").toLowerCase();
  const term = lower(trigger.query);
  const choices = new Map<string, ReferenceEntry>();
  for (const item of list.entries) {
    if (typeof item?.name !== "string" || invalidPart(item.name)) continue;
    if (trigger.kind === "file") {
      if (item.kind !== "file" && item.kind !== "directory") continue;
    } else if ((item.kind !== "project" && item.kind !== "user") || !skillName.test(item.name)) continue;
    if (!lower(item.name).includes(term)) continue;
    if (!choices.has(item.name) || item.kind === "project") choices.set(item.name, item);
  }
  const rank = (entry: ReferenceEntry) => lower(entry.name) === term ? 0 : lower(entry.name).startsWith(term) ? 1 : 2;
  return [...choices.values()].sort((a, b) => rank(a) - rank(b) ||
    Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name)).slice(0, 12);
}

export function insertReference(value: string, trigger: Trigger, item: ReferenceEntry) {
  const path = (trigger.directory ? trigger.directory + "/" : "") + item.name;
  const folder = item.kind === "directory";
  const quote = /[\s、。）」】,)]/.test(path);
  const text = trigger.kind === "file"
    ? "@" + (quote ? '"' : "") + path + (folder ? "/" : quote ? '"' : "")
    : "$" + item.name;
  const tail = value.slice(trigger.end);
  const head = value.slice(0, trigger.start) + text + (!folder && !tail ? " " : "");
  if (head.length + tail.length > 4000 || (folder && !referenceAt(head + tail, head.length, ""))) return;
  return { value: head + tail, caret: head.length, folder };
}
