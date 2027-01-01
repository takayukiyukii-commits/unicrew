// @vitest-environment jsdom
// 長い会話でも、最初の依頼までさかのぼって読める。古い行は、別の保存へ書けたと確かめてから本体を離れる。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMemoryIdb } from "./memory-idb";

let idb = installMemoryIdb();
let engine: typeof import("@/lib/office/engine");
let store: typeof import("@/lib/office/store");
let older: typeof import("@/lib/office/older-rows");
let templates: typeof import("@/lib/office/templates");
type Office = import("@/lib/office/types").Office;
type OfficeRun = import("@/lib/office/types").OfficeRun;

/** 開き直し（または新しい版での起動）。部品の中の控えを全部捨てて、保存だけから始める。 */
async function restart() {
  vi.resetModules();
  [engine, store, older, templates] = await Promise.all([import("@/lib/office/engine"), import("@/lib/office/store"),
    import("@/lib/office/older-rows"), import("@/lib/office/templates")]);
}
const settle = () => new Promise((done) => setTimeout(done, 0));
/** 片付けの前の間を、待たずに進める */
const now = async () => undefined;
const FIRST = "最初の大事な依頼";

async function talk(office: Office, turns: number, prior?: OfficeRun) {
  const lead = office.staff.find((s) => s.lead)!;
  let run = prior ?? store.loadRun(office), at = run.log.at(-1)?.at ?? 1000;
  const act = (input: unknown) => { run = engine.step(run, office, input as never, "ja").run; };
  for (let n = 1; n <= turns; n++) {
    act({ t: "boss", text: prior || n > 1 ? "依頼" + at : FIRST, at: ++at });
    if (n === 1) act({ t: "started", staffId: lead.id });
    act({ t: "agent", staffId: lead.id, at: ++at, ev: { kind: "assistant_text", text: "返事" + at } });
    act({ t: "agent", staffId: lead.id, at: ++at, ev: { kind: "result", subtype: "success" } });
    store.saveRun(run);
    await settle();
  }
  return run;
}
const everything = async (office: Office, run: OfficeRun) => [...await older.allOlder(office.id, run.log[0]), ...run.log];
const saved = (office: Office) => JSON.parse(localStorage.getItem(store.PROJECT_RUN + office.id)!) as OfficeRun;
let office: Office;

beforeEach(async () => {
  localStorage.clear();
  idb = installMemoryIdb();
  await restart();
  office = templates.buildOffice({ template: templates.OFFICE_TEMPLATES[0], name: "長い会話", workspace: "D:/test", now: 1 });
  store.saveOffices([office]);
});
afterEach(() => { vi.restoreAllMocks(); delete (navigator as unknown as { locks?: unknown }).locks; });

describe("長い会話", () => {
  it("300往復の後も、最初の依頼から順に全部読める", async () => {
    const run = await talk(office, 300);
    const rows = await everything(office, run);
    expect(rows[0].text).toBe(FIRST);
    expect(rows.filter((m) => m.kind === "boss")).toHaveLength(300);
    expect(new Set(rows.map((m) => m.id)).size).toBe(rows.length);
    expect(rows.map((m) => m.at)).toEqual(rows.map((m) => m.at).sort((a, b) => a - b));
    // 本体は新しい行だけ。会話が長くなっても、開く速さと保存の大きさは変わらない。
    expect(saved(office).log.length).toBeLessThanOrEqual(older.MAX_LOG + 3);
  });

  it("少しずつさかのぼると、まだ前があるかが分かり、行の重なりも抜けも無い", async () => {
    const run = await talk(office, 300);
    const read: string[] = [];
    let first = run.log[0], more = true;
    while (more) {
      const page = await older.olderRows(office.id, first, 50);
      read.unshift(...page.rows.map((m) => m.id));
      first = page.rows[0];
      more = page.more;
    }
    expect(read).toEqual((await older.allOlder(office.id, run.log[0])).map((m) => m.id));
    expect(await older.olderRows(office.id, run.log[0], 0)).toEqual({ rows: [], more: true });
    expect(await older.olderRows(office.id, first, 0)).toEqual({ rows: [], more: false });
  });

  it("閉じて開き直しても残る", async () => {
    await talk(office, 150);
    await restart();
    const run = await talk(office, 20, store.loadRun(office));
    const rows = await everything(office, run);
    expect(rows[0].text).toBe(FIRST);
    expect(rows.filter((m) => m.kind === "boss")).toHaveLength(170);
    expect(new Set(rows.map((m) => m.id)).size).toBe(rows.length);
  });

  it("0.14.0 までの保存（200行）を開いて続けても、そこにあった行は消えない", async () => {
    const base = engine.emptyRun(office);
    const log = Array.from({ length: 200 }, (_, i) => ({ id: "old-" + i, kind: "boss" as const, staffId: null, text: i ? "前の行" + i : FIRST, at: i + 1 }));
    localStorage.setItem(store.PROJECT_RUN + office.id, JSON.stringify({ ...base, log }));
    const run = await talk(office, 30, store.loadRun(office));
    expect((await everything(office, run)).slice(0, 200).map((m) => m.id)).toEqual(log.map((m) => m.id));
  });

  it("別の保存へ書けないときは、本体から1行も外さず、移せなかったと知らせる", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const told = vi.fn();
    window.addEventListener(older.OLDER_MOVED, (e) => told((e as CustomEvent).detail.ok));
    idb.fail = true;
    let run = await talk(office, 130);
    expect(run.log[0].text).toBe(FIRST);
    expect(saved(office).log[0].text).toBe(FIRST);
    expect(told).toHaveBeenCalledWith(false);
    // 書けるようになったら、たまっていた分も移る。
    idb.fail = false;
    run = await talk(office, 3, run);
    expect(run.log.length).toBeLessThanOrEqual(older.MAX_LOG + 3);
    expect((await everything(office, run))[0].text).toBe(FIRST);
    expect(told).toHaveBeenLastCalledWith(true);
  });

  it("移した後・外す前に閉じても、同じ行が2回出ない", async () => {
    const run = await talk(office, 101);
    expect(run.log.length).toBeGreaterThan(older.MAX_LOG);
    await restart();
    const rows = await everything(office, store.loadRun(office));
    expect(new Set(rows.map((m) => m.id)).size).toBe(rows.length);
    expect(rows[0].text).toBe(FIRST);
  });

  it("移した後に中身が変わった行は、書き直すまで外さない", async () => {
    const run = await talk(office, 101);
    const changed = { ...run, log: run.log.map((m, i) => i ? m : { ...m, text: FIRST + "（直した）" }) };
    const next = engine.step(changed, office, { t: "boss", text: "次", at: 9_999_999 } as never, "ja").run;
    expect(next.log[0].text).toContain("直した");
    store.saveRun(next);
    await settle();
    const last = await talk(office, 2, next);
    expect((await everything(office, last))[0].text).toBe(FIRST + "（直した）");
  });

  it("会話を消すと、移した行も消える。ほかの会話の行は残る", async () => {
    const other = templates.buildOffice({ template: templates.OFFICE_TEMPLATES[0], name: "別", workspace: "D:/other", now: 2 });
    store.saveOffices([office, other]);
    await talk(office, 120);
    await talk(other, 120);
    expect(new Set(await older.olderOffices())).toEqual(new Set([office.id, other.id]));
    store.deleteRun(office.id);
    await settle();
    expect(await older.olderOffices()).toEqual([other.id]);
  });

  it("前の版で消した会話の行は、次に開いたときに片付ける。一覧を読めないときは消さない", async () => {
    await talk(office, 120);
    localStorage.removeItem(store.PROJECT_RUN + office.id);
    await store.tidyOlder(now);
    expect(await older.olderOffices()).toEqual([office.id]);
    const other = templates.buildOffice({ template: templates.OFFICE_TEMPLATES[0], name: "別", workspace: "D:/other", now: 2 });
    const list = localStorage.getItem(store.PROJECTS_KEY)!;
    localStorage.setItem(store.PROJECTS_KEY, "{壊れた");
    await store.tidyOlder(now).catch(() => undefined);
    expect(await older.olderOffices()).toEqual([office.id]);
    localStorage.setItem(store.PROJECTS_KEY, list);
    store.saveOffices([other]);
    await store.tidyOlder(now);
    expect(await older.olderOffices()).toEqual([]);
  });

  it("古い行も、会話の中身の検索で見つかる", async () => {
    const { searchBodies } = await import("@/lib/office/conversation-search");
    const { nameSearchKey } = await import("@/lib/display-names/store");
    await talk(office, 150);
    const found = await searchBodies({ targets: [{ office, stamp: "1" }], needle: nameSearchKey(FIRST), cache: new Map(), signal: new AbortController().signal });
    expect(found?.hits.get(office.id)?.hit).toBe(FIRST);
  });

  it("巻き戻しを取り消した後も、移した行と本体の行が重ならず、順番どおりに読める", async () => {
    const { rewindRun } = await import("@/lib/office/rewind");
    let run = await talk(office, 150);
    const whole = (await everything(office, run)).map((m) => m.id);
    const target = run.log.filter((m) => m.kind === "boss").at(-30)!;
    run = { ...run, log: run.log.map((m) => ({ ...m, ...(m.kind === "boss" ? { instruction: true } : {}) })), busy: false };
    const back = rewindRun(office, run, target.id, 5_000_000, "ja");
    store.saveRun(back);
    await settle();
    const past = (await everything(office, back)).map((m) => m.id);
    expect(past.slice(0, -1)).toEqual(whole.slice(0, whole.indexOf(target.id)));
    const again = rewindRun(office, back, null, 5_000_001, "ja");
    expect((await everything(office, again)).map((m) => m.id)).toEqual(whole);
  });

  it("巻き戻して長く続けた後に取り消しても、別の話が混ざらない。もう一度取り消すと、そちらも全部読める", async () => {
    const { rewindRun } = await import("@/lib/office/rewind");
    const free = (run: OfficeRun): OfficeRun => ({ ...run, log: run.log.map((m) => m.kind === "boss" ? { ...m, instruction: true } : m), busy: false });
    for (const pick of [-30, 0]) {
      localStorage.clear(); store.saveOffices([office]);
      const before = free(await talk(office, 125));
      const whole = (await everything(office, before)).map((m) => m.text);
      // 本体のいちばん古い依頼まで戻すときも、もっと前の行は残る。
      const target = before.log.filter((m) => m.kind === "boss").at(pick)!;
      const back = rewindRun(office, before, target.id, 5_000_000, "ja");
      store.saveRun(back);
      const other = free(await talk(office, 105, back));
      const branch = (await everything(office, other)).map((m) => m.text);
      expect(branch.slice(0, whole.indexOf(target.text))).toEqual(whole.slice(0, whole.indexOf(target.text)));
      expect(branch).not.toContain(target.text);
      const again = rewindRun(office, other, null, 9_000_000, "ja");
      store.saveRun(again);
      expect((await everything(office, again)).map((m) => m.text)).toEqual(whole);
      const more = free(await talk(office, 45, again));
      const rows = await everything(office, more);
      expect(rows.slice(0, whole.length).map((m) => m.text)).toEqual(whole);
      expect(rows.map((m) => m.at)).toEqual(rows.map((m) => m.at).sort((a, b) => a - b));
      const redo = rewindRun(office, { ...more, rewind: again.rewind }, null, 9_500_000, "ja");
      expect((await everything(office, redo)).map((m) => m.text)).toEqual(branch);
    }
  });

  it("最初の依頼からやり直して長く続け、入れ替えてもう一度やり直しても、別の流れの行が混ざらない", async () => {
    const ids = async (run: OfficeRun) => (await everything(office, run)).map((m) => m.id);
    const free = (run: OfficeRun): OfficeRun => ({ ...run, log: run.log.map((m) => m.kind === "boss" ? { ...m, instruction: true } : m), busy: false });
    const start = (run: OfficeRun) => run.log.find((m) => m.kind === "boss")!.id;
    let { rewindRun } = await import("@/lib/office/rewind");
    const short = free(await talk(office, 1));
    const long = free(await talk(office, 105, rewindRun(office, short, start(short), 5_000_000, "ja")));
    expect((await ids(long))[0]).toBe("rewind.5000000");
    const back = rewindRun(office, long, null, 9_000_000, "ja");
    expect(await ids(back)).toEqual(short.log.map((m) => m.id));
    const again = rewindRun(office, free(back), start(back), 9_500_000, "ja");
    expect(await ids(again)).toEqual(["rewind.9500000"]);
    // 開き直しても、長く続けて先頭の行が置き場へ移っても、そこが会話の最初のまま。
    store.saveRun(again);
    await restart();
    ({ rewindRun } = await import("@/lib/office/rewind"));
    const opened = store.loadRun(office);
    expect(await ids(opened)).toEqual(["rewind.9500000"]);
    const later = free(await talk(office, 105, opened));
    expect((await ids(later))[0]).toBe("rewind.9500000");
    expect(await ids(rewindRun(office, later, null, 9_900_000, "ja"))).toEqual(short.log.map((m) => m.id));
  });

  it("移した直後に開き直し、最初の依頼からやり直すと、除いた行は出てこない", async () => {
    await talk(office, 101);
    await restart();
    const { rewindRun } = await import("@/lib/office/rewind");
    const run = store.loadRun(office);
    // 置き場へ書いた後、本体から外す前に閉じた形。最初の依頼がまだ本体にもある。
    expect(run.log[0].text).toBe(FIRST);
    const ready: OfficeRun = { ...run, log: run.log.map((m) => m.kind === "boss" ? { ...m, instruction: true } : m), busy: false };
    const back = rewindRun(office, ready, ready.log[0].id, 5_000_000, "ja");
    expect((await everything(office, back)).map((m) => m.id)).toEqual(["rewind.5000000"]);
  });

  it("前の版でつながりが切れた会話を、本体の最初の依頼からやり直しても、それより前は読める", async () => {
    const { rewindRun } = await import("@/lib/office/rewind");
    const run = await talk(office, 150);
    const log = run.log.map((m) => m.kind === "boss" ? { ...m, instruction: true } : m);
    const cut = { ...run, log: log.slice(log.findIndex((m, i) => i >= 20 && m.kind === "boss")), busy: false } as OfficeRun;
    const older = (await everything(office, cut)).slice(0, -cut.log.length).map((m) => m.id);
    expect(older.length).toBeGreaterThan(50);
    const back = rewindRun(office, cut, cut.log[0].id, 5_000_000, "ja");
    expect((await everything(office, back)).map((m) => m.id)).toEqual([...older, "rewind.5000000"]);
  });

  it("番号の無い行が先頭に残っていても、そこで止まらず、同じ行も2回出ない", async () => {
    const log = Array.from({ length: 200 }, (_, i) => ({ ...(i && { id: "old-" + i }), kind: "boss" as const, staffId: null, text: i ? "前の行" + i : FIRST, at: i + 1 }));
    localStorage.setItem(store.PROJECT_RUN + office.id, JSON.stringify({ ...engine.emptyRun(office), log }));
    const run = await talk(office, 60, store.loadRun(office));
    expect(run.log.length).toBeLessThanOrEqual(older.MAX_LOG + 3);
    const rows = await everything(office, run);
    expect(rows[0].text).toBe(FIRST);
    expect(new Set(rows.map((m) => m.text)).size).toBe(rows.length);
  });

  it("置き場を開けないときは、「前は無い」と言わず、読めないと伝える", async () => {
    const run = await talk(office, 105);
    await restart();
    const { searchBodies } = await import("@/lib/office/conversation-search");
    idb.closed = true;
    await expect(older.olderRows(office.id, run.log[0], 50)).rejects.toThrow();
    const found = await searchBodies({ targets: [{ office, stamp: "1" }], needle: "x", cache: new Map(), signal: new AbortController().signal });
    expect(found?.unreadable).toBe(1);
  });

  it("別の窓で複製している途中の会話は、片付けで消さない", async () => {
    await older.putOlder("copying", [{ id: "a", kind: "boss", staffId: null, text: FIRST, at: 1 }]);
    await store.tidyOlder(async () => { localStorage.setItem(store.PROJECT_RUN + "copying", "{}"); });
    expect(await older.olderOffices()).toEqual(["copying"]);
  });

  it("前の版に戻して使った後でも、残っている古い行をさかのぼって読める", async () => {
    const run = await talk(office, 150);
    // 前の版は、あふれた行を捨てる。先頭の行に付けたつながりも一緒に無くなる。
    const cut = { ...run, log: run.log.slice(20) };
    const rows = await everything(office, cut);
    expect(rows[0].text).toBe(FIRST);
    expect(new Set(rows.map((m) => m.id)).size).toBe(rows.length);
    // そのあと続けて、切れた先頭の行が置き場へ移っても、残っている行へ届く。
    const later = await everything(office, await talk(office, 80, cut));
    expect(later.slice(0, rows.length).map((m) => m.id)).toEqual(rows.map((m) => m.id));
    expect(new Set(later.map((m) => m.id)).size).toBe(later.length);
  });

  it("時計が戻った会話を複製しても、つながりが輪にならず、会話の順に全部読める", async () => {
    const rows = [200, 100, 300, 50].map((at, i) => ({ id: "r" + i, kind: "boss" as const, staffId: null, text: "行" + i, at }));
    await older.putOlder("copy", rows.slice(0, 3));
    const first = { ...rows[3], after: older.rowKey(rows[2]) };
    expect((await older.allOlder("copy", first)).map((m) => m.id)).toEqual(["r0", "r1", "r2"]);
    expect((await older.olderRows("copy", first, 10)).rows.map((m) => m.id)).toEqual(["r0", "r1", "r2"]);
  });

  it("読めなかったときは1回だけ知らせ、押すまで自分では読み直さない", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private seen: (rows: { isIntersecting: boolean }[]) => void) {}
      observe() { queueMicrotask(() => this.seen([{ isIntersecting: true }])); }
      disconnect() { this.seen = () => undefined; }
    });
    const run = await talk(office, 105);
    await restart();
    const [{ act, createElement, useRef }, { createRoot }, { useOlderRows, OlderRowsButton }] = await Promise.all([
      import("react"), import("react-dom/client"), import("@/components/office/useOlderRows")]);
    // 本物の置き場と同じく、開けない返事は画面を描き直した後に届く。待たない act で包むと、届く時機しだいで、その後の描き直しがたまったまま流れない（2027-01-01 に全体を流して1回落ちた）。
    let closed = true;
    const real = indexedDB.open.bind(indexedDB), open = vi.spyOn(indexedDB, "open").mockImplementation((...args) => {
      if (!closed) return real(...args);
      const req = {} as IDBOpenDBRequest;
      setTimeout(() => req.onerror?.(new Event("error")), 5);
      return req;
    });
    function View() {
      const view = useRef<HTMLDivElement>(null), rows = useOlderRows(office.id, run.log, view);
      return createElement("div", { ref: view }, createElement(OlderRowsButton, { older: rows, view }));
    }
    const box = document.body.appendChild(document.createElement("div")), root = createRoot(box);
    await act(async () => { root.render(createElement(View)); });
    await act(() => new Promise((done) => setTimeout(done, 150)));
    expect(open).toHaveBeenCalledTimes(1);
    // 読めるようになってから押すと、残りが読める。
    closed = false;
    await act(async () => { box.querySelector("button")!.click(); });
    // ほかの試験と同時に流れて遅いときも、読み終わるまで待つ。
    for (let i = 0; i < 500 && box.querySelector("button"); i++) await act(() => new Promise((done) => setTimeout(done, 5)));
    expect(box.querySelector("button")).toBeNull();
    await act(async () => { root.unmount(); });
    box.remove();
    vi.unstubAllGlobals();
  });

  it("古い返事から会話を分けると、そこまでの全部が写る", async () => {
    const { forkConversation } = await import("@/lib/office/conversation-fork");
    const { conversationMarkdown } = await import("@/lib/office/conversation-copy");
    const run = await talk(office, 250);
    const rows = await everything(office, run);
    const reply = rows.filter((m) => m.kind === "lead").at(200)!;
    const fork = forkConversation(office, { ...run, log: rows.map((m) => m.kind === "boss" ? { ...m, instruction: true } : m) }, reply.id, "fork", 1, "ja")!;
    expect(fork.state.log[0].text).toBe(FIRST);
    expect(fork.state.log.filter((m) => m.kind === "lead")).toHaveLength(201);
    const text = conversationMarkdown({ office, run: { ...run, log: rows }, direct: null },
      { you: "あなた", unknown: "AI", sending: "", uncertain: "", stopped: "" });
    expect(text).toContain(FIRST);
    expect(text.match(/^## あなた/gm)).toHaveLength(250);
  });

  /** どの会話を開いているか（navigator.locks の代わり） */
  const openWindow = (id: string) => Object.defineProperty(navigator, "locks", { configurable: true, value: {
    query: async () => ({ held: [{ name: "unicrew.open-conversation." + id }] }),
    request: async (_: string, ...rest: unknown[]) => (rest.at(-1) as (lock: object) => unknown)({}),
  } });
  const ready = (run: OfficeRun): OfficeRun => ({ ...run, busy: false, log: run.log.map((m) => m.kind === "boss" ? { ...m, instruction: true } : m) });

  it("AI が提案した分岐でも、本体から離れた古い行まで写る", async () => {
    const { makeLaunchHost } = await import("@/lib/office/launch-host");
    const { loadSettings } = await import("@/lib/storage");
    openWindow(office.id);
    await talk(office, 150);
    const run = ready(store.loadRun(office));
    store.saveRun(run);
    const made: Office[] = [];
    const host = makeLaunchHost({ current: () => true, run: () => run, list: () => [office], settings: loadSettings, locale: () => "ja",
      canConfigure: () => true, publish: () => undefined, start: () => true, draft: (next: Office) => !!made.push(next), separate: vi.fn(), move: vi.fn() } as never);
    const reply = run.log.filter((m) => m.kind === "lead").at(-1)!;
    expect(await host.fork(office, reply.id, () => true)).toBe(true);
    const copy = store.loadRun(made[0]);
    expect(copy.log.length).toBeLessThanOrEqual(older.MAX_LOG);
    const rows = (await everything(made[0], copy)).filter((m) => m.kind !== "system");
    expect(rows.map((m) => m.text)).toEqual((await everything(office, run)).filter((m) => m.kind !== "system").map((m) => m.text));
    expect(rows[0].text).toBe(FIRST);
  });

  it("古い行を読めないときは、途中からの会話を作らない", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await talk(office, 150);
    await restart();
    idb.closed = true;
    const { makeLaunchHost } = await import("@/lib/office/launch-host");
    const { loadSettings } = await import("@/lib/storage");
    openWindow(office.id);
    const run = ready(store.loadRun(office));
    store.saveRun(run);
    const draft = vi.fn(() => true);
    const host = makeLaunchHost({ current: () => true, run: () => run, list: () => [office], settings: loadSettings, locale: () => "ja",
      canConfigure: () => true, publish: () => undefined, start: () => true, draft, separate: vi.fn(), move: vi.fn() } as never);
    expect(await host.fork(office, run.log.filter((m) => m.kind === "lead").at(-1)!.id, () => true)).toBe(false);
    expect(draft).not.toHaveBeenCalled();
    expect(store.loadOffices().map((o) => o.id)).toEqual([office.id]);
  });

  it("元の会話へ戻した返事は、古い行へ移った後でも、もう一度は戻せない", async () => {
    const { forkConversation } = await import("@/lib/office/conversation-fork");
    const { prepareReturn } = await import("@/lib/office/thread-merge");
    const run = ready(await talk(office, 2));
    store.saveRun(run);
    const branch = forkConversation(office, run, run.log.filter((m) => m.kind === "lead").at(-1)!.id, "branch", 1, "ja", [office])!;
    expect(store.saveFork(office.id, store.loadOffices(), branch.office, branch.state)).toBe(true);
    const mine = ready(await talk(branch.office, 1, store.loadRun(branch.office)));
    store.saveRun(mine);
    openWindow(branch.office.id);
    const reply = mine.log.filter((m) => m.kind === "lead").at(-1)!;
    const give = async () => await prepareReturn(branch.office, mine, store.loadOffices().find((o) => o.id === office.id)!, reply, "ja")?.commit(() => true) ?? false;
    expect(await give()).toBe(true);
    expect(await give()).toBe(false);
    const long = ready(await talk(office, 105, store.loadRun(office)));
    store.saveRun(long);
    expect(long.log.some((m) => m.mergedReply)).toBe(false);
    expect((await everything(office, long)).filter((m) => m.mergedReply)).toHaveLength(1);
    expect(await give()).toBe(false);
  });

  it("担当の個別の指示を変えると、移した行の中の引用にも共有しない印が付く", async () => {
    const secret = { ...office, staff: office.staff.map((s) => s.lead ? { ...s, manual: FIRST } : s) };
    await talk(office, 120);
    await older.markOlderPrivate(secret);
    const rows = await older.allOlder(office.id, store.loadRun(office).log[0]);
    expect(rows[0].privateQuote).toBe(true);
    expect(rows[1].privateQuote).toBeUndefined();
  });
});
