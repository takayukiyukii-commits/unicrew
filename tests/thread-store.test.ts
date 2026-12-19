import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetThreadStoreForTest, checkThreadWrites, createThread, deletePastThread, loadThreadsAsync, saveThreads, shortHash } from "@/lib/storage";

const KEY = "unicrew.threads.v2";
const thread = (id: string, title = id) => ({ ...createThread({}), id, title, model: "sonnet" as const, createdAt: 1, updatedAt: 2 });
function fakeTauri(options: { failDelete?: boolean; failBackup?: boolean } = {}) {
  const files = new Map<string, string>();
  const calls: string[] = [];
  const invoke = async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push(command);
    if (command === "threads_load_all") return { threads: [...files.values()], broken: [], exit_errors: [] } as T;
    if (command === "thread_delete") { if (!options.failDelete) files.delete(args!.id as string); }
    else if (command === "thread_write_now" || command === "thread_write") files.set(args!.id as string, args!.json as string);
    else if (command === "threads_backup_legacy") { if (options.failBackup) throw new Error("backup unavailable"); }
    else if (command !== "threads_flush") throw new Error(`Unexpected command: ${command}`);
    return undefined as T;
  };
  const listen = async () => () => {};
  __resetThreadStoreForTest(invoke, listen);
  return { files, calls, invoke, listen };
}

beforeEach(() => { localStorage.clear(); __resetThreadStoreForTest(null); });
afterEach(() => { localStorage.clear(); __resetThreadStoreForTest(null); });

it("書き込み依頼をまだ渡せない間と失敗後には更新できず、新しい保存の成功後に進める", async () => {
  const fake = fakeTauri();
  let fail!: (reason: Error) => void;
  let first = true;
  const pending = new Promise<never>((_,reject)=> { fail=reject; });
  __resetThreadStoreForTest(async <T,>(cmd:string,args?: Record<string,unknown>) => {
    if (cmd==="thread_write" && first) { first=false; return pending; }
    return fake.invoke<T>(cmd,args);
  },fake.listen);
  await loadThreadsAsync(true);
  const before=checkThreadWrites();
  expect(before()).toBe(true);
  const original=thread("a");
  saveThreads([original]);
  expect(checkThreadWrites()()).toBe(false);
  fail(new Error("書き込みを渡せなかった"));
  await new Promise(resolve=>setTimeout(resolve,0));
  expect(checkThreadWrites()()).toBe(false);
  saveThreads([original]);
  await new Promise(resolve=>setTimeout(resolve,0));
  expect(checkThreadWrites()()).toBe(true);
  expect(before()).toBe(false);
});

describe("チャットの保存・旧版との互換性", () => {
  it("読めなかったファイルと同じ番号の古い保存で、そのファイルを上書きしない", async () => {
    const fake = fakeTauri();
    const damaged = '{"id":"a","title":"新しい返事';
    fake.files.set("a", damaged);
    const base = fake.invoke;
    __resetThreadStoreForTest(async <T,>(command: string, args?: Record<string, unknown>) => {
      if (command === "threads_load_all") {
        return { threads: [...fake.files.entries()].filter(([id]) => id !== "a").map(([, text]) => text), broken: ["a.json"], exit_errors: [] } as T;
      }
      return base<T>(command, args);
    }, fake.listen);
    localStorage.setItem(KEY, JSON.stringify([thread("a", "古い保存の内容")]));
    const result = await loadThreadsAsync(true);
    expect(fake.files.get("a")).toBe(damaged);
    expect(result.threads.map((item) => item.title)).toEqual(["古い保存の内容（復元）"]);
    expect(result.threads[0].id).not.toBe("a");
  });

  it("中の番号がファイル名と違う、読めないファイルがあっても、古い保存でそのファイルを上書きしない", async () => {
    const fake = fakeTauri();
    // a.json の中身は読めるが会話の形ではなく、中の番号は b（ファイル名からは分からない）
    const odd = '{"id":"b","title":null}';
    fake.files.set("a", odd);
    localStorage.setItem(KEY, JSON.stringify([thread("a", "古い保存の内容")]));
    const result = await loadThreadsAsync(true);
    expect(fake.files.get("a")).toBe(odd);
    expect(result.threads.map((item) => item.title)).toEqual(["古い保存の内容（復元）"]);
    expect(result.threads[0].id).not.toBe("a");
  });

  it("前に作った（復元）のファイルも読めないときは、それも上書きしない", async () => {
    const first = fakeTauri();
    const brokenA = '{"id":"a","title":"新しい返事';
    first.files.set("a", brokenA);
    const loadWith = (fake: ReturnType<typeof fakeTauri>, broken: string[]) => __resetThreadStoreForTest(async <T,>(command: string, args?: Record<string, unknown>) => {
      if (command === "threads_load_all") {
        return { threads: [...fake.files.entries()].filter(([id]) => !broken.includes(id + ".json")).map(([, text]) => text), broken, exit_errors: [] } as T;
      }
      return fake.invoke<T>(command, args);
    }, fake.listen);
    loadWith(first, ["a.json"]);
    localStorage.setItem(KEY, JSON.stringify([thread("a", "古い保存の内容")]));
    const restored = (await loadThreadsAsync(true)).threads[0].id;
    expect(restored).not.toBe("a");
    // 同じ古い保存がもう一度残っていて、元のファイルも前の（復元）も壊れている
    localStorage.clear();
    const second = fakeTauri();
    const brokenCopy = '{"id":"' + restored + '","title":"復元に書き足した';
    // 時刻を足した次の番号のファイルも読めない（同じ時刻に前の起動が作った）
    vi.spyOn(Date, "now").mockReturnValue(1000);
    const stamped = restored + "-" + (1000).toString(36);
    const brokenStamped = '{"id":"' + stamped + '","title":"時刻つきの復元';
    second.files.set("a", brokenA);
    second.files.set(restored, brokenCopy);
    second.files.set(stamped, brokenStamped);
    loadWith(second, ["a.json", restored + ".json", stamped + ".json"]);
    localStorage.setItem(KEY, JSON.stringify([thread("a", "古い保存の内容")]));
    try {
      const again = await loadThreadsAsync(true);
      expect(second.files.get("a")).toBe(brokenA);
      expect(second.files.get(restored)).toBe(brokenCopy);
      expect(second.files.get(stamped)).toBe(brokenStamped);
      expect(again.threads.map((item) => item.title)).toEqual(["古い保存の内容（復元）"]);
      expect([restored, stamped]).not.toContain(again.threads[0].id);
    } finally { vi.restoreAllMocks(); }
  });

  it("同じIDで内容が異なる記録は別の会話として残し、元ファイルを上書きしない", async () => {
    const fake = fakeTauri();
    const original = JSON.stringify(thread("a", "ファイルの内容"));
    fake.files.set("a", original);
    localStorage.setItem(KEY, JSON.stringify([thread("a", "古い保存の内容"), thread("b")]));
    const result = await loadThreadsAsync(true);
    expect(result.threads.map((item) => item.title)).toEqual(["ファイルの内容", "古い保存の内容（復元）", "b"]);
    expect(new Set(result.threads.map((item) => item.id)).size).toBe(3);
    expect(fake.files.get("a")).toBe(original);
    expect(result.migrated).toBe(2);
    expect(localStorage.getItem(KEY)).toBeNull();
  });
  it("繰り返し読んでも同じ内容を二重表示しない", async () => {
    const fake = fakeTauri();
    fake.files.set("a", JSON.stringify(thread("a")));
    localStorage.setItem(KEY, JSON.stringify([thread("a")]));
    const [one, two] = await Promise.all([loadThreadsAsync(true), loadThreadsAsync(true)]);
    expect(one).toBe(two);
    expect(one.threads).toHaveLength(1);
    expect(fake.calls.filter((item) => item === "threads_load_all")).toHaveLength(1);
  });
  it("壊れた要素を知らせ、読める記録と古い保存を残す", async () => {
    const fake = fakeTauri();
    fake.files.set("bad", "{");
    fake.files.set("a", JSON.stringify(thread("a")));
    localStorage.setItem(KEY, JSON.stringify([null, thread("b")]));
    const result = await loadThreadsAsync(true);
    expect(result.threads).toHaveLength(2);
    expect(result.broken).toHaveLength(2);
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });
  it.each(["0.7.x", "0.8.0"])("%s までの会話・添付を読み、追記して同じ保存先へ書く。前の版の CLI の続きの番号は読むが、保存し直す時には書かない", async () => {
    const fake = fakeTauri();
    const saved = { ...thread("a"), model: "claude-opus-4-7", claudeSessionId: "previous-session", extraField: "keep",
      messages: [{ id: "m1", role: "user", content: "相談の内容", createdAt: 1, attachments: [{ kind: "file", path: "C:/work/note.txt", name: "note.txt" }] }] };
    fake.files.set("a", JSON.stringify(saved));
    const result = await loadThreadsAsync(true);
    expect(result.threads[0].model).toBe("opus");
    expect(result.threads[0].claudeSessionId).toBe("previous-session");
    saveThreads([{ ...result.threads[0], messages: [...result.threads[0].messages, { id: "m2", role: "assistant", content: "続きの返事", createdAt: 2 }] }]);
    await Promise.resolve();
    const written = JSON.parse(fake.files.get("a")!);
    expect(written.messages).toHaveLength(2);
    expect(written.messages[0]).toEqual(saved.messages[0]);
    // 持ち主の控えの無い番号（前の版が保存したもの）は、この版では続きに使わない。この版は、前の版が読む置き場に CLI の番号を書かない（lib/storage.ts の stored）
    expect("claudeSessionId" in written).toBe(false);
    expect(written.extraField).toBe("keep");
  });
});

describe("確認された会話だけ削除する", () => {
  it("削除完了を確かめ、別の会話と親子情報は書き換えない", async () => {
    const fake = fakeTauri();
    const child = JSON.stringify({ ...thread("b"), parentId: "a", kind: "side", archived: true });
    fake.files.set("a", JSON.stringify(thread("a")));
    fake.files.set("b", child);
    await loadThreadsAsync(true);
    await deletePastThread("a");
    expect(fake.files.get("b")).toBe(child);
    expect(fake.calls).toEqual(["threads_load_all", "thread_delete", "threads_flush", "threads_load_all"]);
    expect((await loadThreadsAsync(true)).threads.map((item) => item.id)).toEqual(["b"]);
  });
  it("削除できなかった場合は成功扱いにしない", async () => {
    const fake = fakeTauri({ failDelete: true });
    fake.files.set("a", JSON.stringify(thread("a")));
    await loadThreadsAsync(true);
    await expect(deletePastThread("a")).rejects.toThrow();
    expect((await loadThreadsAsync(true)).threads).toHaveLength(1);
  });
  it("移行後に残った古い保存から、消した会話を復活させない", async () => {
    const fake = fakeTauri({ failBackup: true });
    localStorage.setItem(KEY, JSON.stringify([thread("a"), thread("b")]));
    await loadThreadsAsync(true);
    await deletePastThread("a");
    __resetThreadStoreForTest(fake.invoke, fake.listen);
    expect((await loadThreadsAsync(true)).threads.map((item) => item.id)).toEqual(["b"]);
  });
  it("別IDに移した古い保存だけを消し、同じIDの元ファイルは残す", async () => {
    const fake = fakeTauri();
    const original = JSON.stringify(thread("a", "ファイル"));
    fake.files.set("a", original);
    localStorage.setItem(KEY, JSON.stringify([thread("a", "古い保存")]));
    const result = await loadThreadsAsync(true);
    const restored = result.threads.find((item) => item.title === "古い保存（復元）")!;
    await deletePastThread(restored.id);
    expect(fake.files.get("a")).toBe(original);
    expect(fake.files.has(restored.id)).toBe(false);
  });
  it("読んだ後に追加された古い保存の会話を消さない", async () => {
    const a = thread("a"), b = thread("b");
    localStorage.setItem(KEY, JSON.stringify([a]));
    await loadThreadsAsync(false);
    localStorage.setItem(KEY, JSON.stringify([a, b]));
    await deletePastThread("a");
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([b]);
  });
  it("0.6.3 が移してから消した会話を、残った古い保存から復活させない", async () => {
    fakeTauri();
    const gone = thread("a"), kept = thread("b");
    localStorage.setItem(KEY, JSON.stringify([gone, kept]));
    localStorage.setItem("unicrew.threads.migratedIds.v1", JSON.stringify([`a:${shortHash(JSON.stringify(gone))}`]));
    expect((await loadThreadsAsync(true)).threads.map((item) => item.id)).toEqual(["b"]);
  });
  it("読んだあとに中身が変わった古い会話は、消えたことにしない", async () => {
    localStorage.setItem(KEY, JSON.stringify([thread("a", "Before")]));
    await loadThreadsAsync(false);
    localStorage.setItem(KEY, JSON.stringify([thread("a", "After")]));
    await expect(deletePastThread("a")).rejects.toThrow("消していません");
    expect(localStorage.getItem(KEY)).toContain("After");
  });
  it("新しく作った会話も保存後に削除できる", async () => {
    await loadThreadsAsync(false);
    saveThreads([thread("new")]);
    await deletePastThread("new");
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([]);
  });
  it("削除確認中に遅れて届いた下書きでファイルを復活させない", async () => {
    const fake = fakeTauri();
    fake.files.set("a", JSON.stringify(thread("a")));
    const result = await loadThreadsAsync(true);
    const deletion = deletePastThread("a");
    await Promise.resolve();
    saveThreads([{ ...result.threads[0], title: "遅れて届いた返事" }]);
    await deletion;
    expect(fake.files.has("a")).toBe(false);
  });
});
