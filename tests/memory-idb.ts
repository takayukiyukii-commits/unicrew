// 試験用の小さな IndexedDB。lib/office/older-rows.ts が使う操作だけを、本物と同じ順序（1つの取引が終わってから次）で動かす。
type Key = number | string | Key[];
const kind = (k: Key) => Array.isArray(k) ? 2 : typeof k === "string" ? 1 : 0;
function compare(a: Key, b: Key): number {
  if (kind(a) !== kind(b)) return kind(a) - kind(b);
  if (!Array.isArray(a) || !Array.isArray(b)) return a < b ? -1 : a > b ? 1 : 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = compare(a[i], b[i]); if (c) return c; }
  return a.length - b.length;
}
interface Range { lower: Key; upper: Key; lowerOpen: boolean; upperOpen: boolean }
const inside = (k: Key, r?: Range) => !r || (compare(k, r.lower) > (r.lowerOpen ? 0 : -1) && compare(k, r.upper) < (r.upperOpen ? 0 : 1));
type Row = Record<string, Key>;
type Req = { result?: unknown; error?: unknown; onsuccess?: () => void };

/** fail を立てると次からの書き込みが、closed を立てると開くことが失敗する。 */
export function installMemoryIdb() {
  const stores = new Map<string, Row[]>();
  const control = { fail: false, closed: false, writes: 0, stores };
  let queue = Promise.resolve();
  const pick = (row: Row, path: string[]) => path.map((p) => row[p]);

  function transaction(name: string, mode: string) {
    const jobs: { req: Req; work: () => unknown }[] = [];
    const tx = { error: null as unknown, oncomplete: null as null | (() => void), onabort: null as null | (() => void), objectStore: () => table };
    const ask = (work: () => unknown) => { const req: Req = {}; jobs.push({ req, work }); return req; };
    // 行そのものは書き換えず、置き換える。途中で失敗したら、この写しごと捨てる。
    const draft = [...(stores.get(name) ?? [])];
    const source = (path: string[]) => {
      const sorted = () => draft.map((row) => ({ key: pick(row, path) as Key, row })).sort((a, b) => compare(a.key, b.key));
      return (range: Range | undefined, direction: string, values: boolean) => {
        const req: Req = {};
        const walk = (found: { key: Key; row: Row } | undefined) => found ? {
          key: found.key, ...(values ? { value: structuredClone(found.row) } : {}),
          update: (next: Row) => ask(() => { draft[draft.indexOf(found.row)] = structuredClone(next); }),
          continue: (to?: Key) => jobs.push({ req, work: () => {
            const rest = sorted().filter((x) => inside(x.key, range) && (direction === "prev" ? compare(x.key, found.key) < 0 : compare(x.key, found.key) > 0) &&
              (to === undefined || compare(x.key, to) >= 0));
            return walk(direction === "prev" ? rest.at(-1) : rest[0]);
          } }),
        } : null;
        jobs.push({ req, work: () => { const rows = sorted().filter((x) => inside(x.key, range)); return walk(direction === "prev" ? rows.at(-1) : rows[0]); } });
        return req;
      };
    };
    const main = source(["office", "id"]), order = source(["office", "at"]);
    const table = {
      get: (key: Key) => ask(() => structuredClone(draft.find((row) => !compare(pick(row, ["office", "id"]), key)))),
      getAll: (range: Range) => ask(() => structuredClone(draft.filter((row) => inside(pick(row, ["office", "id"]), range)))),
      put: (row: Row) => ask(() => {
        control.writes++;
        const at = draft.findIndex((r) => !compare(pick(r, ["office", "id"]), pick(row, ["office", "id"])));
        if (at < 0) draft.push(structuredClone(row)); else draft[at] = structuredClone(row);
      }),
      delete: (range: Range) => ask(() => { for (let i = draft.length - 1; i >= 0; i--) if (inside(pick(draft[i], ["office", "id"]), range)) draft.splice(i, 1); }),
      openKeyCursor: (range?: Range, direction = "next") => main(range, direction, false),
      openCursor: (range?: Range, direction = "next") => main(range, direction, true),
      index: () => ({ openCursor: (range?: Range, direction = "next") => order(range, direction, true) }),
    };
    queue = queue.then(async () => {
      await Promise.resolve();
      if (control.fail && mode === "readwrite") { tx.error = Object.assign(new Error("full"), { name: "QuotaExceededError" }); tx.onabort?.(); return; }
      for (let job = jobs.shift(); job; job = jobs.shift()) { job.req.result = job.work(); job.req.onsuccess?.(); }
      if (mode === "readwrite") stores.set(name, draft);
      tx.oncomplete?.();
    });
    return tx;
  }
  const db = { transaction, createObjectStore: () => ({ createIndex: () => undefined }), close: () => undefined };
  const open = () => {
    const req: Req & { onupgradeneeded?: () => void; onerror?: () => void } = { result: db };
    if (control.closed) { queueMicrotask(() => req.onerror?.()); return req; }
    queueMicrotask(() => { req.onupgradeneeded?.(); req.onsuccess?.(); });
    return req;
  };
  Object.assign(globalThis, {
    indexedDB: { open },
    IDBKeyRange: { bound: (lower: Key, upper: Key, lowerOpen = false, upperOpen = false): Range => ({ lower, upper, lowerOpen, upperOpen }) },
  });
  return control;
}
