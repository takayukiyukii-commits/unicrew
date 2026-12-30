import { t } from "../../i18n";
import type { Answer, Ask } from "../../remote/desk/contract";
import { agentName } from "../agents";
import { approvalId } from "../owner-ready";
import { canAnswerProvider, type ProviderPick } from "../provider-question";
import { containsManual, shareable } from "../shareable";
import type { Office, OfficeInput, OfficeRun, PermissionAsk } from "../types";
import { toolName } from "../owner-view";
import { visible } from "./text";

type Body = { [K in Ask["type"]]: Omit<Extract<Ask, { type: K }>, "id"> }[Ask["type"]];
/** 端末に出す問い1件。mark は問いの中身そのもの（変わったら、前に出した札では答えられない）。 */
export interface DeskAskItem { key: string; mark: string; ask: Body; input(answer: Answer, at: number): OfficeInput | undefined }

const TEXT = 5500;
const NOTE = 2000;

/** 断るときに別の指示を添えられるのは、AI がその番の中で受け取れるときだけ（engine の permission と同じ条件）。 */
function takesNote(office: Office, run: OfficeRun, item: PermissionAsk) {
  const rt = run.staff[item.staffId], provider = office.staff.find((staff) => staff.id === item.staffId)?.provider;
  return !!rt?.started && rt.status === "waiting" && !rt.planning && !rt.compaction &&
    (provider === "claude" || (provider === "codex" && !!rt.steerTurn && item.requestId.startsWith("codex.")));
}

const readable = (office: Office, text: string, max = TEXT) => shareable(text, max) && !containsManual(office, text);

function question(office: Office, item: PermissionAsk): Omit<DeskAskItem, "key" | "mark"> {
  const questions = item.questions!.map((q, i) => ({
    key: String(i), text: [q.header, q.question].filter(Boolean).join("\n"), many: q.multiple, free: q.write,
    options: q.options.map((option, j) => {
      const note = [option.description, option.preview].filter(Boolean).join("\n");
      return { key: String(j), label: option.label, ...(note ? { note } : {}) };
    }),
  }));
  const can = questions.every((q) => readable(office, q.text, 1400) &&
    q.options.every((option) => readable(office, option.label, 200) && (!option.note || readable(office, option.note, 10_000))));
  return {
    ask: { type: "question", by: agentName(office, office.staff.find((staff) => staff.id === item.staffId)), at: item.at, can,
      questions: can ? questions : [{ key: "0", text: t("devices.onPc"), many: false, free: false, options: [] }] },
    input(answer, at) {
      if (answer.kind === "deny") return { t: "provider_answer", askId: item.id, picks: null, at };
      if (answer.kind !== "pick" || !Array.isArray(answer.picks) || answer.picks.length !== questions.length) return;
      const picks: ProviderPick[] = [];
      for (const q of questions) {
        const pick = answer.picks.find((value) => value?.key === q.key);
        if (!pick || !Array.isArray(pick.options) || !pick.options.every((key) => q.options.some((option) => option.key === key))) return;
        const text = typeof pick.text === "string" ? pick.text.trim() : "";
        picks.push({ selected: pick.options.map(Number), ...(text ? { text } : {}) });
      }
      return canAnswerProvider(item.questions!, picks) ? { t: "provider_answer", askId: item.id, picks, at } : undefined;
    },
  };
}

function permission(office: Office, run: OfficeRun, item: PermissionAsk): Omit<DeskAskItem, "key" | "mark"> {
  const staff = office.staff.find((member) => member.id === item.staffId);
  // 中身を全部見せられない操作は、PC の前で確かめてもらう
  const can = !!staff && item.complete === true && !item.toolName.startsWith("mcp__") && readable(office, item.text);
  const note = can && takesNote(office, run, item);
  return {
    ask: { type: "permission", by: agentName(office, staff), at: item.at, can, tool: toolName(item.toolName, shareable),
      text: can ? item.text : t("devices.onPc"), note },
    input(answer, at) {
      if (answer.kind === "allow") return { t: "permission", askId: item.id, allow: true, at };
      if (answer.kind !== "deny") return;
      const text = typeof answer.note === "string" ? answer.note.trim() : "";
      if (text && (!note || !shareable(text, NOTE))) return;
      return { t: "permission", askId: item.id, allow: false, at, ...(text ? { note: text } : {}) };
    },
  };
}

/** 返事を待っている問い。先に許可、次に確認（PC の画面と同じ順）。 */
export function deskAsks(office: Office, run: OfficeRun): DeskAskItem[] {
  const items: DeskAskItem[] = run.permissions.map((item) => ({
    key: item.id, ...(item.questions ? question(office, item) : permission(office, run, item)),
    mark: JSON.stringify([item.id, item.staffId, item.at, item.requestId, item.toolName, item.text, item.complete, item.questions]),
  }));
  const approval = run.approval;
  if (approval && approvalId(run)) {
    const staff = office.staff.find((member) => member.id === approval.staffId);
    const can = !!staff && !approval.file && readable(office, approval.title) && (!approval.body || readable(office, approval.body));
    items.push({
      key: approval.id, mark: JSON.stringify([approval.id, approval.staffId, approval.at, approval.title, approval.body, approval.file]),
      ask: { type: "approval", by: agentName(office, staff), at: approval.at, can,
        title: visible(office, approval.title), body: can ? approval.body : t("devices.onPc") },
      input(answer, at) {
        if (answer.kind === "allow") return { t: "approve", approvalId: approval.id, ok: true, comment: "", at };
        const comment = answer.kind === "deny" && typeof answer.note === "string" ? answer.note.trim() : "";
        return comment && shareable(comment, NOTE) ? { t: "approve", approvalId: approval.id, ok: false, comment, at } : undefined;
      },
    });
  }
  return items;
}
