import type { Locale } from "../i18n";
import { ifConversationClosed, withRoutineTurn } from "../routine-delivery";
import { sameConversations } from "../worktree-cleanup";
import { officeT } from "./i18n";
import { allOlder } from "./older-rows";
import { hasPendingStop } from "./session-stop";
import { canQuoteLine, shareable } from "./shareable";
import { adjacentConversations, quoteIntoDraft } from "./side-history";
import { loadOffices, openReviewedRun, savedConversation } from "./store";
import type { BossMessage, Office, OfficeRun } from "./types";

// 元の会話から写した行をもう一度戻さない。途中の返事、添付、道具、個別相談も対象外。
export function transferReplies(office: Office, run?: OfficeRun | null, returning = false) {
  if (!run || run.officeId !== office.id || run.deviceMove || run.importedChat) return [];
  const lead = office.staff.find(s => s.lead);
  const start = returning ? run.log.findIndex(row => row.kind === "system" && row.id === office.id + ".origin") : -1;
  return run.log.slice(start + 1).filter(row => !!lead && row.staffId === lead.id && row.kind === "lead" &&
    !row.workOnly && !row.stopped && !row.publication && !row.manualAttachment && canQuoteLine(office,row) &&
    Number.isSafeInteger(row.at) && !!row.id && run.log.filter(m => m.id === row.id).length === 1);
}

export function sameReply(office: Office, run: OfficeRun | null | undefined, selected: BossMessage, returning = false) {
  return transferReplies(office, run, returning).some(row => row.id === selected.id && row.at === selected.at &&
    row.text === selected.text && row.staffId === selected.staffId);
}

export function returnTarget(source: Office, members: Office[]) {
  return adjacentConversations(source, members).find(pair => pair.origin)?.other;
}

/** 受け取り側の本文・権限・入力中の文・AI接続は変更せず、本人用の引用を1件だけ保存する。 */
export function prepareReturn(source: Office, run: OfficeRun, target: Office, selected: BossMessage, locale: Locale) {
  const draft = quoteIntoDraft("", selected.text);
  if (!draft || !sameReply(source, run, selected, true) || !shareable(source.name, 240) ||
      !shareable(target.name, 240) || !shareable(target.workspace, 2048)) return;
  const raw = savedConversation(target);
  if (raw === undefined) return;
  const returned = (row: BossMessage) => row.mergedReply?.from === source.id &&
    row.mergedReply.createdAt === source.createdAt && row.mergedReply.message === selected.id;
  const open = () => {
    const list = loadOffices();
    const sourceRows = list.filter(x => x.id === source.id);
    const back = returnTarget(source, list);
    if (sourceRows.length !== 1 || !sameConversations(sourceRows, [source]) || !back ||
        !sameConversations([back], [target]) || hasPendingStop(target.id) || hasPendingStop(source.id)) return;
    const record = openReviewedRun(target, raw, locale);
    return record && !record.run.log.some(returned) ? record : undefined;
  };
  if (!open()) return;
  const text = officeT("pair.received", locale, { name: source.name });
  const review = officeT("pair.confirmReturn", locale, {
    source:source.name, target:target.name, folder:target.workspace, draft,
  });
  return {
    review,
    commit: (eligible: () => boolean) => withRoutineTurn(async opened => {
      if (!opened || opened.filter(id => id === source.id).length !== 1 || opened.includes(target.id) || !eligible()) return false;
      // 長い会話では、前に戻した分が本体から離れている。読めないときは、二重にならないと確かめられないので足さない。
      const now = open();
      const old = now && await allOlder(target.id, now.run.log[0]).catch(() => undefined);
      if (!old || old.some(returned)) return false;
      let saved = false;
      await ifConversationClosed(target.id, () => {
        const record = open();
        if (!record || !eligible()) return;
        const entry: BossMessage = { kind:"system", id:crypto.randomUUID(), staffId:null, at:Date.now(), text,
          handoffDraft:draft, mergedReply:{ from:source.id, createdAt:source.createdAt, message:selected.id } };
        saved = record.appendReturn(entry);
      });
      return saved;
    }),
  };
}
