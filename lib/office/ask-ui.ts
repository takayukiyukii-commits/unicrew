/**
 * 画面と確認・質問の正本（run.asks）をつなぐ、画面を持たない部品（2026-12-23）。
 *
 * - 入力欄の文を「表示している質問への答え」として渡すときの質問の番号（shownQuestionId）。
 *   画面が表示していた番号を添えて渡し、取りまとめ役へ渡すかはエンジンが番号と仕事の版で決める（answerFate）。
 *   番号を添えないと、仕事が2件以上ある会話では答えが新しい指示として扱われる。
 * - 確認への OK・差し戻しに添える確認の番号（shownApprovalId）。
 * - どの AI にも渡していない記録（届いたか分からない答え・宛先が決まらない確認と質問・閉じた質問）の一覧（askRecords）。
 *   送り直せるのは「届いたか分からない」答えで、宛先の仕事が続いているものだけ。送り直しは利用者がボタンを押したときだけ。
 */
import { agentName } from "./agents";
import { askLive } from "./asks";
import { BOSS_PREFIX } from "./engine";
import { shareable } from "./shareable";
import type { Office, OfficeAsk, OfficeRun } from "./types";

/** 画面が表示している質問の番号（入力欄の文をこの質問への答えとして渡す）。無ければ undefined。 */
export function shownQuestionId(run: OfficeRun | null | undefined): string | undefined {
  return run?.asks?.find((a) => a.state === "shown" && a.kind === "question")?.id;
}

/** 入力欄の文を渡す先（画面の部品から runner へ）。ask＝画面が表示していた質問の番号（無ければ新しい指示）。 */
export interface BoxSend<P> {
  inModel(text: string, pick: P, ask: string | undefined): boolean;
  answer(text: string, ask: string): boolean;
  instruction(text: string): void;
}

/**
 * 入力欄の文を渡す。質問を表示していれば、その番号を添えて答えとして渡す（渡すかは、エンジンが番号と仕事の版で決める）。
 * 番号を添えないと、仕事が2件以上ある会話では答えが新しい指示として扱われる。
 * seen＝画面が描いていた会話、latest＝送る時点の最新の会話。表示していた質問と最新の質問が違えば送らない（questionMoved）：
 * 画面に出る前の質問に、別のつもりの文を答えとして渡さない（番号の無い会話では、番号の無い文が最新の質問の答えになる）。
 */
export function sendFromBox<P>(seen: OfficeRun, latest: OfficeRun, text: string, pick: P | null | undefined, to: BoxSend<P>): true | "modelChanged" | "answerNotTaken" | "questionMoved" {
  const ask = shownQuestionId(latest);
  if (ask !== shownQuestionId(seen)) return "questionMoved";
  if (pick) return to.inModel(text, pick, ask) || "modelChanged";
  if (ask) return to.answer(text, ask) || "answerNotTaken";
  to.instruction(text);
  return true;
}

/** 添付して取りまとめ役へ送るときに添える質問の番号（担当あての添付には付けない）。 */
export function attachAskId(run: OfficeRun, toLead: boolean): string | undefined {
  return toLead ? shownQuestionId(run) : undefined;
}

/**
 * 入力欄の文を書き始めたときに表示していた質問（無ければ null。書き始めを覚えていなければ undefined）と、送るときに表示している質問が違うか。
 * 違えば、その文は別の質問（または新しい指示）のつもりで書いたものかもしれないので、1回だけ送らずに確かめてもらう。
 */
export function questionChanged(wrote: string | null | undefined, shown: string | undefined): boolean {
  return wrote !== undefined && wrote !== (shown ?? null);
}

/** 画面が表示している確認の番号（OK・差し戻しに添える）。表示している確認が正本に無ければ undefined。 */
export function shownApprovalId(run: OfficeRun | null | undefined): string | undefined {
  const ap = run?.approval;
  if (!ap) return undefined;
  return run.asks?.some((a) => a.id === ap.id && a.state === "shown" && a.kind === "approval") ? ap.id : undefined;
}

export type AskRecordState = "unknown" | "unassigned" | "closed";

export interface AskRecordView {
  id: string;
  state: AskRecordState;
  kind: OfficeAsk["kind"];
  /** 書いた AI の名前 */
  name: string;
  /** 確認の題・質問の文（伏せるときは undefined） */
  text?: string;
  /** 利用者の答え（届いたか分からない答えだけ。伏せるときは undefined） */
  answer?: string;
  /** 送り直せる（届いたか分からない答えで、宛先の仕事が続いている） */
  canResend: boolean;
  /** 画面に添える説明の種類（送り直せないときは、その理由） */
  note: "unknown" | "unknownGone" | "unknownTriage" | "unknownNoAnswer" | "unassigned" | "closed";
  at: number;
}

const RECORDS = new Set<OfficeAsk["state"]>(["unknown", "unassigned", "closed"]);

/** 見せてよい文か（鍵らしい文字を含む・長すぎる文は伏せる） */
function visible(text: string | undefined): string | undefined {
  const value = text?.trim();
  return value && shareable(value, 4000) ? value : undefined;
}

/** どの AI にも渡していない確認・質問の記録（新しいものが先）。 */
export function askRecords(run: OfficeRun | null | undefined, office: Office | null | undefined): AskRecordView[] {
  if (!run || !office) return [];
  return (run.asks ?? []).filter((a) => RECORDS.has(a.state)).map((a): AskRecordView => {
    const state = a.state as AskRecordState;
    const raw = a.answer?.startsWith(BOSS_PREFIX) ? a.answer.slice(BOSS_PREFIX.length) : a.answer;
    const canResend = state === "unknown" && a.route === "job" && !!a.answer && askLive(run, a);
    const note: AskRecordView["note"] = state !== "unknown" ? state : canResend ? "unknown"
      : a.route === "triage" ? "unknownTriage" : !a.answer ? "unknownNoAnswer" : "unknownGone";
    return {
      id: a.id,
      state,
      kind: a.kind,
      name: agentName(office, office.staff.find((s) => s.id === a.staffId)),
      text: visible(a.text),
      answer: state === "unknown" ? visible(raw) : undefined,
      canResend,
      note,
      at: a.at,
    };
  }).sort((x, y) => y.at - x.at);
}
