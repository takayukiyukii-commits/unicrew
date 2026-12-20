/**
 * run-done.ts の受け渡しを、実際のファイルで行う（Tauri の関数を使う側）。
 * - placeDone：受け箱（<作業の置き場>/.run-control/_done）に、書き切ってから <番号>.json として置く
 * - takeDoneNote：「この仕事に入る」で仕上げたゴールの作業フォルダから AI のメモを拾い、A として置く
 * - readDoneResults：ランナーの結果の記録（_done.log）を読む
 */
import { fileTail, fsDelete, fsRename, listDirectory, pathExists, writeTextFile } from "@/lib/tauri";
import { newControlId, runLogView } from "./run-view";
import { acceptDoneNote, DONE_DIR_NAME, DONE_HOWTO_NAME, DONE_LOG_NAME, DONE_NOTE_NAME, dropWaitingTasks, doneDir, doneHowto, donePath, doneResults, doneTitle, forgetDone, goalDoneBody, loadTaskQueue, markTaskSent, parseDoneNote, recordsDoneWork, runBaseOf, runStartedSince, taskDoneBody, type DoneResult, type Entered } from "./run-done";
import { RUN_ENTER_MAX_BYTES } from "./run-resume";

/**
 * 受け箱に置く。置けたら番号、置けなければ null（ランナーが 0.8.4 より古い・置き場が無い 等）。
 * id を渡すとその番号で置く（同じ物を置き直すとき＝ランナーは同じ番号を1回だけ書く）
 * allowed＝書いている間に取り消されたら false になる。置いた直後に取り消されていたら、引き取る
 */
export async function placeDone(runBase: string, body: string, givenId?: string, allowed = () => true): Promise<string | null> {
  const dir = doneDir(runBase);
  if (!dir) return null;
  // 🚨 受け箱（_done）はランナーが作る＝これを読むランナーがいる印。UNICREW からは作らない
  //    （読むランナーがいないのに置くと、誰にも拾われず「書き込みます」が空振りする）
  if (!(await doneReady(runBase))) return null;
  const id = givenId ?? newControlId();
  const path = donePath(runBase, id);
  if (!path) return null;
  try {
    // 同じ番号がまだ拾われずに残っていれば、それでよい（書き直さない）
    if (await pathExists(path)) return id;
    // 書き切ってから名前を付け替える（書きかけをランナーに読ませない）
    if (!allowed()) return null;
    await writeTextFile(`${dir}/${id}.part`, body);
    if (allowed()) await fsRename(`${dir}/${id}.part`, `${id}.json`);
    if (allowed()) return id;
    await takeBack(dir, id);
    return null;
  } catch {
    return null;
  }
}

/** 受け箱を読むランナーがいるか（ランナーが _done を作っているか） */
export async function doneReady(runBase: string): Promise<boolean> {
  const dir = doneDir(runBase);
  return !!dir && (await pathExists(dir));
}

/**
 * 「この仕事に入る」の直前：作業フォルダに終わり方の指示を置く（置けなくても入れる。そのときは A が送られないだけ）。
 * 受け箱を読むランナーがいなければ置かない（AI に「書き込みます」と言わせない）
 */
export async function writeDoneHowto(goalFolder: string, key: string): Promise<boolean> {
  const base = runBaseOf(goalFolder.replace(/[\\/]+$/, ""), key);
  if (!base || !(await doneReady(base))) return false;
  try {
    await writeTextFile(`${goalFolder.replace(/[\\/]+$/, "")}/${DONE_HOWTO_NAME}`, doneHowto());
    return true;
  } catch {
    return false;
  }
}

/** 取ったメモ：番号を名前に入れる（番号と中身がばらばらにならない） */
const takingName = (id: string) => `.unicrew-done.taking-${id}.json`;
/**
 * いま取っているメモの番号（取る前に書く）。🚨 フォルダの一覧（list_directory）は「.」で始まる名前を返さないので、
 * 取ったメモはこの決まった名前のファイルから辿る
 */
const TAKING_ID_NAME = ".unicrew-done.taking";
const ID_RE = /^u[a-z0-9_]{1,64}$/;

/**
 * 仕上げたゴールの AI のメモを拾って、A（そのゴールを完了に）として置く。
 * 送った（置けた）ら番号。メモが無い・まだ受けられない・置けないときは null。形が違えば format、入った後に依頼が始まっていれば stale。
 * 🚨 先に番号を決めて書き残し、メモをその番号の名前に変えて「取った」ことにする（窓が2つでも2回置かない・途中で落ちても同じ番号で置き直す）。
 * 送ったメモは名前を変えて残す（何を送ったか後で見られる）。
 */
export async function takeDoneNote(goalFolder: string, key: string, entered: Entered | undefined, runOpen: (log: string) => boolean | null, logName: string): Promise<{ id: string; title: string | null } | { error: "format" } | { error: "stale" } | null> {
  const folder = goalFolder.replace(/[\\/]+$/, "");
  const notePath = `${folder}/${DONE_NOTE_NAME}`;
  const idPath = `${folder}/${TAKING_ID_NAME}`;
  const base = runBaseOf(folder, key);
  if (!base) return null;
  const logGot = await fileTail(`${folder}/${logName}`, RUN_ENTER_MAX_BYTES);
  const log = logGot?.text ?? "";
  const titleOf = () => runLogView(log.slice(-64 * 1024)).title;

  // 前の回に取ったまま終わっていない物（置く前に落ちた・置けなかった）：書き残した番号で置き直す
  if (await pathExists(idPath)) {
    const id = ((await fileTail(idPath, 256, true))?.text ?? "").trim();
    const takenPath = `${folder}/${takingName(id)}`;
    if (ID_RE.test(id) && (await pathExists(takenPath))) {
      const taken = await fileTail(takenPath, 16 * 1024, true);
      const parsed = taken ? parseDoneNote(taken.text) : null;
      const body = parsed ? goalDoneBody(key, parsed.summary) : null;
      if (!body) {
        await fsRename(takenPath, `.unicrew-done.unreadable-${Date.now()}.json`).catch(() => {});
        await dropIdFile(idPath, id);
        return { error: "format" };
      }
      if (!(await doneReady(base)) || !(await placeDone(base, body, id))) return null;
      await fsRename(takenPath, `.unicrew-done.sent-${id}.json`).catch(() => {});
      await dropIdFile(idPath, id);
      return { id, title: titleOf() };
    }
    // 番号だけ残っている（メモの名前を変える前に止まった・送り終えた後に消せなかった）＝この番号はもう使わない
    await dropIdFile(idPath, id);
  }

  if (!(await pathExists(notePath))) return null;
  const note = await fileTail(notePath, 16 * 1024, true);
  if (!note || !logGot || !entered) return null;
  // 入った後に RUNner の依頼が始まった（確かめられないときも）＝人のいない依頼のメモかもしれない。送らない
  if (runStartedSince(log, logGot.size, entered)) return { error: "stale" };
  if (!acceptDoneNote(entered.at, note.modified_ms, runOpen(log))) return null;
  const parsed = parseDoneNote(note.text);
  const body = parsed ? goalDoneBody(key, parsed.summary) : null;
  if (!body) {
    // 形が違う：送らずに名前を変えて残す（毎回拾い直して知らせ続けない）
    await fsRename(notePath, `.unicrew-done.unreadable-${Date.now()}.json`).catch(() => {});
    return { error: "format" };
  }
  if (!(await doneReady(base))) return null;
  const id = newControlId();
  // ほかの窓が取っている途中なら、今回は触らない（番号ファイルを上書きしない）
  if (await pathExists(idPath)) return null;
  try {
    await writeTextFile(idPath, id);
  } catch {
    return null;
  }
  try {
    await fsRename(notePath, takingName(id));
  } catch {
    await dropIdFile(idPath, id);
    return null; // ほかの窓が先に取った・消された
  }
  if (!(await placeDone(base, body, id))) return null; // 取ったまま残す＝次の回に同じ番号で置き直す
  await fsRename(`${folder}/${takingName(id)}`, `.unicrew-done.sent-${id}.json`).catch(() => {});
  await dropIdFile(idPath, id);
  return { id, title: titleOf() };
}

/** 番号ファイルを消す。中身が自分の番号のときだけ（ほかの窓が書いた番号を消さない） */
async function dropIdFile(idPath: string, id: string): Promise<void> {
  const cur = ((await fileTail(idPath, 256, true))?.text ?? "").trim();
  if (cur === id) await fsDelete(idPath).catch(() => {});
}

/** 受け箱から引き取る。先にランナーが読まない名前へ変えて中身を空にする（ゴミ箱へ動かせない PC でも、送られず文も残らない） */
async function takeBack(dir: string, id: string): Promise<void> {
  const [json, part] = [`${dir}/${id}.json`, `${dir}/${id}.part`];
  if (await pathExists(json)) await fsRename(json, `${id}.part`);
  if (!(await pathExists(part))) return;
  await writeTextFile(part, "");
  await fsDelete(part).catch(() => {});
}

/** オフにしてから引き取り終えた置き場（毎回は調べない） */
let withdrawnFrom: string | null = null;

/**
 * 設定をオフにしたとき：送り待ちを捨て、ランナーがまだ拾っていない分も受け箱から引き取る。
 * 引き取るのは「チャットで終えた仕事」（task_done）だけ。「この仕事に入る」の終わりのメモには触らない。
 * いつ置いた物でも取り消せるように、覚えている番号でなく、ファイルの中身で見分ける
 */
export async function withdrawTasks(runBase: string | null, now = Date.now()): Promise<void> {
  if (recordsDoneWork()) return;
  dropWaitingTasks(now);
  const dir = runBase && runBase !== withdrawnFrom ? doneDir(runBase) : null;
  try {
    // 受け箱が見えない間は、引き取り終えたことにしない
    if (!dir || !(await pathExists(dir))) return;
    let left = false;
    for (const { name } of await listDirectory(dir)) {
      if (!name.endsWith(".json")) continue;
      const path = `${dir}/${name}`;
      const id = name.slice(0, -5);
      const body = (await fileTail(path, 16 * 1024, true))?.text;
      // 読めない物が1つあっても、ほかは引き取る。ちょうどランナーが拾って無くなっていたら、そのままでよい
      if (body === undefined) left ||= await pathExists(path);
      else if (/^\s*\{\s*"kind"\s*:\s*"task_done"/.test(body)) {
        await takeBack(dir, id);
        forgetDone(id);
      }
    }
    if (!left) withdrawnFrom = runBase;
  } catch (error) {
    // 次の見張りで、もう一度引き取る
    console.warn("RUNner の受け箱から引き取れませんでした", error);
  }
}

/**
 * B の送り待ちを置く（置き場が分かっていて、受け箱を読むランナーがいるときだけ）。置けた物を返す。
 * 番号は足したときに決めた物を使う（同じ仕事を何度置き直しても同じ番号）
 * 設定（recordDoneWork）がオフなら置かずに、送り待ちを捨てる。途中でオフにした分からも置かない
 */
export async function sendQueuedTasks(runBase: string, now = Date.now()): Promise<{ id: string; title: string }[]> {
  if (!recordsDoneWork()) {
    await withdrawTasks(runBase, now);
    return [];
  }
  withdrawnFrom = null;
  const out: { id: string; title: string }[] = [];
  const waiting = loadTaskQueue(now).filter((x) => !x.sent);
  if (waiting.length === 0 || !(await doneReady(runBase))) return out;
  for (const x of waiting) {
    const body = taskDoneBody(x.title, x.summary, x.at);
    if (!body) {
      markTaskSent(x.key, now);
      continue;
    }
    // 途中でオフにして戻したときも、取り消した分（送り待ちから消えた分）は置かない
    const allowed = () => recordsDoneWork() && loadTaskQueue(now).some((w) => w.key === x.key && !w.sent);
    const id = await placeDone(runBase, body, x.id, allowed);
    if (!id) break; // 一時的に書けない：次の回にまとめて送り直す
    markTaskSent(x.key, now);
    out.push({ id, title: doneTitle(x.title) }); // 知らせにも、受け箱に置いた題を出す
  }
  // 途中で取り消したら、置いた分も引き取っている。結果を待たない
  return recordsDoneWork() ? out : [];
}

/** ランナーの結果の記録を読む（無ければ空） */
export async function readDoneResults(runBase: string): Promise<Record<string, DoneResult>> {
  const dir = doneDir(runBase);
  if (!dir) return {};
  const control = dir.slice(0, -(DONE_DIR_NAME.length + 1));
  const got = await fileTail(`${control}/${DONE_LOG_NAME}`, 256 * 1024);
  return got ? doneResults(got.text) : {};
}
