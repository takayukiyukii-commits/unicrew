/**
 * run-done.ts の受け渡しを、実際のファイルで行う（Tauri の関数を使う側）。
 * - placeDone：受け箱（<作業の置き場>/.run-control/_done）に、書き切ってから <番号>.json として置く
 * - takeDoneNote：「この仕事に入る」で仕上げたゴールの作業フォルダから AI のメモを拾い、A として置く
 * - readDoneResults：ランナーの結果の記録（_done.log）を読む
 */
import { fileTail, fsDelete, fsRename, pathExists, writeTextFile } from "@/lib/tauri";
import { newControlId, runLogView } from "./run-view";
import { acceptDoneNote, DONE_DIR_NAME, DONE_HOWTO_NAME, DONE_LOG_NAME, DONE_NOTE_NAME, doneDir, doneHowto, donePath, doneResults, goalDoneBody, loadTaskQueue, markTaskSent, parseDoneNote, runBaseOf, runStartedSince, taskDoneBody, type DoneResult, type Entered } from "./run-done";
import { RUN_ENTER_MAX_BYTES } from "./run-resume";

/**
 * 受け箱に置く。置けたら番号、置けなければ null（ランナーが 0.8.4 より古い・置き場が無い 等）。
 * id を渡すとその番号で置く（同じ物を置き直すとき＝ランナーは同じ番号を1回だけ書く）
 */
export async function placeDone(runBase: string, body: string, givenId?: string): Promise<string | null> {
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
    await writeTextFile(`${dir}/${id}.part`, body);
    await fsRename(`${dir}/${id}.part`, `${id}.json`);
    return id;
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

/**
 * B の送り待ちを置く（置き場が分かっていて、受け箱を読むランナーがいるときだけ）。置けた物を返す。
 * 番号は足したときに決めた物を使う（同じ仕事を何度置き直しても同じ番号）
 */
export async function sendQueuedTasks(runBase: string, now = Date.now()): Promise<{ id: string; title: string }[]> {
  const out: { id: string; title: string }[] = [];
  const waiting = loadTaskQueue(now).filter((x) => !x.sent);
  if (waiting.length === 0 || !(await doneReady(runBase))) return out;
  for (const x of waiting) {
    const body = taskDoneBody(x.title, x.summary, x.at);
    if (!body) {
      markTaskSent(x.key, now);
      continue;
    }
    const id = await placeDone(runBase, body, x.id);
    if (!id) break; // 一時的に書けない：次の回にまとめて送り直す
    markTaskSent(x.key, now);
    out.push({ id, title: x.title });
  }
  return out;
}

/** ランナーの結果の記録を読む（無ければ空） */
export async function readDoneResults(runBase: string): Promise<Record<string, DoneResult>> {
  const dir = doneDir(runBase);
  if (!dir) return {};
  const control = dir.slice(0, -(DONE_DIR_NAME.length + 1));
  const got = await fileTail(`${control}/${DONE_LOG_NAME}`, 256 * 1024);
  return got ? doneResults(got.text) : {};
}
