/**
 * 長い会話の古い行の置き場。会話の本体（localStorage・store.ts）には新しい MAX_LOG 行だけを残し、
 * それより古い行は同じ PC の IndexedDB へ移す。
 *
 * 🚨 行を本体から外すのは、こちらへ書けたと確かめた後だけ（trimMoved）。書けなければ本体に残り続ける。
 * 🚨 途中で閉じても、行が両方にあることはあっても、どちらにも無いことは起きない。読むときは、行のつながり（prev）だけをたどるので重ならない。
 * 前の版（0.14.0 まで）はこの置き場を知らないので、本体の行だけで会話を開く。
 */
import { containsManual } from "./shareable";
import type { BossMessage, Office } from "./types";

/** 会話の本体に残す行の数。画面に最初から描くのもこの行だけ。 */
export const MAX_LOG = 200;
/** 移した・移せなかったの知らせ。detail は { officeId, ok }。 */
export const OLDER_MOVED = "unicrew:older-rows-moved";

/** 行の鍵。番号が同じでも時刻が違えば別の発言なので、上書きしない。 */
export const rowKey = (row: Pick<BossMessage, "id" | "at">) => row.id + "#" + row.at;

/** 書けたと確かめた行。同じ番号でも中身が変われば別の物になるので、変わった行は書き直すまで外さない。 */
const moved = new Map<string, WeakSet<BossMessage>>();
const writing = new WeakSet<BossMessage>();

/** 上限を超えた分のうち、移し終えた行の数（古い側から）。次に trimMoved を通ると、本体から外れる。 */
export function movedCount(officeId: string, rows: BossMessage[]): number {
  const done = moved.get(officeId);
  let n = 0;
  while (done && n < rows.length - MAX_LOG && done.has(rows[n])) n++;
  return n;
}
/** 移し終えた行を外す。残った先頭の行には、1つ前の行の鍵（after）を付ける。 */
export function trimMoved(officeId: string, rows: BossMessage[]): BossMessage[] {
  const n = movedCount(officeId, rows);
  return n ? cutBefore(rows, n) : rows;
}

/** 先頭の n 行を外し、残った先頭の行から前へたどれるようにする。 */
export const cutBefore = (rows: BossMessage[], n: number) => [{ ...rows[n], after: rowKey(rows[n - 1]) }, ...rows.slice(n + 1)];

/** 本体を保存した後に呼ぶ。上限を超えた行を移す。失敗した行は次の保存でもう一度移す。 */
export function moveOlder(officeId: string, log: BossMessage[]): Promise<void> | undefined {
  if (log.length <= MAX_LOG) return;
  const done = moved.get(officeId);
  const links = log.slice(0, -MAX_LOG).map((row, i) => ({ row, prev: i ? rowKey(log[i - 1]) : row.after }))
    .filter(({ row }) => !done?.has(row) && !writing.has(row));
  if (!links.length) return;
  const rows = links.map(({ row }) => row);
  for (const row of rows) writing.add(row);
  return put(officeId, links).then(() => {
    for (const row of rows) moved.set(officeId, (moved.get(officeId) ?? new WeakSet()).add(row));
    return true;
  }, (error) => {
    console.warn("古いやり取りを移せませんでした", error instanceof Error ? error.name : "storage");
    return false;
  }).then((ok) => {
    for (const row of rows) writing.delete(row);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OLDER_MOVED, { detail: { officeId, ok } }));
  });
}

/** prev＝会話の中で1つ前の行の鍵。巻き戻して別の話に進んでも、それぞれの先頭から自分の続きだけをたどれる。 */
interface Stored { office: string; id: string; at: number; prev?: string; row: BossMessage }
interface Link { row: BossMessage; prev?: string }
const STORE = "rows", ORDER = "order";
const all = (office: string) => IDBKeyRange.bound([office], [office, []]);
let opened: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  return opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("unicrew-older-rows", 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: ["office", "id"] })
      .createIndex(ORDER, ["office", "at"]);
    req.onsuccess = () => {
      const db = req.result;
      const close = () => { opened = undefined; };
      db.onclose = close;
      db.onversionchange = () => { close(); db.close(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? Error("older-open"));
    req.onblocked = () => reject(Error("older-blocked"));
  }).catch((error) => { opened = undefined; throw error; });
}

/** 1回の読み書き。書き込みは、ディスクへ渡し終えてから（oncomplete）終わったことにする。 */
async function run<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore, give: (value: T) => void) => void, empty: T): Promise<T> {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode, { durability: mode === "readwrite" ? "strict" : "default" });
    let value = empty;
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error ?? Error("older-abort"));
    work(tx.objectStore(STORE), (next) => { value = next; });
  });
}

const put = (office: string, links: Link[]) => run<void>("readwrite", (table) => {
  const save = (row: BossMessage, prev?: string) => { table.put({ office, id: rowKey(row), at: row.at, prev, row } satisfies Stored); };
  // 1つ前が分からないのは、会話の最初の行か、前の版に戻してつながりが切れた行（あっても先頭の1つ）。残っている行へつないでから書く。
  // 続きの行を先に書くと、時計が戻った会話で自分の続きへつながって輪になる。
  const cut = links.find(({ prev }) => !prev);
  const rest = () => { for (const link of links) if (link !== cut) save(link.row, link.prev); };
  if (!cut) return rest();
  linkOf(table, office, cut.row, (prev) => { save(cut.row, prev); rest(); });
}, undefined);

/** つながり（after）の無い行は、この時刻より前の行につなぐ。やり直した印は、後から付いた時刻ではなく、戻った先の時刻で見る。 */
const place = (row: BossMessage) => row.since ?? row.at;

/** つながり（after）の無い行の、1つ前の行の鍵。自分が置き場にあればその続き、無ければそれより前の時刻の行。 */
function linkOf(table: IDBObjectStore, office: string, row: BossMessage, give: (key?: string) => void) {
  const own = table.get([office, rowKey(row)]);
  own.onsuccess = () => {
    const at = own.result as Stored | undefined;
    if (at) return give(at.prev);
    const near = table.index(ORDER).openCursor(IDBKeyRange.bound([office, -Infinity], [office, place(row)], false, true), "prev");
    near.onsuccess = () => give(near.result ? (near.result.value as Stored).id : undefined);
  };
}

/** 会話の最初からの行を、古い順に渡す。 */
export const putOlder = (officeId: string, rows: BossMessage[]) =>
  put(officeId, rows.map((row, i) => ({ row, prev: i ? rowKey(rows[i - 1]) : undefined })));

export interface OlderPage { rows: BossMessage[]; /** これより前がまだあるか */ more: boolean }

/**
 * 古い行を読む入口。first＝いま手元にあるいちばん古い行（本体の log[0]、続けて読むときは返ってきた先頭の行）。
 * そのすぐ前の行を、古い順に count 行まで返す。count を 0 にすると「まだ前があるか」だけを確かめる。
 * 読めないときは投げる（無いことと、読めないことを混ぜない）。
 */
export function olderRows(officeId: string, first: BossMessage | undefined, count: number): Promise<OlderPage> {
  if (!first || (typeof indexedDB === "undefined" && !first.after)) return Promise.resolve({ rows: [], more: false });
  let lost = false;
  return run<OlderPage>("readonly", (table, give) => {
    const rows: BossMessage[] = [];
    const done = (more: boolean) => give({ rows: rows.reverse(), more });
    const from = (key: string | undefined) => {
      if (!key) return done(false);
      if (rows.length >= count) return done(true);
      const found = table.get([officeId, key]);
      found.onsuccess = () => {
        const at = found.result as Stored | undefined;
        if (!at) { lost = true; return; }
        rows.push(at.row);
        from(at.prev);
      };
    };
    if (first.after) from(first.after); else linkOf(table, officeId, first, from);
  }, { rows: [], more: false }).then((page) => { if (lost) throw Error("older-lost"); return page; });
}

/** これより前を全部。会話の中の検索・書き出し・複製で使う。1行ずつたどると長い会話で遅いので、まとめて読んでからつなぐ。 */
export async function allOlder(officeId: string, first: BossMessage | undefined): Promise<BossMessage[]> {
  if (!first || (typeof indexedDB === "undefined" && !first.after)) return [];
  const saved = new Map((await run<Stored[]>("readonly", (table, give) => {
    const found = table.getAll(all(officeId));
    found.onsuccess = () => give(found.result as Stored[]);
  }, [])).map((item) => [item.id, item]));
  let key = first.after;
  if (!key) {
    const own = saved.get(rowKey(first));
    key = own ? own.prev : [...saved.values()].filter((item) => item.at < place(first)).sort((a, b) => b.at - a.at)[0]?.id;
  }
  const rows: BossMessage[] = [];
  while (key) {
    const item = saved.get(key);
    if (!item) throw Error("older-lost");
    saved.delete(key);
    rows.push(item.row);
    key = item.prev;
  }
  return rows.reverse();
}

/** 古い行を持つ会話の番号。 */
export function olderOffices(): Promise<string[]> {
  return run<string[]>("readonly", (table, give) => {
    const ids: string[] = [];
    const cursor = table.openKeyCursor();
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return give(ids);
      const office = (at.key as [string, string])[0];
      ids.push(office);
      at.continue([office, []]);
    };
  }, []);
}

/** 会話を消したときに、移した行も消す。 */
export function removeOlder(officeId: string): Promise<void> {
  moved.delete(officeId);
  if (typeof indexedDB === "undefined") return Promise.resolve();
  return run<void>("readwrite", (table) => { table.delete(all(officeId)); }, undefined);
}

/**
 * 消した会話の行が残っていたら消す（消す途中で閉じた・前の版で消した分）。known は、まだどこかにある会話か。
 * 別の窓で複製している途中の会話は、行が先にでき、一覧には後から載る。間を置いて、もう一度確かめてから消す。
 */
export async function pruneOlder(known: (officeId: string) => boolean, pause = () => new Promise<void>((done) => { setTimeout(done, 60_000); })): Promise<void> {
  const gone = (await olderOffices()).filter((id) => !known(id));
  if (!gone.length) return;
  await pause();
  for (const id of gone) if (!known(id)) await removeOlder(id);
}

/** 担当の個別の指示を変える前に、移した行の中の引用にも、共有しない印を付ける（shareable.ts の markPrivateQuotes と同じ）。 */
export function markOlderPrivate(before: Office): Promise<void> {
  if (!before.staff.some((s) => s.manual?.trim())) return Promise.resolve();
  return run<void>("readwrite", (table) => {
    const cursor = table.openCursor(all(before.id));
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return;
      const item = at.value as Stored;
      if (!item.row.privateQuote && containsManual(before, item.row.text)) at.update({ ...item, row: { ...item.row, privateQuote: true } });
      at.continue();
    };
  }, undefined);
}
