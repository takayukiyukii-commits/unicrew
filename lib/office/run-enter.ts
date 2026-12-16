/**
 * 「この仕事に入る」：RUNner の記録から会話の番号を読み、その作業フォルダで同じ会話の続きをターミナルに開く。
 * 会話の一覧（CrewList）と、RUNner の画面（RunPane）の両方から同じ確かめ方で使う。
 */
import { fileTail } from "@/lib/tauri";
import { enterMark, markEntered } from "./run-done";
import { writeDoneHowto } from "./run-done-io";
import { RUN_LOG_NAME, RUN_TAIL_BYTES } from "./run-link";
import { isGoalKey, requestResumePane, resumeCommand, RUN_ENTER_MAX_BYTES, sessionFromRunLog } from "./run-resume";
import { latestRunOpen } from "./run-view";

/** ok＝開いた／busy＝AI が作業中／noSession＝続きを開ける番号が無い／notReady＝ターミナルが受け取れない／noFolder＝フォルダを読めない */
export type EnterResult = "ok" | "busy" | "noSession" | "notReady" | "noFolder";

export async function enterRunFolder(folder: string | undefined, key: string): Promise<EnterResult> {
  if (!folder || !isGoalKey(key)) return "noFolder";
  const log = `${folder}/${RUN_LOG_NAME}`;
  try {
    // 末尾に無ければ（Codex は会話の番号が最初の方にしか出ない）、もっと前まで読む
    const tailGot = await fileTail(log, RUN_TAIL_BYTES);
    const tail = tailGot?.text ?? "";
    let wide: string | null = null;
    const readWide = async () => (wide ??= (await fileTail(log, RUN_ENTER_MAX_BYTES))?.text ?? "");
    // 🚨 画面の表示だけを頼りにしない：入る直前に記録で「いちばん新しい依頼が終わっているか」を確かめる（動いている会話に入らない）
    if (latestRunOpen(tail) ?? latestRunOpen(await readWide())) return "busy";
    const found = sessionFromRunLog(tail) ?? sessionFromRunLog(await readWide());
    if (!found) return "noSession";
    // 終わったら RUNner に終了を書き込むための指示を作業フォルダに置き、会話に渡す（置けなければ指示なしで開く）
    const howto = await writeDoneHowto(folder, key);
    const command = resumeCommand(found, howto);
    if (!command) return "noSession";
    if (!requestResumePane({ cwd: folder, command, label: key })) return "notReady";
    // 入ったときの記録の大きさを覚える（この後ろに依頼が始まったら、メモは送らない）
    if (howto && tailGot) markEntered(key, enterMark(tailGot.text, tailGot.size), folder);
    return "ok";
  } catch {
    return "noFolder";
  }
}
