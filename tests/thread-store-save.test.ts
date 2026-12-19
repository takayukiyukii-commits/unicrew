// 会話のファイル保存（lib/storage.ts・2026-10-13）の回帰テスト。
// 背景：localStorage の上限で保存できなくなり、知らせても「何が消えて何が残るか」が分からなかった。
// 監査（第9回）で出た「データを失う方向の経路」を1つずつ固定している。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetThreadStoreForTest,
  loadThreads,
  loadThreadsAsync,
  mergeLoadedThreads,
  saveThreads,
  setThreadsSaveErrorHandler,
  shortHash,
} from "@/lib/storage";
import type { Thread } from "@/lib/types";

const THREADS_KEY = "unicrew.threads.v2";

function thread(id: string, updatedAt = 1, title = id, extra: Record<string, unknown> = {}): Thread {
  return {
    id,
    title,
    characterId: "c",
    model: "sonnet",
    workspace: null,
    messages: [],
    createdAt: 1,
    updatedAt,
    ...extra,
  } as unknown as Thread;
}

/**
 * Rust 側（thread_store.rs）の代わり。thread_write / thread_delete は順番待ちに積んですぐ戻り、
 * 失敗は unicrew://thread-save-error イベントで届く（本物と同じ）。thread_write_now は書き終わってから戻る。
 */
function fakeTauri(
  opts: {
    failWrite?: (id: string) => boolean;
    failDelete?: (id: string) => boolean;
    failBackup?: boolean;
    onBackup?: () => void;
  } = {},
) {
  const files = new Map<string, string>();
  const backups: string[] = [];
  const calls: string[] = [];
  const exitErrors: Array<{ id: string; message: string }> = [];
  let errorCb: ((e: { payload: unknown }) => void) | null = null;
  const invoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push(`${cmd}:${(args?.id as string) ?? ""}`);
    const id = args?.id as string;
    if (cmd === "threads_load_all") {
      const out = { threads: [...files.values()], broken: [], exit_errors: [...exitErrors] };
      exitErrors.length = 0;
      return out as T;
    }
    if (cmd === "thread_write") {
      setTimeout(() => {
        if (opts.failWrite?.(id)) errorCb?.({ payload: { id, op: "write", message: "disk full" } });
        else files.set(id, args!.json as string);
      }, 0);
      return undefined as T;
    }
    if (cmd === "thread_write_now") {
      if (opts.failWrite?.(id)) throw new Error("disk full");
      files.set(id, args!.json as string);
      return undefined as T;
    }
    if (cmd === "threads_backup_legacy") {
      opts.onBackup?.();
      if (opts.failBackup) throw new Error("backup failed");
      backups.push(args!.json as string);
      return "backup.json" as T;
    }
    if (cmd === "thread_delete") {
      setTimeout(() => {
        if (opts.failDelete?.(id)) errorCb?.({ payload: { id, op: "delete", message: "locked" } });
        else files.delete(id);
      }, 0);
      return undefined as T;
    }
    throw new Error(`unknown ${cmd}`);
  };
  const listen = async (_event: string, cb: (e: { payload: unknown }) => void) => {
    errorCb = cb;
    return () => {};
  };
  return { files, backups, calls, exitErrors, invoke, listen };
}

const flush = () => new Promise((r) => setTimeout(r, 5));

function use(fake: ReturnType<typeof fakeTauri>) {
  __resetThreadStoreForTest(fake.invoke, fake.listen);
}

beforeEach(() => {
  localStorage.clear();
  __resetThreadStoreForTest(null, null);
});
afterEach(() => {
  __resetThreadStoreForTest(null, null);
  setThreadsSaveErrorHandler(null);
  localStorage.clear();
});

describe("loadThreadsAsync（読み込みと移行）", () => {
  it("ブラウザ（Tauri 外）では従来どおり localStorage から読む", async () => {
    localStorage.setItem(THREADS_KEY, JSON.stringify([thread("a")]));
    const r = await loadThreadsAsync(false);
    expect(r.threads.map((t) => t.id)).toEqual(["a"]);
    expect(localStorage.getItem(THREADS_KEY)).not.toBeNull();
  });

  it("何度呼んでも読み込みは1回（開発時の二重実行で片方が失敗しても、もう片方を壊さない）", async () => {
    const fake = fakeTauri();
    use(fake);
    const [r1, r2] = await Promise.all([loadThreadsAsync(true), loadThreadsAsync(true)]);
    expect(r1).toBe(r2);
    expect(fake.calls.filter((c) => c.startsWith("threads_load_all"))).toHaveLength(1);
  });

  it("古い保存をファイルへ移し、控えを書いてから localStorage を消す", async () => {
    const fake = fakeTauri();
    use(fake);
    localStorage.setItem(THREADS_KEY, JSON.stringify([thread("a", 2), thread("b", 1)]));
    const r = await loadThreadsAsync(true);
    expect(r.migrated).toBe(2);
    expect([...fake.files.keys()].sort()).toEqual(["a", "b"]);
    expect(fake.backups).toHaveLength(1);
    expect(localStorage.getItem(THREADS_KEY)).toBeNull();
    expect(r.threads.map((t) => t.id)).toEqual(["a", "b"]); // 新しい順
  });

  it("控えを書き出せなければ localStorage を消さない", async () => {
    const fake = fakeTauri({ failBackup: true });
    use(fake);
    localStorage.setItem(THREADS_KEY, JSON.stringify([thread("a")]));
    await loadThreadsAsync(true);
    expect(localStorage.getItem(THREADS_KEY)).not.toBeNull();
  });

  it("控えを取っている間に localStorage が変わったら消さない（未移行の会話を消さない）", async () => {
    const fake = fakeTauri({
      onBackup: () => localStorage.setItem(THREADS_KEY, JSON.stringify([thread("b"), thread("a")])),
    });
    use(fake);
    localStorage.setItem(THREADS_KEY, JSON.stringify([thread("a")]));
    await loadThreadsAsync(true);
    expect(JSON.parse(localStorage.getItem(THREADS_KEY)!).map((t: Thread) => t.id)).toEqual(["b", "a"]);
  });

  it("ファイルと内容が違う会話は、ファイルを上書きせず（復元）として別に足す", async () => {
    const fake = fakeTauri();
    fake.files.set("a", JSON.stringify(thread("a", 1000, "企画", { memo: "旧方針" })));
    use(fake);
    const legacyA = thread("a", 1000, "企画", { memo: "新方針" });
    localStorage.setItem(THREADS_KEY, JSON.stringify([legacyA]));
    const r = await loadThreadsAsync(true);
    const rid = `a-r${shortHash(JSON.stringify(legacyA))}`;
    const a = r.threads.find((t) => t.id === "a") as unknown as { memo: string };
    const restored = r.threads.find((t) => t.id === rid) as unknown as { memo: string; title: string };
    expect(a.memo).toBe("旧方針");
    expect(restored.memo).toBe("新方針");
    expect(restored.title).toBe("企画（復元）");
    expect(fake.files.has(rid)).toBe(true);
    expect(localStorage.getItem(THREADS_KEY)).toBeNull(); // 全部ファイルにあるので消してよい
    // localStorage が残っていて次の起動でまた照合しても、復元が増え続けない
    __resetThreadStoreForTest(fake.invoke, fake.listen);
    localStorage.setItem(THREADS_KEY, JSON.stringify([legacyA]));
    const r2 = await loadThreadsAsync(true);
    expect(r2.threads.filter((t) => t.id.startsWith("a")).map((t) => t.id).sort()).toEqual(["a", rid].sort());
  });

  it("（復元）は別の会話。元の会話の CLI の続きの番号と、その持ち主の控えを持たせない。前の版が番号つきで作った（復元）があっても、もう1つ増やさない", async () => {
    const fake = fakeTauri();
    const ids = { claudeSessionId: "claude-1", codexSessionId: "codex-1", resumeFor: { codex: { id: "codex-1", as: "single:codex:#0@c", in: "a", manual: "0.0" } } };
    fake.files.set("a", JSON.stringify(thread("a", 1000, "企画", { memo: "旧方針", ...ids })));
    use(fake);
    const legacyA = thread("a", 1000, "企画", { memo: "新方針", ...ids });
    localStorage.setItem(THREADS_KEY, JSON.stringify([legacyA]));
    // 番号は、読み込んだ形から作る。封の無い保存は、読み込む時に、続きの番号の持ち主の控えを外す
    const rid = `a-r${shortHash(JSON.stringify({ ...legacyA, resumeFor: undefined }))}`;
    const r = await loadThreadsAsync(true);
    const restored = r.threads.find((t) => t.id === rid)!;
    expect(restored.title).toBe("企画（復元）");
    expect([restored.claudeSessionId, restored.codexSessionId, restored.resumeFor]).toEqual([undefined, undefined, undefined]);
    expect(fake.files.get(rid)).not.toContain("codex-1");
    expect(fake.files.get(rid)).not.toContain("claude-1");
    // 元の会話の番号は、そのまま
    expect(r.threads.find((t) => t.id === "a")).toMatchObject({ claudeSessionId: "claude-1", codexSessionId: "codex-1" });
    // 前の版（0.10.0）は、番号を持ったまま（復元）を作っていた。取り込み済みの記録が消えていても、同じ内容の（復元）をもう1つ作らない
    __resetThreadStoreForTest(fake.invoke, fake.listen);
    fake.files.set(rid, JSON.stringify({ ...legacyA, id: rid, title: "企画（復元）" }));
    localStorage.removeItem("unicrew.threads.migratedIds.v1");
    localStorage.setItem(THREADS_KEY, JSON.stringify([legacyA]));
    const again = await loadThreadsAsync(true);
    expect(again.threads.filter((t) => t.id.startsWith("a")).map((t) => t.id).sort()).toEqual(["a", rid].sort());
  });

  it("（復元）の id に別の会話があっても、未移行の会話を取り残さない", async () => {
    const fake = fakeTauri();
    const legacyA = thread("a", 1, "企画", { memo: "legacy only content" });
    const rid = `a-r${shortHash(JSON.stringify(legacyA))}`;
    fake.files.set("a", JSON.stringify(thread("a", 1, "企画", { memo: "disk version" })));
    fake.files.set(rid, JSON.stringify(thread(rid, 1, "別の会話", { memo: "legitimate different conversation" })));
    use(fake);
    localStorage.setItem(THREADS_KEY, JSON.stringify([legacyA]));
    const r = await loadThreadsAsync(true);
    const shown = r.threads.find((t) => (t as unknown as { memo: string }).memo === "legacy only content");
    expect(shown).toBeDefined();
    expect(shown!.id).not.toBe(rid);
    expect(fake.files.has(shown!.id)).toBe(true);
  });

  it("localStorage が残っていても、取り込み済みの会話を消した後に復活させない", async () => {
    const fake = fakeTauri({ failBackup: true }); // 控えが書けず localStorage が残る
    use(fake);
    localStorage.setItem(THREADS_KEY, JSON.stringify([thread("a")]));
    const r = await loadThreadsAsync(true);
    expect(fake.files.has("a")).toBe(true);
    saveThreads(r.threads.filter((t) => t.id !== "a")); // a を消す
    await flush();
    expect(fake.files.has("a")).toBe(false);
    __resetThreadStoreForTest(fake.invoke, fake.listen); // 再起動
    const r2 = await loadThreadsAsync(true);
    expect(r2.threads.map((t) => t.id)).toEqual([]);
    expect(fake.files.has("a")).toBe(false);
  });

  it("前の版（0.10.0）が残した取り込み済みの記録も読める。前の版で取り込んでから消した会話を、更新のあとに復活させない", async () => {
    const fake = fakeTauri({ failBackup: true });
    use(fake);
    // 前の版は、読み込んだ会話の形そのままから印を作って記録した（封・席の番号を知らない）
    const legacyA = thread("a", 1000, "企画", { messages: [{ id: "m1", role: "assistant", content: "案A", createdAt: 1, provider: "codex", participantSlotId: "p1" }] });
    localStorage.setItem(THREADS_KEY, JSON.stringify([legacyA]));
    localStorage.setItem("unicrew.threads.migratedIds.v1", JSON.stringify([`a:${shortHash(JSON.stringify(legacyA))}`]));
    const r = await loadThreadsAsync(true);
    expect(r.threads.map((t) => t.id)).toEqual([]);
    expect(fake.files.has("a")).toBe(false);
  });

  it("取り込んだ後に localStorage 側の中身が変わった会話は、取り込み済みとみなさない（第12回）", async () => {
    const fake = fakeTauri({ failBackup: true }); // localStorage が残る
    use(fake);
    localStorage.setItem(THREADS_KEY, JSON.stringify([thread("a", 1, "a", { memo: "旧" })]));
    await loadThreadsAsync(true);
    // 別の起動が代替で localStorage に新しい内容を保存した
    localStorage.setItem(THREADS_KEY, JSON.stringify([thread("a", 2, "a", { memo: "10月20日までに納品" })]));
    __resetThreadStoreForTest(fake.invoke, fake.listen);
    const r = await loadThreadsAsync(true);
    const memos = r.threads.map((t) => (t as unknown as { memo: string }).memo);
    expect(memos).toContain("10月20日までに納品");
  });

  it("前回の終了時に保存できなかった会話を、起動時に返す", async () => {
    const fake = fakeTauri();
    use(fake);
    fake.exitErrors.push({ id: "a", message: "disk full" });
    const r = await loadThreadsAsync(true);
    expect(r.exitErrors).toEqual([{ id: "a", message: "disk full" }]);
  });

  it("同じ内容なら何もしない", async () => {
    const fake = fakeTauri();
    fake.files.set("a", JSON.stringify(thread("a")));
    use(fake);
    localStorage.setItem(THREADS_KEY, JSON.stringify([thread("a")]));
    const r = await loadThreadsAsync(true);
    expect(r.migrated).toBe(0);
    expect(r.threads.map((t) => t.id)).toEqual(["a"]);
  });

  it("移行で書けなかった会話は、localStorage を残し、画面に出し、次の保存でまた書く", async () => {
    let fail = true;
    const fake = fakeTauri({ failWrite: (id) => fail && id === "b" });
    use(fake);
    localStorage.setItem(THREADS_KEY, JSON.stringify([thread("a"), thread("b")]));
    const r = await loadThreadsAsync(true);
    expect(r.threads.map((t) => t.id).sort()).toEqual(["a", "b"]);
    expect(localStorage.getItem(THREADS_KEY)).not.toBeNull();
    fail = false;
    saveThreads(r.threads); // 変更していなくても、書けていない会話は渡す
    await flush();
    expect(fake.files.has("b")).toBe(true);
  });
});

describe("saveThreads（ファイル保存）", () => {
  it("変わった会話だけ渡し、消した会話は削除を渡す（localStorage には書かない）", async () => {
    const fake = fakeTauri();
    fake.files.set("a", JSON.stringify(thread("a")));
    fake.files.set("b", JSON.stringify(thread("b")));
    use(fake);
    const { threads } = await loadThreadsAsync(true);
    fake.calls.length = 0;
    const a = threads.find((t) => t.id === "a")!;
    const b = threads.find((t) => t.id === "b")!;
    const a2 = { ...a, title: "変更" };
    saveThreads([a2, b]);
    await flush();
    expect(fake.calls).toEqual(["thread_write:a"]);
    saveThreads([a2]);
    await flush();
    expect(fake.calls).toContain("thread_delete:b");
    expect(fake.files.has("b")).toBe(false);
    expect(localStorage.getItem(THREADS_KEY)).toBeNull();
  });

  it("保存の失敗（Rust からのイベント）を会話名つきで知らせ、次の変更でもう一度渡す", async () => {
    let fail = true;
    const fake = fakeTauri({ failWrite: () => fail });
    use(fake);
    await loadThreadsAsync(true);
    const errors: Array<[string, string | undefined]> = [];
    setThreadsSaveErrorHandler((m, title) => errors.push([m, title]));
    const t = thread("a", 1, "企画の相談");
    saveThreads([t]);
    await flush();
    expect(errors).toEqual([["disk full", "企画の相談"]]);
    fail = false;
    saveThreads([t]); // 同じ物でも、失敗した会話はもう一度渡す
    await flush();
    expect(fake.files.has("a")).toBe(true);
  });
});

describe("削除（2026-10-13 監査 第11回）", () => {
  it("保存に失敗した会話を消しても、削除はちゃんと送る（前回までのファイルが残っているため）", async () => {
    const fake = fakeTauri({ failWrite: () => true });
    fake.files.set("a", JSON.stringify(thread("a")));
    use(fake);
    const { threads } = await loadThreadsAsync(true);
    saveThreads([{ ...threads[0], title: "変更" }]); // 失敗する
    await flush();
    saveThreads([]); // 消す
    await flush();
    expect(fake.calls).toContain("thread_delete:a");
    expect(fake.files.has("a")).toBe(false);
  });

  it("削除に失敗したら、次の保存でもう一度消す", async () => {
    let fail = true;
    const fake = fakeTauri({ failDelete: () => fail });
    fake.files.set("a", JSON.stringify(thread("a")));
    fake.files.set("b", JSON.stringify(thread("b")));
    use(fake);
    const { threads } = await loadThreadsAsync(true);
    const b = threads.find((t) => t.id === "b")!;
    saveThreads([b]); // a を消す → 失敗
    await flush();
    expect(fake.files.has("a")).toBe(true);
    fail = false;
    saveThreads([{ ...b, title: "b2" }]); // 別の会話の保存のついでに、a をもう一度消す
    await flush();
    expect(fake.files.has("a")).toBe(false);
  });
});

describe("mergeLoadedThreads（読み込み中に作った会話）", () => {
  it("読み込み中に画面で作った会話を消さずに足す", () => {
    const loaded = [thread("a"), thread("b")];
    const current = [thread("new1"), thread("a", 9)];
    expect(mergeLoadedThreads(loaded, current).map((t) => t.id)).toEqual(["new1", "a", "b"]);
  });
});

describe("会話の封と、同じ CLI の番号を持つ会話（第18回監査）", () => {
  const message = (id: string) => ({ id, role: "user", content: "依頼", createdAt: 1 });
  /** この版が、CLI の続きの番号と控えた結論を持たせて保存した会話。 */
  const owned = (id: string, cli: string, extra: Record<string, unknown> = {}) => thread(id, 1000, "企画", {
    messages: [message("m1")],
    codexSessionId: cli,
    resumeFor: { codex: { id: cli, as: "single:codex:#0@c", in: id, manual: "s2.x" } },
    pendingSideConclusions: ["結論"],
    pendingSideFor: "single:codex:#0@c",
    pendingSideMark: "s2.1.x",
    ...extra,
  });

  it("保存する時に封を付ける。封の合う会話は、続きの番号の持ち主の控えと結論の並びの印を、そのまま読む（封は画面の側では持たない）", async () => {
    const fake = fakeTauri();
    use(fake);
    await loadThreadsAsync(true);
    saveThreads([owned("a", "codex-1")]);
    await flush();
    expect(JSON.parse(fake.files.get("a")!).sealed).toBe("1000:1:m1");
    use(fake);
    const [a] = (await loadThreadsAsync(true)).threads;
    expect(a).toMatchObject({ codexSessionId: "codex-1", resumeFor: { codex: { id: "codex-1", in: "a" } }, pendingSideMark: "s2.1.x" });
    expect("sealed" in a).toBe(false);
    // localStorage に保存する時（ブラウザ）も同じ
    __resetThreadStoreForTest(null, null);
    saveThreads([owned("b", "codex-2")]);
    expect(JSON.parse(localStorage.getItem(THREADS_KEY)!)[0].sealed).toBe("1000:1:m1");
    __resetThreadStoreForTest(null, null);
    const [b] = (await loadThreadsAsync(false)).threads;
    expect(b).toMatchObject({ resumeFor: { codex: { id: "codex-2" } }, pendingSideMark: "s2.1.x" });
    expect("sealed" in b).toBe(false);
  });

  it("封を知らない版（0.10.0）が動かした会話と、封の無い会話は、続きの番号の持ち主の控えと結論の並びの印を外して読む（番号と結論そのものは消さない）", async () => {
    const fake = fakeTauri();
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    // 0.10.0 は、知らない項目（封・控え）を残したまま、依頼を足して保存する
    fake.files.set("sent", JSON.stringify({ ...sealed(owned("sent", "codex-1")), updatedAt: 2000, messages: [message("m1"), message("m2")] }));
    // 発言の数と最後の番号が元どおりでも、変えた時刻が違う（キャラクターを替えて戻した、など）
    fake.files.set("touched", JSON.stringify({ ...sealed(owned("touched", "codex-2")), updatedAt: 3000 }));
    // 時刻が同じでも、発言が違う
    fake.files.set("swapped", JSON.stringify({ ...sealed(owned("swapped", "codex-3")), messages: [message("m9")] }));
    // 封が無い（この版より前に保存した）
    fake.files.set("old", JSON.stringify(owned("old", "codex-4")));
    // 封が合う
    fake.files.set("kept", JSON.stringify(sealed(owned("kept", "codex-5"))));
    use(fake);
    const r = await loadThreadsAsync(true);
    const of = (id: string) => r.threads.find((t) => t.id === id)!;
    for (const id of ["sent", "touched", "swapped", "old"]) {
      expect([id, of(id).resumeFor, of(id).pendingSideMark]).toEqual([id, undefined, undefined]);
      expect(of(id).codexSessionId).toMatch(/^codex-/);
      expect(of(id).pendingSideConclusions).toEqual(["結論"]);
    }
    expect(of("kept")).toMatchObject({ resumeFor: { codex: { id: "codex-5" } }, pendingSideMark: "s2.1.x" });
  });

  it("同じ CLI の続きの番号を2つの会話が持っていたら、どちらの会話でも続きからは始めない（その AI の控えだけを外す）", async () => {
    const fake = fakeTauri();
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    const claude = { claudeSessionId: "claude-a", resumeFor: { codex: { id: "codex-1", as: "single:codex:#0@c", in: "a", manual: "s2.x" }, claude: { id: "claude-a", as: "p2:claude:#0@c", in: "a", manual: "s2.x" } } };
    fake.files.set("a", JSON.stringify(sealed(owned("a", "codex-1", claude))));
    // 前の版が作った写し（「（復元）」）は、元の会話と同じ番号を持つ
    fake.files.set("a-r1", JSON.stringify(sealed(owned("a-r1", "codex-1"))));
    fake.files.set("e", JSON.stringify(sealed(owned("e", "codex-9"))));
    use(fake);
    const r = await loadThreadsAsync(true);
    const of = (id: string) => r.threads.find((t) => t.id === id)!;
    expect(of("a").resumeFor).toEqual({ codex: undefined, claude: claude.resumeFor.claude });
    expect(of("a-r1").resumeFor).toEqual({ codex: undefined });
    expect(of("e").resumeFor?.codex).toMatchObject({ id: "codex-9" });
    expect([of("a").codexSessionId, of("a-r1").codexSessionId]).toEqual(["codex-1", "codex-1"]);
  });

  it("同じ番号を持つ会話の控えを外したら、外した形をすぐ保存する。写しのほうを消して開き直しても、元の会話の控えは戻らない（第19回監査の指摘1）", async () => {
    const fake = fakeTauri();
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    fake.files.set("a", JSON.stringify(sealed(owned("a", "codex-1"))));
    fake.files.set("a-r1", JSON.stringify(sealed(owned("a-r1", "codex-1"))));
    fake.files.set("e", JSON.stringify(sealed(owned("e", "codex-9"))));
    use(fake);
    await loadThreadsAsync(true);
    // 控えを外した2つだけを書き直す（封は合ったまま）。変えていない会話は書かない
    expect(fake.calls.filter((c) => c.startsWith("thread_write_now")).sort()).toEqual(["thread_write_now:a", "thread_write_now:a-r1"]);
    expect(JSON.parse(fake.files.get("a")!)).toMatchObject({ sealed: "1000:1:m1", pendingSideMark: "s2.1.x" });
    // 控えを外した番号は、保存した形のどこにも残らない
    expect(fake.files.get("a")!.includes("codex-1") || fake.files.get("a-r1")!.includes("codex-1")).toBe(false);
    expect(JSON.parse(fake.files.get("e")!).resumeFor.codex).toMatchObject({ id: "codex-9" });
    // 写しのほうだけを消して、開き直す
    fake.files.delete("a-r1");
    use(fake);
    const again = await loadThreadsAsync(true);
    expect(again.threads.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
    expect(again.threads.find((t) => t.id === "a")!.pendingSideMark).toBe("s2.1.x");
  });

  it("控えを外した形を保存できなかった会話は、次の保存でもう一度渡す", async () => {
    let fail = true;
    const fake = fakeTauri({ failWrite: (id) => fail && id === "a" });
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    fake.files.set("a", JSON.stringify(sealed(owned("a", "codex-1"))));
    fake.files.set("a-r1", JSON.stringify(sealed(owned("a-r1", "codex-1"))));
    use(fake);
    const r = await loadThreadsAsync(true);
    expect(JSON.parse(fake.files.get("a")!).resumeFor.codex).toMatchObject({ id: "codex-1" });
    fail = false;
    saveThreads(r.threads);
    await flush();
    expect(fake.files.get("a")!.includes("codex-1")).toBe(false);
  });

  const SPENT_KEY = "unicrew.threads.spentResume.v1";

  it("控えを外した形を、一方の会話だけ保存できた。開き直しても、保存できなかった会話は続きから始めない（外すと決めた番号を、書く前に記録してある・第20回監査の指摘1）", async () => {
    let fail = true;
    const fake = fakeTauri({ failWrite: (id) => fail && id === "a" });
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    fake.files.set("a", JSON.stringify(sealed(owned("a", "codex-1"))));
    fake.files.set("a-r1", JSON.stringify(sealed(owned("a-r1", "codex-1"))));
    fake.files.set("e", JSON.stringify(sealed(owned("e", "codex-9"))));
    use(fake);
    await loadThreadsAsync(true);
    // 写しは書けて番号が消えた。元の会話のファイルには番号が残っている＝ファイルだけを見ると、番号を持つ会話は1つ
    expect(fake.files.get("a-r1")!.includes("codex-1")).toBe(false);
    expect(JSON.parse(fake.files.get("a")!).resumeFor.codex).toMatchObject({ id: "codex-1" });
    expect(JSON.parse(localStorage.getItem(SPENT_KEY)!)).toEqual(["codex:codex-1"]);
    // 開き直す（まだ書けない）。元の会話は続きから始めない。関係のない会話は変えない
    use(fake);
    const again = await loadThreadsAsync(true);
    expect(again.threads.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
    expect(again.threads.find((t) => t.id === "e")!.resumeFor?.codex).toMatchObject({ id: "codex-9" });
    expect(JSON.parse(fake.files.get("a")!).resumeFor.codex).toMatchObject({ id: "codex-1" });
    // 書けるようになった読み込みで、外した形を保存する
    fail = false;
    use(fake);
    const third = await loadThreadsAsync(true);
    expect(third.threads.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
    expect(fake.files.get("a")!.includes("codex-1")).toBe(false);
    expect(JSON.parse(fake.files.get("e")!).resumeFor.codex).toMatchObject({ id: "codex-9" });
  });

  it("取り込みで写しを作ったあと、元の会話の控えを外した形を保存できなかった。元の保存（localStorage）が消えたあとに開き直しても、元の会話は続きから始めない（第20回監査の指摘1）", async () => {
    const fake = fakeTauri({ failWrite: (id) => id === "a" });
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    fake.files.set("a", JSON.stringify(sealed(owned("a", "codex-1"))));
    const other = { ...owned("a", "codex-1"), updatedAt: 2000, messages: [message("m1"), { ...message("m2"), content: "原価は900円" }] };
    localStorage.setItem(THREADS_KEY, JSON.stringify([other]));
    use(fake);
    const r = await loadThreadsAsync(true);
    // 写しは書けて、取り込みが済んだ（元の保存は消える）。元の会話のファイルは、番号つきのまま
    expect([...fake.files.keys()].some((id) => id.startsWith("a-r"))).toBe(true);
    expect(localStorage.getItem(THREADS_KEY)).toBeNull();
    expect(JSON.parse(fake.files.get("a")!).resumeFor.codex).toMatchObject({ id: "codex-1" });
    expect(r.threads.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(SPENT_KEY)!)).toEqual(["codex:codex-1"]);
    use(fake);
    const again = await loadThreadsAsync(true);
    expect(again.threads.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
  });

  it("ファイルから読めない時の代わりの読み込み（loadThreads）でも、記録にある番号は続きから始めない", () => {
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    localStorage.setItem(THREADS_KEY, JSON.stringify([sealed(owned("a", "codex-1")), sealed(owned("e", "codex-9"))]));
    expect(loadThreads().find((t) => t.id === "a")!.resumeFor?.codex).toMatchObject({ id: "codex-1" });
    localStorage.setItem(SPENT_KEY, JSON.stringify(["codex:codex-1"]));
    const found = loadThreads();
    expect(found.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
    expect(found.find((t) => t.id === "e")!.resumeFor?.codex).toMatchObject({ id: "codex-9" });
  });

  it("外す番号を記録できなかった時は、その会話を取り込み済みにしない（元の保存を消さず、次の読み込みでもう一度数える）", async () => {
    const fake = fakeTauri({ failWrite: (id) => id === "a" });
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    fake.files.set("a", JSON.stringify(sealed(owned("a", "codex-1"))));
    const other = { ...owned("a", "codex-1"), updatedAt: 2000, messages: [message("m1"), { ...message("m2"), content: "原価は900円" }] };
    localStorage.setItem(THREADS_KEY, JSON.stringify([other]));
    const save = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === SPENT_KEY) throw new Error("quota");
      save.call(this, key, value);
    });
    const open = () => __resetThreadStoreForTest(fake.invoke, fake.listen);
    try {
      open();
      const r = await loadThreadsAsync(true);
      expect(localStorage.getItem(SPENT_KEY)).toBeNull();
      // 元の保存は残る。この読み込みでは、元の会話は続きから始めない
      expect(localStorage.getItem(THREADS_KEY)).not.toBeNull();
      expect(r.threads.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
      // 開き直しても、元の保存にある同じ番号をもう一度数えるので、続きから始めない。写しは増やさない
      const copies = [...fake.files.keys()].filter((id) => id.startsWith("a-r")).length;
      open();
      const again = await loadThreadsAsync(true);
      expect(again.threads.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
      expect([...fake.files.keys()].filter((id) => id.startsWith("a-r")).length).toBe(copies);
    } finally {
      spy.mockRestore();
    }
  });

  it("取り込みで写しを作る時に外した番号も、同じ番号を持つ会話として数える。元の会話の控えを外して保存する（第19回監査の指摘1）", async () => {
    const fake = fakeTauri();
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    fake.files.set("a", JSON.stringify(sealed(owned("a", "codex-1"))));
    fake.files.set("e", JSON.stringify(sealed(owned("e", "codex-9"))));
    // 代わりの保存先（localStorage）に、同じ番号で中身の違う会話が残っている（前の版が、同じ CLI の会話を進めた）
    const other = { ...owned("a", "codex-1"), updatedAt: 2000, messages: [message("m1"), { ...message("m2"), content: "原価は900円" }] };
    localStorage.setItem(THREADS_KEY, JSON.stringify([other]));
    use(fake);
    const r = await loadThreadsAsync(true);
    const copy = r.threads.find((t) => t.id.startsWith("a-r"))!;
    expect(copy).toMatchObject({ title: "企画（復元）", codexSessionId: undefined, resumeFor: undefined });
    // 元の会話は、その場で続きから始めない形になり、保存もされる
    expect(r.threads.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
    expect(fake.files.get("a")!.includes("codex-1")).toBe(false);
    expect(r.threads.find((t) => t.id === "e")!.resumeFor?.codex).toMatchObject({ id: "codex-9" });
    use(fake);
    const again = await loadThreadsAsync(true);
    expect(again.threads.find((t) => t.id === "a")!.resumeFor?.codex).toBeUndefined();
  });

  it("封が合わない会話は、席の番号を全部の枠で1つ進めて読む（前の版で入れ直した席の前の発言を、いまの席の人の発言に数えない）。封が合う会話は変えない（第19回監査の指摘6）", async () => {
    const fake = fakeTauri();
    const sealed = (t: Thread) => ({ ...t, sealed: `${t.updatedAt}:${t.messages.length}:${t.messages.at(-1)?.id ?? ""}` });
    const meeting = (id: string) => owned(id, "codex-1", {
      participants: [{ id: "p1", provider: "codex", characterId: "c" }, { id: "p2", provider: "claude", characterId: "c" }],
      seats: { p1: 4, p2: 0 },
      messages: [message("m1"), { id: "m2", role: "assistant", content: "100個", createdAt: 2, provider: "codex", participantSlotId: "p1", participantSeat: 4 },
        { id: "m3", role: "assistant", content: "10個", createdAt: 3, provider: "gemini", participantSlotId: "p3", participantSeat: 0 }],
    });
    fake.files.set("moved", JSON.stringify({ ...sealed(meeting("moved")), updatedAt: 2000 }));
    fake.files.set("kept", JSON.stringify(sealed(meeting("kept"))));
    use(fake);
    const r = await loadThreadsAsync(true);
    const of = (id: string) => r.threads.find((t) => t.id === id)!;
    expect(of("kept").seats).toEqual({ p1: 4, p2: 0 });
    // いまの参加者・発言に残っている枠・単独と2人並びの決まった名前の枠を、全部進める
    expect(of("moved").seats).toMatchObject({ p1: 5, p2: 1, p3: 1, single: 1, claude: 1, codex: 1 });
  });

  it("CLI の続きの番号は、前の版（0.10.0）が読む置き場には書かない。持ち主の控えの中にだけ保存し、封の合う、その会話を読む時にだけ戻す（第19回監査の指摘1）", async () => {
    const fake = fakeTauri();
    use(fake);
    await loadThreadsAsync(true);
    const claude = { id: "claude-1", as: "p2:claude:#0@c", in: "a", manual: "s2.x" };
    saveThreads([
      owned("a", "codex-1", { claudeSessionId: "claude-1", resumeFor: { codex: { id: "codex-1", as: "single:codex:#0@c", in: "a", manual: "s2.x" }, claude } }),
      // 番号を消した席（返事の無い CLI の立て直しのあとなど）。控えだけが残っている
      owned("cleared", "codex-2", { codexSessionId: undefined }),
    ]);
    await flush();
    const file = (id: string) => JSON.parse(fake.files.get(id)!);
    expect("codexSessionId" in file("a") || "claudeSessionId" in file("a")).toBe(false);
    expect(file("a").resumeFor).toMatchObject({ codex: { id: "codex-1" }, claude: { id: "claude-1" } });
    // 番号が書いてあるのは、控えの中の1か所だけ
    expect([fake.files.get("a")!.split("codex-1").length - 1, fake.files.get("a")!.split("claude-1").length - 1]).toEqual([1, 1]);
    // 番号を消した席の控えは書かない（読み込む時に、消した番号が戻らない）
    expect(fake.files.get("cleared")!.includes("codex-2")).toBe(false);
    // 前の版が写した会話は、元の会話の控えと封を持ったままのことがある。写しには番号を戻さない
    fake.files.set("copy", JSON.stringify({ ...file("a"), id: "copy" }));
    use(fake);
    const r = await loadThreadsAsync(true);
    const of = (id: string) => r.threads.find((t) => t.id === id)!;
    expect(of("a")).toMatchObject({ codexSessionId: "codex-1", claudeSessionId: "claude-1", resumeFor: { codex: { id: "codex-1" }, claude } });
    expect([of("cleared").codexSessionId, of("cleared").resumeFor]).toEqual([undefined, undefined]);
    expect([of("copy").codexSessionId, of("copy").claudeSessionId]).toEqual([undefined, undefined]);
    // 封を知らない版が動かした会話には、戻さない（控えごと外す）
    fake.files.set("a", JSON.stringify({ ...file("a"), updatedAt: 2000 }));
    use(fake);
    const moved = (await loadThreadsAsync(true)).threads.find((t) => t.id === "a")!;
    expect([moved.codexSessionId, moved.claudeSessionId, moved.resumeFor]).toEqual([undefined, undefined, undefined]);
  });
});
