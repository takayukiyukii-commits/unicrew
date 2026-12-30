import { shownQuestionId } from "./ask-ui";
import { askLive, shownAsk } from "./asks";
import { canTakeInstruction } from "./engine";
import { ordinaryQuestion } from "./ordinary-question";
import { needsFileCheck, working } from "./projects";
import type { Office, OfficeRun } from "./types";

/**
 * 本人が、PC で許可した自分の端末から送った一通。指示・表示中の質問への答え（askId）・確認への返事。
 * 画面で開いていない会話にも、画面の入力欄と同じように渡す。
 */
export type OwnerInput =
  | { t: "boss"; text: string; askId?: string; at: number }
  | { t: "approve"; approvalId: string; ok: boolean; comment: string; at: number };

/** いま本人の返事を待っている質問の番号。仕事に番号の無い会話では、最後に残った質問の行の番号。 */
export const askedId = (office: Office, run: OfficeRun) => shownQuestionId(run) ?? ordinaryQuestion(office, run)?.id;

/**
 * 端末に渡す、答えを待っている質問の印。出している間に本人が仕事を止めるたびに変わる。
 * 止める前の画面で書いた答え・預かっていた答えが届いても、止めた仕事を始め直さない。
 */
export function askedMark(office: Office, run: OfficeRun) {
  const id = askedId(office, run), stopped = id && run.asks?.find((ask) => ask.id === id)?.stopped;
  return stopped ? id + ":stopped:" + stopped : id;
}

/** 本人の返事を待っている確認の番号。確かめてほしい仕事が止まっていれば、返事を渡す先が無いので、待っていない。 */
export function approvalId(run: OfficeRun) {
  const shown = shownAsk(run);
  return shown?.kind === "approval" && !askLive(run, shown) ? undefined : run.approval?.id;
}

/**
 * 画面にも裏にも出ていない会話が、この一通を受け取れるか。
 * 動いている仕事・許可の返事待ちがある記録は、別の窓が動かしている途中なので受け取らない。
 */
export function ownerReady(office: Office, run: OfficeRun, input: Pick<OwnerInput, "t"> & { askId?: string; approvalId?: string }): boolean {
  if (run.officeId !== office.id || run.deviceMove || needsFileCheck(run) || working(run) || !!run.pending?.length ||
      Object.values(run.staff).some((member) => member.status === "working") || (!!run.limitWait && !run.limitWait.claimedAt) ||
      ["running", "waiting"].includes(run.routineResults?.[0]?.state ?? "") || !canTakeInstruction(run, office)) return false;
  const approval = approvalId(run);
  if (input.t === "approve") return !!approval && approval === input.approvalId;
  return !approval && askedId(office, run) === input.askId;
}
