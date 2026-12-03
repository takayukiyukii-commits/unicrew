/**
 * run-done.ts の受け渡しを、実際のファイルで行う（Tauri の関数を使う側）。
 * - placeDone：受け箱（<作業の置き場>/.run-control/_done）に、書き切ってから <番号>.json として置く
 * - takeDoneNote：「この仕事に入る」で仕上げたゴールの作業フォルダから AI のメモを拾い、A として置く
 * - readDoneResults：ランナーの結果の記録（_done.log）を読む
 */
import { fileTail, fsRename, pathExists, writeTextFile } from "@/lib/tauri";
import { newControlId, runLogView } from "./run-view";
import { acceptDoneNote, DONE_DIR_NAME, DONE_HOWTO_NAME, DONE_LOG_NAME, DONE_NOTE_NAME, doneDir, doneHowto, donePath, doneResults, goalDoneBody, lastRunStartMs, loadTaskQueue, markTaskSent, parseDoneNote, runBaseOf, taskDoneBody, type DoneResult } from "./run-done";
import { RUN_ENTER_MAX_BYTES } from "./run-resume";

/** 受け箱に置く。置けたら番号、置けなければ null（ランナーが 0.8.4 より古い・置き場が無い 等） */
export async function placeDone(runBase: string, body: string): Promise<string | null> {
  const dir = doneDir(runBase);
  if (!dir) return null;
  // 🚨 受け箱（_done）はランナーが作る＝これを読むランナーがいる印。UNICREW からは作らない
  //    （読むランナーがいないのに置くと、誰にも拾われず「書き込みます」が空振りする）
  if (!(await doneReady(runBase))) return null;
  const id = newControlId();
  const path = donePath(runBase, id);
  if (!path) return null;
  try {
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

/**
 * 仕上げたゴールの AI のメモを拾って、A（そのゴールを完了に）として置く。
 * 送った（置けた）ら番号。メモが無い・まだ受けられない・形が違う・置けないときは null。
 * 🚨 置く前にメモの名前を変えて「取った」ことにする（窓が2つあっても、同じメモで2回置かない）。置けなければ名前を戻す。
 * 送ったメモは名前を変えて残す（何を送ったか後で見られる）。
 */
export async function takeDoneNote(goalFolder: string, key: string, enteredAt: number | undefined, runOpen: (log: string) => boolean | null, logName: string): Promise<{ id: string; title: string | null } | { error: "format" } | { error: "stale" } | null> {
  const folder = goalFolder.replace(/[\\/]+$/, "");
  const notePath = `${folder}/${DONE_NOTE_NAME}`;
  if (!(await pathExists(notePath))) return null;
  const note = await fileTail(notePath, 16 * 1024, true);
  if (!note) return null;
  // 入った後に始まった依頼があるかを見るので、記録は広めに読む
  const log = (await fileTail(`${folder}/${logName}`, RUN_ENTER_MAX_BYTES))?.text ?? "";
  const lastStart = lastRunStartMs(log);
  if (enteredAt && lastStart !== null && lastStart >= enteredAt) return { error: "stale" };
  if (!acceptDoneNote(enteredAt, note.modified_ms, runOpen(log), lastStart)) return null;
  const parsed = parseDoneNote(note.text);
  const base = runBaseOf(folder, key);
  const body = parsed ? goalDoneBody(key, parsed.summary) : null;
  if (!base || !body) {
    // 形が違う：送らずに名前を変えて残す（毎回拾い直して知らせ続けない）
    await fsRename(notePath, `.unicrew-done.unreadable-${Date.now()}.json`).catch(() => {});
    return { error: "format" };
  }
  if (!(await doneReady(base))) return null;
  const takenName = `.unicrew-done.taking-${Date.now()}.json`;
  try {
    await fsRename(notePath, takenName);
  } catch {
    return null; // ほかの窓が先に取った・消された
  }
  const takenPath = `${folder}/${takenName}`;
  const id = await placeDone(base, body);
  if (!id) {
    await fsRename(takenPath, DONE_NOTE_NAME).catch(() => {});
    return null;
  }
  await fsRename(takenPath, `.unicrew-done.sent-${id}.json`).catch(() => {});
  return { id, title: runLogView(log.slice(-64 * 1024)).title };
}

/** B の送り待ちを置く（置き場が分かっていて、受け箱を読むランナーがいるときだけ）。置けた物を返す */
export async function sendQueuedTasks(runBase: string, now = Date.now()): Promise<{ id: string; title: string }[]> {
  const out: { id: string; title: string }[] = [];
  const waiting = loadTaskQueue(now).filter((x) => !x.sent);
  if (waiting.length === 0 || !(await doneReady(runBase))) return out;
  for (const x of waiting) {
    const body = taskDoneBody(x.title, x.summary, x.at);
    if (!body) {
      markTaskSent(x.key, "skipped", now);
      continue;
    }
    const id = await placeDone(runBase, body);
    if (!id) break; // 一時的に書けない：次の回にまとめて送り直す
    markTaskSent(x.key, id, now);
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
