/** RUNner の受け箱へ置く・オフにしたら取り消す（題と返事の文が PC の外へ出るため、オフのあとに送らない）。 */
import { beforeEach, expect, it, vi } from "vitest";
import { loadSettings } from "../storage";

const disk = vi.hoisted(() => ({ files: new Map<string, string>(), lists: 0, named: [] as string[], onWrite: () => {}, onRename: () => {}, stuck: false, gone: false }));
vi.mock("@/lib/tauri", () => ({
  pathExists: async (path: string) => !disk.gone && (path.endsWith("/_done") || disk.files.has(path)),
  listDirectory: async (dir: string) => (disk.lists++, [...disk.files.keys()].filter((f) => f.startsWith(dir + "/")).map((f) => ({ name: f.split("/").pop(), path: f, is_dir: false }))),
  writeTextFile: async (path: string, body: string) => { disk.files.set(path, body); disk.onWrite(); },
  fsRename: async (path: string, name: string) => {
    disk.files.set(path.replace(/[^/]+$/, name), disk.files.get(path)!);
    disk.files.delete(path);
    disk.named.push(name);
    disk.onRename();
  },
  fsDelete: async (path: string) => { disk.files.delete(path); },
  fileTail: async (path: string) => !disk.stuck && disk.files.has(path) ? { text: disk.files.get(path)!, size: 0, modified_ms: 2_000 } : null,
}));

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  disk.files.clear();
  Object.assign(disk, { lists: 0, named: [], onWrite: () => {}, onRename: () => {}, stuck: false, gone: false });
});
const choose = (recordDoneWork?: boolean) => localStorage.setItem("unicrew.settings.v2", JSON.stringify({ ...loadSettings(), recordDoneWork }));

const box = "D:/work/.run-control/_done/";
async function queue() {
  const done = await import("./run-done");
  const io = await import("./run-done-io");
  return { ...done, ...io, waiting: () => done.loadTaskQueue().filter((x) => !x.sent).map((x) => x.id) };
}

it("送り待ちに残っている分も、オフなら送らずに捨てる。オンなら送る", async () => {
  const q = await queue();
  q.queueTaskDone("o:1", "u1_a", "前の仕事", "前の返事");
  expect(q.waiting()).toEqual(["u1_a"]);
  expect(await q.sendQueuedTasks("D:/work")).toEqual([]);
  expect(q.waiting()).toEqual([]);
  choose(true);
  expect(await q.sendQueuedTasks("D:/work")).toEqual([]);
  expect(disk.files.size).toBe(0);
  q.queueTaskDone("o:2", "u2_b", "次の仕事", "次の返事");
  expect(await q.sendQueuedTasks("D:/work")).toEqual([{ id: "u2_b", title: "次の仕事" }]);
  expect([...disk.files.keys()]).toEqual([box + "u2_b.json"]);
  expect(disk.files.get(box + "u2_b.json")).toContain("次の返事");
});

it("前の版が送り待ちに残した題に鍵らしい文字があれば、受け箱にも知らせにも置き換えた題を出す（値は作り物）", async () => {
  const q = await queue();
  choose(true);
  q.queueTaskDone("o:3", "u3_c", "Bearer SYNTHETIC_TEST_VALUE_0001 で呼んで", "呼びました");
  const sent = await q.sendQueuedTasks("D:/work");
  expect(sent).toHaveLength(1);
  expect(sent[0].title).toMatch(/^(入力の内容を伏せた作業|Action with private input)$/);
  expect(disk.files.get(box + "u3_c.json")).not.toContain("SYNTHETIC");
  expect(disk.files.get(box + "u3_c.json")).toContain("呼びました");
});

it("仕上げたゴールのメモも、長さで切る前の全体で確かめてから置く。前の回に置けずに残っていた分も同じ（値は作り物）", async () => {
  const q = await queue();
  const folder = "D:/work/0123abcd";
  const note = JSON.stringify({ summary: `${"あ".repeat(q.DONE_SUMMARY_MAX - 6)}sk-proj-SYNTHETIC0001` });
  const take = () => q.takeDoneNote(folder, "0123abcd", { at: 1_000, size: 0, mark: "", folder }, () => false, "run.log");
  disk.files.set(folder + "/run.log", "");
  disk.files.set(`${folder}/${q.DONE_NOTE_NAME}`, note);
  const first = await take() as { id: string };
  disk.files.set(folder + "/.unicrew-done.taking", "u9_left");
  disk.files.set(folder + "/.unicrew-done.taking-u9_left.json", note);
  expect(await take()).toMatchObject({ id: "u9_left" });
  for (const id of [first.id, "u9_left"]) expect(JSON.parse(disk.files.get(`${box}${id}.json`)!)).toEqual({
    kind: "goal_done", goal_key: "0123abcd", summary: expect.stringMatching(/^(報告の文に、鍵や|This report is hidden)/),
  });
});

it("置き場が分からなくても、オフにしたら捨てる（あとでオンにして置き場が見えても送らない）", async () => {
  const q = await queue();
  q.queueTaskDone("o:1", "u1_a", "前の仕事", "前の返事");
  await q.withdrawTasks(null);
  choose(true);
  expect(await q.sendQueuedTasks("D:/work")).toEqual([]);
  expect(localStorage.getItem("unicrew.run.taskdone.v2")).not.toContain("前の返事");
});

it("オフにしたら、ランナーがまだ拾っていない分も引き取る。ほかの物には触らない", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const q = await queue();
  choose(true);
  q.queueTaskDone("o:1", "u1_a", "仕事", "返事");
  for (const sent of await q.sendQueuedTasks("D:/work")) q.trackDone(sent.id, sent.title, Date.now(), "D:/work");
  disk.files.set(box + "u9_goal.json", '{"kind":"goal_done","goal_key":"0123abcd","summary":"仕上げた"}');
  expect(q.hasPendingDone()).toBe(true);
  choose(false);
  // 読めなかったら、次の回にもう一度
  disk.stuck = true;
  await q.sendQueuedTasks("D:/work");
  expect(disk.files.has(box + "u1_a.json")).toBe(true);
  disk.stuck = false;
  await q.sendQueuedTasks("D:/work");
  expect([...disk.files.keys()]).toEqual([box + "u9_goal.json"]);
  expect(q.hasPendingDone()).toBe(false);
  // 引き取り終えたら、見張りのたびに調べ直さない
  const lists = disk.lists;
  await q.sendQueuedTasks("D:/work");
  expect(disk.lists).toBe(lists);
  // オン→オフを繰り返しても、そのたびに引き取る
  choose(true);
  q.queueTaskDone("o:2", "u2_b", "仕事2", "返事2");
  await q.sendQueuedTasks("D:/work");
  expect(disk.files.has(box + "u2_b.json")).toBe(true);
  choose(false);
  await q.sendQueuedTasks("D:/work");
  expect([...disk.files.keys()]).toEqual([box + "u9_goal.json"]);
});

it.each(["onWrite", "onRename"] as const)("置いている途中（%s）でオフにしたら、その分も残りも置かない", async (moment) => {
  const q = await queue();
  choose(true);
  for (const n of [1, 2, 3]) q.queueTaskDone("o:" + n, "u" + n + "_a", "仕事" + n, "返事" + n);
  let times = 0;
  disk[moment] = () => { if (++times === 2) choose(false); };
  expect(await q.sendQueuedTasks("D:/work")).toEqual([]);
  expect([...disk.files.keys()]).toEqual([box + "u1_a.json"]);
  // 書きかけのうちにオフになった分は、ランナーが読む名前にもしない
  expect(disk.named.filter((name) => name.endsWith(".json"))).toEqual(moment === "onWrite" ? ["u1_a.json"] : ["u1_a.json", "u2_a.json"]);
  await q.sendQueuedTasks("D:/work");
  expect(disk.files.size).toBe(0);
  expect(q.waiting()).toEqual([]);
});

it("設定を読み込む前の画面から呼ばれても、オンの人の分は捨てない", async () => {
  const q = await queue();
  choose(true);
  q.queueTaskDone("o:1", "u1_a", "仕事", "返事");
  await q.withdrawTasks("D:/work");
  expect(q.waiting()).toEqual(["u1_a"]);
  expect(await q.sendQueuedTasks("D:/work")).toHaveLength(1);
});

it("受け箱が見えない間にオフにしても、見えたときに引き取る。前に置いた、番号を忘れた分も引き取る", async () => {
  const q = await queue();
  disk.files.set(box + "u0_old.json", '{"kind":"task_done","title":"古い仕事","summary":"古い返事"}');
  disk.gone = true;
  await q.withdrawTasks("D:/work");
  disk.gone = false;
  expect(disk.files.size).toBe(1);
  // 形の壊れた物があっても止まらない・触らない
  disk.files.set(box + "a_broken.json", "{");
  await q.sendQueuedTasks("D:/work");
  expect([...disk.files.keys()]).toEqual([box + "a_broken.json"]);
});

it("送っている途中にオフにして、すぐオンに戻しても、取り消した分は置かない。新しい分は置く", async () => {
  const q = await queue();
  choose(true);
  for (const n of [1, 2]) q.queueTaskDone("o:" + n, "u" + n + "_a", "仕事" + n, "返事" + n);
  disk.onWrite = () => {
    disk.onWrite = () => {};
    choose(false);
    void q.withdrawTasks(null);
    choose(true);
  };
  await q.sendQueuedTasks("D:/work");
  expect(disk.files.size).toBe(0);
  q.queueTaskDone("o:3", "u3_a", "仕事3", "返事3");
  await q.sendQueuedTasks("D:/work");
  expect([...disk.files.keys()]).toEqual([box + "u3_a.json"]);
  // 送った後・取り消した後は、題も返事も残さない
  expect(localStorage.getItem("unicrew.run.taskdone.v2")).not.toMatch(/仕事|返事/);
});

it("ゴミ箱へ動かせない PC でも、ランナーが読む名前と中身は残さない", async () => {
  const tauri = await import("@/lib/tauri");
  const trash = vi.spyOn(tauri, "fsDelete").mockRejectedValue(new Error("許可がありません"));
  const q = await queue();
  choose(true);
  q.queueTaskDone("o:1", "u1_a", "仕事", "返事");
  await q.sendQueuedTasks("D:/work");
  choose(false);
  await q.sendQueuedTasks("D:/work");
  expect([...disk.files]).toEqual([[box + "u1_a.part", ""]]);
  trash.mockRestore();
});
