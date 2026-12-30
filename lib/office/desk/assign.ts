import type { Locale } from "../../i18n";
import type { AppSettings } from "../../types";
import { sameConversations } from "../../worktree-cleanup";
import { saveConversationModel } from "../conversation-model";
import { leadOf, reconcileRun } from "../engine";
import type { StartAgent } from "../new-chat";
import { canSeparate } from "../projects";
import { switchProvider } from "../provider-switch";
import { markPrivateQuotes } from "../shareable";
import { loadOffices, openOwnerRun, saveOffices } from "../store";
import type { Office, OfficeRun } from "../types";

/** 取りまとめ役の AI を替えられるか。仕事・確認・預かった指示・利用上限の待ちが1つでも残っている間は替えない（PC の画面と同じ）。 */
export const canAssign = (run: OfficeRun) => canSeparate(run) && (!run.limitWait || !!run.limitWait.claimedAt) &&
  !["running", "waiting"].includes(run.routineResults?.[0]?.state ?? "");

/**
 * 画面に出していない会話の、取りまとめ役の AI・モデル・強さを替える。保存し終えた一覧を返す。
 * AI ごとに別の続き番号を持つので、会社を替えるときは会話の記録も一緒に書く。どちらかを書けなければ、両方とも元のまま。
 */
export function assignClosed(office: Office, saved: string | null, list: Office[], settings: AppSettings, { provider, choice }: StartAgent, locale: Locale): Office[] | undefined {
  const lead = leadOf(office), record = openOwnerRun(office, saved, locale, canAssign);
  if (!lead || !record) return;
  if (provider === lead.provider)
    return choice && saveConversationModel(office, record.run, list, settings, choice, lead.id, record.current)?.revised;
  const next = switchProvider(office, lead, provider, undefined, settings, choice && { choice, keep: true })?.next;
  if (!next || !sameConversations(loadOffices(), list)) return;
  const revised = list.map((item) => item.id === office.id ? next : item);
  // まだ何も話していない会話には、書き替える記録が無い
  if (saved !== null && !record.save(reconcileRun(markPrivateQuotes(office, record.run), next, { locale, previous: office }))) return;
  if (saveOffices(revised)) return revised;
  if (saved !== null) record.rollback();
}
