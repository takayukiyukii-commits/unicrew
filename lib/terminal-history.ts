// 通常画面に表示済みの文字だけを手元の履歴にする。制御文字や端末への入力を再生しない。
import type { StaffTerminal } from "./staff-terminal";
import { sameStaffTerminal } from "./staff-terminal";
import { shareable } from "./office/workspace-scope";
import { containsManual, manualChanged } from "./office/shareable";
import type { Office } from "./office/types";

type BufferLine = { isWrapped: boolean; translateToString: (trim: boolean) => string };
export type DisplayBuffer = { length: number; getLine: (row: number) => BufferLine | undefined };
const live = new Map<StaffTerminal, () => DisplayBuffer | undefined>();
export function offerTerminal(owner: StaffTerminal, read: () => DisplayBuffer | undefined) {
  live.set(owner, read);
  return () => { if (live.get(owner) === read) live.delete(owner); };
}
// 端末の表示は会話の記録と違い、行に保護の印を付けられない。変更前の手順を開いている間だけ覚えて照合する。
// 端末もこの画面と一緒に終わるため保存はしない。
const earlier = new Map<string, Pick<Office, "staff">[]>();
const place = (id: string, createdAt: number) => JSON.stringify([id, createdAt]);
export function rememberManuals(before: Office, next: Office) {
  if (before.id !== next.id || before.createdAt !== next.createdAt || !manualChanged(before, next)) return;
  const key = place(before.id, before.createdAt);
  earlier.set(key, [...earlier.get(key) ?? [], { staff: before.staff }]);
}
export function displayedTerminal(owner: StaffTerminal): { text: string; hidden: boolean } {
  const matched = [...live].filter(([candidate]) => sameStaffTerminal(candidate, owner));
  const buffer = matched.length === 1 ? matched[0][1]() : undefined;
  const whole = buffer ? historyLines(buffer).slice(-100).join("\n") : "";
  // 行の途中から出すと、手順の一部だけが残って照合をすり抜ける。切れた先頭の行は出さない。
  const cut = whole.slice(-16_000);
  const text = cut.length === whole.length || whole[whole.length - cut.length - 1] === "\n" ? whole.slice(-16_000)
    : cut.includes("\n") ? cut.slice(cut.indexOf("\n") + 1) : "";
  const past = text ? earlier.get(place(owner.target.id, owner.createdAt)) ?? [] : [];
  return { text, hidden: past.some((office) => containsManual(office, text)) };
}
export type HistoryPage = { id: string; at: number; lines: string[] };
export type TerminalHistory = { revision: string; pages: HistoryPage[] };
const rows = 5000, bytes = 8 * 1024 * 1024;
const encoded = new TextEncoder();
const hidden = "[…]";
export async function historyId(owner: StaffTerminal) {
  const { id, workspace, root, branch, localBranch, folderVisit } = owner.target;
  // 改名で変わらない組合せ。フォルダ名や担当の名前を索引に書かない。
  const body = [id, owner.createdAt, owner.staffId, !!owner.main, workspace, root, branch, localBranch, folderVisit];
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", encoded.encode(JSON.stringify(body)))))
    .map((v) => v.toString(16).padStart(2, "0")).join("");
}

function safeLine(line: string) {
  if (!line.trim()) return "";
  if (!shareable(line, 16_000) || /(?:pass(?:word|phrase)|passwd|token|secret|api[ _-]?key|認証情報|秘密鍵|パスワード|確認コード|暗証番号|cookie|bearer|authorization|-----BEGIN |[A-Za-z0-9+_=-]{40})/iu.test(line)) return hidden;
  return line;
}

export function historyLines(buffer: DisplayBuffer): string[] {
  const lines: string[] = [];
  let value = "", omitted = false;
  function pushLine() {
    const text = omitted ? hidden : safeLine(value.trimEnd());
    if (text !== hidden || lines.at(-1) !== hidden) lines.push(text);
    value = ""; omitted = false;
  }
  for (let i = Math.max(0, buffer.length - rows); i < buffer.length; i++) {
    const line = buffer.getLine(i);
    if (!line) continue;
    if (!line.isWrapped) {
      if (value || omitted || lines.length) pushLine();
    } else if (!value) omitted = true;
    if (!omitted) {
      value += line.translateToString(true);
      if (value.length > 16000) omitted = true;
    }
  }
  if (value || omitted) pushLine();
  while (lines.at(-1) === "") lines.pop();
  return lines;
}

// 一度の起動分を置き換える。次の起動時にプロンプトだけで前回分を上書きしない。
export function withPage(record: TerminalHistory, page: HistoryPage): TerminalHistory {
  const pages: HistoryPage[] = [];
  let left = rows, remaining = bytes;
  for (const item of [page, ...record.pages.filter((p) => p.id !== page.id)]) {
    const lines: string[] = [];
    for (let i = item.lines.length - 1; i >= 0 && left > 0; i--) {
      const line = item.lines[i];
      remaining -= encoded.encode(line).length + 1;
      if (remaining < 0) break;
      lines.push(line);
      left--;
    }
    if (lines.length) pages.push({ ...item, lines: lines.reverse() });
    if (remaining < 0 || !left) break;
  }
  return { ...record, pages };
}

function checkHistory(raw: unknown): raw is TerminalHistory {
  if (!raw || typeof raw !== "object") return false;
  const value = raw as TerminalHistory;
  return typeof value.revision === "string" && Array.isArray(value.pages) && value.pages.length <= rows &&
    value.pages.every((p) => p && typeof p.id === "string" && Number.isSafeInteger(p.at) &&
      Array.isArray(p.lines) && p.lines.every((s: unknown) => typeof s === "string"));
}
const store = "display";
function storage(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("unicrew-terminal-history", 1);
    req.onupgradeneeded = () => req.result.createObjectStore(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(Error("history-open"));
    req.onblocked = () => reject(Error("history-blocked"));
  });
}
type Change = { kind: "start" } | { kind: "stop"; revision: string } | { kind: "save"; revision: string; page: HistoryPage };
export async function terminalHistory(key: string, change?: Change): Promise<TerminalHistory | undefined> {
  const db = await storage();
  try {
    return await new Promise<TerminalHistory | undefined>((resolve, reject) => {
      const tx = db.transaction(store, change ? "readwrite" : "readonly");
      const table = tx.objectStore(store);
      const read = table.get(key);
      let record: TerminalHistory | undefined;
      tx.oncomplete = () => resolve(record);
      tx.onabort = () => reject(Error("history-conflict"));
      read.onsuccess = () => {
        const raw: unknown = read.result;
        if (raw !== undefined && !checkHistory(raw)) { tx.abort(); return; }
        record = raw;
        if (!change) return;
        if (change.kind === "start") {
          if (record) { tx.abort(); return; }
          record = { revision: crypto.randomUUID(), pages: [] };
        } else {
          // 別窓で消した後、遅れて届いた保存で元に戻さない。
          if (!record || record.revision !== change.revision) { tx.abort(); return; }
          if (change.kind === "stop") { table.delete(key); record = undefined; return; }
          record = withPage(record, change.page);
        }
        table.put(record, key);
      };
    });
  } finally { db.close(); }
}
