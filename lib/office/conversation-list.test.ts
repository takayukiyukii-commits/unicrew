import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activity, arrangement, category, foldedTopicsKey, forgetReadings, joinTopic, jumpId, listChange, listKey, listShortcut, listTags, listTitle, matchesLabels,
  orderChats, positionFor, readFoldedTopics, revise, reviseAll, saveFoldedTopics, storedActivity, validTopic, visibleDetails, type Activity, type Arrangement, type ListSettings,
} from "./conversation-list";
import { emptyRun } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { isRunCurrent, loadRun } from "./store";
import { sectionFor } from "./organize";
import { applyResets, plannedResets } from "../settings-registry";
import { syncLiveSettings } from "../settings-store";
import { searchSettings } from "../settings-search";

const day = 86_400_000;
const now = new Date(2026, 11, 14, 18, 50).getTime();
const state: Activity = { latest: now - 7 * day, messageAt: now - 7 * day, attention: null };
const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "同じ題", workspace: "D:/one", now });
const office = (id: string, n: number, workspace = "D:/one") =>
  ({ ...base, id, workspace, name: "chat " + n, createdAt: now + n * 10, updatedAt: now - n });
beforeEach(() => { localStorage.clear(); forgetReadings([]); });
afterEach(() => { vi.restoreAllMocks(); });

describe("仕事の整理", () => {
  it("印を本文と別に保存し、他の窓の先の変更を保つ", () => {
    const older = arrangement(base);
    expect(revise(older, { unread: true })?.value).toEqual({ unread: true });
    expect(revise(older, { tags: ["note"] })).toBeNull();
    expect(arrangement(base).value).toEqual({ unread: true });
    expect(arrangement({ ...base, createdAt: now + 1 }).value).toEqual({});
    expect(localStorage.length).toBe(1);
    const broken = "{";
    localStorage.setItem(listKey(base), broken);
    expect(arrangement(base).failed).toBe(true);
    expect(revise(arrangement(base), {})).toBeNull();
    expect(localStorage.getItem(listKey(base))).toBe(broken);
  });

  it("保存できなければ見せかけの結果を返さない。再試行も以前の状態から", () => {
    const from = arrangement(base);
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("quota"); });
    expect(revise(from, { topic: "one" })).toBeNull();
    const next = revise(from, { topic: "two" })!;
    expect(next.value.topic).toBe("two");
    expect(revise(next, from.value)?.value).toEqual({});
    expect(revise(next, { unread: true })).toBeNull();
  });

  it("保管、あとで、対応済み、非表示のどれよりも確認や作業が優先", () => {
    const prefs = { chatHiddenTags: ["Ａ"] };
    for (const key of ["stored", "archived", "forever", "pinned", "normal"] as const) {
      const mark = { position: positionFor(key, now, {}), tags: ["a"] };
      for (const attention of ["working", "waiting"] as const)
        expect(category({ ...state, attention }, mark, prefs, now)).toBe(attention);
      expect(category({ ...state, unknown: true }, mark, prefs, now)).toBe("active");
    }
    for (const key of ["stored", "archived", "forever"] as const) {
      const mark = { position: positionFor(key, now, {}) };
      expect(category({ ...state, messageAt: now + 1 }, mark, {}, now + 1)).toBe("active");
    }
    expect(category(state, { tags: ["a"] }, prefs, now)).toBe("hidden");
    expect(category(state, { tags: ["a"], unread: true }, prefs, now)).toBe("active");
    expect(category(state, { tags: ["aa"] }, prefs, now)).toBe("archived");
    expect(category(state, {}, {}, now - 1)).toBe("active");
    expect(category(state, {}, { chatIdleDays: 0 }, now)).toBe("active");
    expect(category(state, {}, { chatIdleDays: 14 }, now)).toBe("active");
    expect(category({ ...state, messageAt: 0 }, {}, {}, now)).toBe("active");
    expect(category(state, { position: positionFor("normal", now, {}) }, {}, now)).toBe("active");
  });

  it("過ぎた時刻、次の月曜、当日、日をまたぐ期限。期限直後は主会話と直接依頼のどちらも出す", () => {
    const settings: ListSettings = { chatReminders: { evening: "19:15", tomorrow: "06:24", monday: "00:00" } };
    expect(positionFor("evening", now, settings).until).toBe(new Date(2026, 11, 14, 19, 15).getTime());
    expect(positionFor("tomorrow", now, settings).until).toBe(new Date(2026, 11, 15, 6, 24).getTime());
    expect(positionFor("monday", now, settings).until).toBe(new Date(2026, 11, 21).getTime());
    const before = { chatReminders: { evening: "24:00" } };
    const later = positionFor("evening", now, before);
    expect(later.until).toBe(new Date(2026, 11, 15, 18).getTime());
    expect(category(state, { position: later }, {}, later.until! - 1)).toBe("later");
    expect(category(state, { position: later }, {}, later.until!)).toBe("active");
    const run = emptyRun(base);
    const id = base.staff[1].id;
    run.staff[id].placement = { mode: "later", until: later.until };
    run.threads = { [id]: [{ role: "out", at: state.messageAt, text: "報告", id: "x" }] };
    expect(sectionFor(run, id, later.until!)).toBeNull();
    expect(sectionFor(run, id, later.until! + day)).toBe("archived");
    expect(sectionFor(run, id, later.until! + day, 0)).toBeNull();
  });

  it("タグは完全一致で隠し、検索は話題・タグの一部でも探せる", () => {
    expect(listTags(["旅", "Hotel", "ホテル", "ＨＯＴＥＬ"], 8)).toEqual(["旅", "Hotel", "ホテル"]);
    expect(listTags(["許可\u202e"], 8)).toBeUndefined();
    expect(listTags(new Array(9).fill("A"), 8)).toBeUndefined();
    expect(validTopic("x".repeat(33))).toBe(false);
    expect(matchesLabels({ topic: "ゆき", tags: ["Hotel"] }, "hot")).toBe(true);
    expect(matchesLabels({ topic: "ユキ" }, "ゆき")).toBe(true);
    expect(visibleDetails([])).toEqual([]);
    expect(visibleDetails(["tags", "date", "tags"])).toEqual(["date", "tags"]);
  });

  it("プロジェクトと話題の並び、並べ替え、読んでいる会話を変えない読み出し", () => {
    const offices = [office("c", 3), office("b", 2, "D:/two"), office("a", 1), office("d", 4, "D:/three")];
    const info = (o: typeof base) => {
      const value: Arrangement = ["d", "a"].includes(o.id) ? { topic: "共通" } : {};
      return { activity: activity(o, null), revision: { ...arrangement(o), value } };
    };
    const ordered = (settings: ListSettings) => orderChats(offices, info, settings, now, "ja").map((x) => x.office.id);
    expect(ordered({})).toEqual(["a", "d", "b", "c"]);
    expect(ordered({ chatGrouping: "topic" })).toEqual(["a", "d", "b", "c"]);
    expect(ordered({ chatGrouping: "flat" })).toEqual(["a", "b", "c", "d"]);
    expect(ordered({ chatGrouping: "flat", chatSort: "created" })).toEqual(["d", "c", "b", "a"]);
    expect(ordered({ chatGrouping: "flat", chatSort: "title" })).toEqual(["a", "b", "c", "d"]);
    loadRun(base);
    const run = emptyRun(offices[0]);
    run.threads = { [base.staff[1].id]: [{ role: "out", id: "m", text: "not copied", at: now + 2 }] };
    run.permissions.push({ staffId: base.staff[0].id, requestId: "q", id: "a", at: now, text: "check", toolName: "confirm" });
    const key = "unicrew.projects.run.v1.c";
    localStorage.setItem(key, JSON.stringify(run));
    expect(storedActivity(offices[0])).toEqual({ latest: now + 2, messageAt: now + 2, attention: "waiting" });
    localStorage.setItem(key, "{");
    expect(storedActivity(offices[0]).unknown).toBe(true);
    expect(isRunCurrent(base.id)).toBe(true);
  });

  it("話題は表記の違いをまとめ、確認待ち・作業中・ピン留めの会話は元の欄に残す", () => {
    const offices = [office("plain", 0), office("a", 1), office("other", 2), office("b", 3, "D:/two"), office("wait", 4), office("work", 5), office("pin", 6)];
    const topics: Record<string, string> = { a: "Trip", other: "家計", b: "ＴＲＩＰ", wait: "Trip", work: "Trip", pin: "Trip" };
    const info = (o: typeof base) => ({
      activity: { ...activity(o, null), attention: o.id === "wait" ? "waiting" as const : o.id === "work" ? "working" as const : null },
      revision: { ...arrangement(o), value: { topic: topics[o.id], ...(o.id === "pin" ? { position: positionFor("pinned", now, {}) } : {}) } },
    });
    const rows = orderChats(offices, info, {}, now, "ja");
    expect(rows.map((x) => [x.office.id, x.section])).toEqual([
      ["wait", "waiting"], ["work", "working"], ["pin", "pinned"], ["a", "active"], ["b", "active"], ["other", "active"], ["plain", "active"]]);
  });

  it("まとめて直すときは話題だけを変え、途中で書けなければ全部を元の文字列に戻す", () => {
    const offices = [office("a", 1), office("b", 2), office("c", 3)];
    const marks: Arrangement[] = [
      { tags: ["旅"], unread: true, position: positionFor("pinned", now, {}), topic: "前" }, { unread: true }, {}];
    offices.slice(0, 2).forEach((o, i) => revise(arrangement(o), marks[i]));
    const raws = () => offices.map((o) => localStorage.getItem(listKey(o)));
    const original = raws();
    const opened = offices.map(arrangement);
    const changes = opened.map((before) => ({ before, value: { ...before.value, topic: "後" } }));
    const done = reviseAll(changes)!;
    expect(offices.map((o) => arrangement(o).value)).toEqual(marks.map((v) => ({ ...v, topic: "後" })));
    // 元に戻すときも、1件でも変わっていれば何も書かない。
    const back = done.map((r) => ({ before: r.after, value: r.before.value }));
    const third = arrangement(offices[2]);
    const touched = revise(third, { ...third.value, unread: true })!;
    const mixed = raws();
    const events = vi.fn();
    window.addEventListener(listChange, events);
    expect(reviseAll(back)).toBeNull();
    expect(raws()).toEqual(mixed);
    expect(events).not.toHaveBeenCalled();
    window.removeEventListener(listChange, events);
    revise(touched, third.value);
    expect(reviseAll(back)).toHaveLength(3);
    expect(offices.map((o) => arrangement(o).value)).toEqual(marks);

    localStorage.clear();
    offices.slice(0, 2).forEach((o, i) => localStorage.setItem(listKey(o), original[i]!));
    const save = Storage.prototype.setItem;
    let writes = 0;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (++writes === 3) throw new Error("quota");
      save.call(this, key, value);
    });
    window.addEventListener(listChange, events);
    expect(reviseAll(changes)).toBeNull();
    window.removeEventListener(listChange, events);
    expect(raws()).toEqual(original);
    // 戻したことも画面に伝える（書いた2回＋戻した1回）。
    expect(events).toHaveBeenCalledTimes(3);
    expect(reviseAll([{ before: { ...opened[0], failed: true }, value: {} }])).toBeNull();
  });

  it("新しい会話を話題に入れる。話題が無ければ何も書かない", () => {
    expect(joinTopic(base, undefined)).toBe(true);
    expect(localStorage.length).toBe(0);
    expect(joinTopic(base, "旅")).toBe(true);
    expect(arrangement(base).value).toEqual({ topic: "旅" });
    localStorage.setItem(listKey(base), "{");
    expect(joinTopic(base, "旅")).toBe(false);
  });

  it("畳んだ話題の記録が壊れていても全部開く。新しい200件まで残す", () => {
    for (const raw of ["{", "{}", "null", "3"]) {
      localStorage.setItem(foldedTopicsKey, raw);
      expect(readFoldedTopics()).toEqual([]);
    }
    localStorage.setItem(foldedTopicsKey, JSON.stringify(["a", 3, null]));
    expect(readFoldedTopics()).toEqual(["a"]);
    saveFoldedTopics(Array.from({ length: 201 }, (_, i) => String(i)));
    expect(readFoldedTopics()).toHaveLength(200);
    expect(readFoldedTopics().at(-1)).toBe("200");
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("quota"); });
    expect(() => saveFoldedTopics(["x"])).not.toThrow();
  });

  it("画面の並びから移動する。作文・選択・変換・ターミナルからは受け取らない", () => {
    const ids = ["a", "b", "c"];
    expect(jumpId(ids, "a", 2)).toBe("b");
    expect(jumpId(ids, "a", 4)).toBeNull();
    expect(jumpId(ids, "a", "previous")).toBeNull();
    expect(jumpId(ids, "c", "next")).toBeNull();
    expect(jumpId(ids, "b", "next")).toBe("c");
    expect(jumpId(ids, "x", "next")).toBeNull();
    const key = (k: string, extras: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key: k, ctrlKey: true, ...extras });
    expect(listShortcut(key("1"))).toBe(1);
    expect(listShortcut(key("9", { isComposing: true }))).toBeNull();
    expect(listShortcut(key("z", { repeat: true }))).toBeNull();
    expect(listShortcut(key("Z"))).toBe("undo");
    expect(listShortcut(key("]", { shiftKey: true }))).toBe("next");
    for (const html of ["input", "select", "textarea", "div"]) {
      const el = document.createElement(html);
      if (html === "div") el.setAttribute("data-key-region", "terminal");
      const e = key("z");
      el.dispatchEvent(e);
      expect(listShortcut(e)).toBeNull();
    }
  });

  it("会話の本文の欄では番号と前後だけを通し、Ctrl+Z は文字の取り消しに残す", () => {
    const at = (html: string, k: string, extras: KeyboardEventInit = {}) => {
      const box = document.createElement("div");
      box.innerHTML = html;
      const event = new KeyboardEvent("keydown", { key: k, ctrlKey: true, ...extras });
      box.querySelector("input, textarea, [contenteditable]")!.dispatchEvent(event);
      return listShortcut(event);
    };
    const composer = "<div data-chat-composer><textarea></textarea></div>";
    expect(at(composer, "2")).toBe(2);
    expect(at(composer, "]", { shiftKey: true })).toBe("next");
    expect(at(composer, "[", { shiftKey: true })).toBe("previous");
    expect(at(composer, "z")).toBeNull();
    // 開いたときに入れただけのカーソルなら、一覧の整理を戻せる。
    expect(at(composer.replace("<textarea", "<textarea data-untouched"), "z")).toBe("undo");
    for (const extras of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { altKey: true }]) expect(at(composer, "2", extras)).toBeNull();
    for (const html of ["<input type=search>", "<textarea></textarea>", "<div data-chat-composer><input></div>", "<div class=xterm><textarea></textarea></div>",
      "<div data-chat-composer><dialog><textarea></textarea></dialog></div>", "<div contenteditable=true></div>"]) expect(at(html, "2")).toBeNull();
  });

  it("設定をまとめて戻しても印やタグ自体を失わない", () => {
    const defaults = { advancedMode: false, authMode: "subscription" as const, showActivity: true };
    const current = { ...defaults, chatHiddenTags: ["A"], chatGrouping: "topic" as const, chatIdleDays: 0, chatHideUsage: true, chatHideIssues: true, chatHidePulls: true };
    revise(arrangement(base), { tags: ["A"] });
    expect(syncLiveSettings(defaults, current)).toEqual(current);
    expect(applyResets(current, plannedResets(current, "organization"))).toEqual(defaults);
    expect(arrangement(base).value.tags).toEqual(["A"]);
    for (const [term, id] of [["タグ 非表示", "chatHiddenTags"], ["sort conversations", "chatSort"], ["あとで 時刻", "chatReminders"],
      ["左欄 PR", "chatHidePulls"], ["hide issues sidebar", "chatHideIssues"], ["左の一覧で使用量", "chatHideUsage"]])
      expect(searchSettings(term, () => []).map((h) => h.def.id)).toContain(id);
  });
});

describe("一覧の行の題と作業中の担当", () => {
  const titled = (title: string | undefined, extra: Partial<ReturnType<typeof emptyRun>["usage"]> = {}) => {
    const run = emptyRun(base);
    return { ...run, usage: { ...run.usage, ...(title !== undefined ? { title } : {}), ...extra } };
  };

  it("題は、本人が付けた題 > いまの仕事の題 > 前からの題の順。どれも無ければ呼ぶ側に任せる", () => {
    const job = activity(base, titled("見出しを3案作って\n詳しくは添付を見て")).job;
    expect(job).toBe("見出しを3案作って");
    expect(listTitle({ ...base, userTitle: "自分の題" }, { job })).toBe("自分の題");
    expect(listTitle(base, { job })).toBe("見出しを3案作って");
    expect(listTitle(base, {})).toBe("同じ題");
    expect(listTitle({ ...base, name: " ", userTitle: " " }, {})).toBeUndefined();
  });

  it("仕事の題は1行目だけを短くして作り、秘密を含むと判定した指示からは作らない", () => {
    expect(activity(base, titled("  \n  長い   空白の\t指示  \n2行目")).job).toBe("長い 空白の 指示");
    expect(Array.from(activity(base, titled("あ".repeat(200))).job!).length).toBe(60);
    expect(activity(base, titled("鍵は sk-xxxx", { titlePrivate: true })).job).toBeUndefined();
    // 0.10.2 までの保存は判定の結果を持たない。題そのものに秘密らしい文字があれば出さない
    expect(activity(base, titled("token: 架空の値 で記事を直して")).job).toBeUndefined();
    expect(activity(base, titled("token: 架空の値 で記事を直して", { titlePrivate: false })).job).toBeUndefined();
    expect(activity(base, titled("記事を直して", { titlePrivate: false })).job).toBe("記事を直して");
    expect(activity(base, titled(undefined)).job).toBeUndefined();
    expect(activity(base, null).job).toBeUndefined();
  });

  it("作業中の担当は取りまとめ役を先に並べ、取りまとめ役が付けた仕事名を添える", () => {
    const office = { ...base, staff: [...base.staff, { ...base.staff[0], id: "w1", lead: false }, { ...base.staff[0], id: "w2", lead: false }] };
    const lead = office.staff.find((s) => s.lead)!;
    const run = emptyRun(office);
    const working = { ...run, staff: { ...run.staff,
      w2: { ...run.staff[lead.id], status: "working" as const, job: "コピーライティング" },
      [lead.id]: { ...run.staff[lead.id], status: "working" as const },
      w1: { ...run.staff[lead.id], status: "idle" as const } } };
    expect(activity(office, working).crew).toEqual([{ id: lead.id }, { id: "w2", job: "コピーライティング" }]);
    expect(activity(office, run).crew).toBeUndefined();
  });
});

describe("ほかの会話の状態の読み直し", () => {
  const key = (o: typeof base) => "unicrew.projects.run.v1." + o.id;
  const record = (o: typeof base, change: object = {}) => {
    const raw = JSON.stringify({ ...emptyRun(o), log: [{ id: "m", at: now, kind: "lead", staffId: o.staff[0].id, text: "返事" }], ...change });
    localStorage.setItem(key(o), raw);
    return raw;
  };
  /** 会話の記録を JSON として読み直した回数（ほかの小さな読み込みは数えない） */
  const reads = (work: () => void) => {
    const parse = vi.spyOn(JSON, "parse");
    work();
    const count = parse.mock.calls.filter(([raw]) => typeof raw === "string" && raw.startsWith('{"officeId"')).length;
    parse.mockRestore();
    return count;
  };

  it("記録も会話も変わらなければ、2回目からは読み直さない。一覧を保存し直して別の物になっても同じ", () => {
    const list = [office("a", 1), office("b", 2)];
    list.forEach((o) => record(o));
    const first = list.map(storedActivity);
    expect(reads(() => expect(list.map(storedActivity)).toEqual(first))).toBe(0);
    const copies = structuredClone(list);
    expect(reads(() => expect(copies.map(storedActivity)).toEqual(first))).toBe(0);
  });

  it("1件の記録が1字でも変われば、その会話だけを読み直して新しい状態を返す", () => {
    const list = [office("a", 1), office("b", 2)];
    list.forEach((o) => record(o));
    list.map(storedActivity);
    const raw = localStorage.getItem(key(list[0]))!;
    // 長さが同じで1字だけ違う記録
    const next = raw.replace(String(now), String(now + 1));
    expect(next).toHaveLength(raw.length);
    localStorage.setItem(key(list[0]), next);
    expect(reads(() => expect(list.map((o) => storedActivity(o).messageAt)).toEqual([now + 1, now]))).toBe(1);
    record(list[0], { busy: true });
    expect(storedActivity(list[0]).attention).toBe("working");
    record(list[0], { permissions: [{ id: "p", staffId: base.staff[0].id, requestId: "q", at: now, text: "", toolName: "x" }] });
    expect(storedActivity(list[0]).attention).toBe("waiting");
    localStorage.setItem(key(list[0]), raw);
    expect(storedActivity(list[0])).toEqual({ latest: now, messageAt: now, attention: null });
  });

  it("記録が同じでも、名簿や更新時刻が変われば新しい結果になる", () => {
    const o = office("a", 1), [one, two] = o.staff;
    record(o, { log: [], staff: { [one.id]: { status: "working" }, [two.id]: { status: "working" } } });
    expect(storedActivity(o)).toMatchObject({ latest: o.updatedAt, crew: [{ id: one.id }, { id: two.id }] });
    expect(storedActivity({ ...o, updatedAt: now + 5 }).latest).toBe(now + 5);
    expect(storedActivity({ ...o, staff: [two] }).crew).toEqual([{ id: two.id }]);
    const threads = { [two.id]: [{ role: "out", id: "t", text: "報告", at: now + 9 }] };
    record(o, { log: [], threads });
    expect(storedActivity(o).messageAt).toBe(now + 9);
    expect(storedActivity({ ...o, staff: [one] }).messageAt).toBe(0);
    // 渡した会話そのものを書き換えた場合も、前の結果を返さない
    o.staff = [one];
    expect(storedActivity(o).messageAt).toBe(0);
  });

  it("壊れた記録・記録なし・読めない保存場所は、読めていた前の状態を使わない", () => {
    const o = office("a", 1);
    const raw = record(o);
    const fine = storedActivity(o);
    const none = { latest: o.updatedAt, messageAt: 0, attention: null };
    for (const bad of ["{", "null", "[]", raw.replace('"a"', '"other"'), ""]) {
      localStorage.setItem(key(o), bad);
      for (let i = 0; i < 2; i++) expect(storedActivity(o)).toEqual({ ...none, unknown: true });
      localStorage.setItem(key(o), raw);
      expect(storedActivity(o)).toEqual(fine);
    }
    localStorage.removeItem(key(o));
    expect(storedActivity(o)).toEqual(none);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    expect(storedActivity(o)).toEqual({ ...none, unknown: true });
    get.mockRestore();
    localStorage.setItem(key(o), raw);
    expect(storedActivity(o)).toEqual(fine);
  });

  it("前の版の保存から読む会話も、新しい保存ができたらそちらを読む", () => {
    const o = { ...office("a", 1), legacy: true };
    const raw = record(o);
    localStorage.removeItem(key(o));
    localStorage.setItem("unicrew.office.run.v1.a", raw);
    expect(storedActivity(o).messageAt).toBe(now);
    record(o, { busy: true });
    expect(storedActivity(o).attention).toBe("working");
    localStorage.removeItem(key(o));
    expect(storedActivity({ ...o, legacy: undefined }).messageAt).toBe(0);
  });

  it("一覧から消えた会話の分は忘れ、残りは覚えておく", () => {
    const list = [office("a", 1), office("b", 2)];
    list.forEach((o) => record(o));
    list.map(storedActivity);
    forgetReadings([list[1]]);
    expect(reads(() => storedActivity(list[1]))).toBe(0);
    expect(reads(() => storedActivity(list[0]))).toBe(1);
    // 記録が無くなった会話は、一覧に残っていても忘れる
    const raw = localStorage.getItem(key(list[1]))!;
    localStorage.removeItem(key(list[1]));
    storedActivity(list[1]);
    localStorage.setItem(key(list[1]), raw);
    expect(reads(() => storedActivity(list[1]))).toBe(1);
  });
});
