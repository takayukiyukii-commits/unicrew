import { canCopyInstruction } from "./conversation-fork";
import { agentStamp } from "./agents";
import { canQuote, canQuoteLine } from "./shareable";
import { historyBytes, memories } from "./provider-memory";
import { officeT } from "./i18n";
import type { Provider } from "../types";
import type { Office, OfficeRun, Staff } from "./types";

/** 直前の完成した返事だけを本人に提示する。取り込み・指示・添付・道具の記録は渡さない。 */
export function providerQuote(office: Office, run: OfficeRun, staff: Staff) {
  if (run.officeId !== office.id || run.busy || run.importedChat || !office.staff.includes(staff)) return;
  const row = staff.lead ? run.log.at(-1) : run.threads?.[staff.id]?.at(-1);
  if (!row || row.publication || row.stopped || !row.agent || !canQuoteLine(office,row,4000) || !canCopyInstruction(row.text) || row.text.endsWith("…")) return;
  if ("kind" in row ? row.kind !== "lead" || row.workOnly || row.staffId !== staff.id : row.role !== "out") return;
  const stamp = agentStamp(office, staff);
  if (row.agent.provider !== stamp.provider || row.agent.number !== stamp.number) return;
  // 引用の行頭記号と案内を付けた後にも入力欄の上限を超えないようにする。
  return row.text.replace(/^/gm, "> ").length <= 3900 ? row.text : undefined;
}

/** 新しい相手に渡す文は、本人の発言・同じ担当の完成した返答だけから選ぶ。元の履歴を変更しない。 */
export function historyDraft(office: Office, run: OfficeRun, staff: Staff, next: Provider | null,
  locale: import("../i18n").Locale, end?: number) {
  if (run.officeId !== office.id || run.busy || run.importedChat || !office.staff.includes(staff) ||
      staff.provider === next) return;
  const previous = next ? memories(office,staff,run.staff[staff.id]).find(entry => entry.provider === next && entry.cliProfile === undefined) : undefined;
  const mark = previous?.through;
  const lines = staff.lead ? run.log.slice(0,end) : run.threads?.[staff.id] ?? [];
  const start = mark ? lines.findIndex(m => m.id === mark) + 1 : 0;
  const rows: {index:number; user:boolean; text:string}[] = [];
  const encode = new TextEncoder();
  // 改行と引用符の分も、送り出すJSONで数える。外側の引用符は全体に1組だけ付く。
  const bytes = (s:string) => encode.encode(JSON.stringify(s)).length-2;
  const known = previous?.contextSize;
  const prior = known ? 0 : lines.slice(0,start).reduce((total,line)=>total+bytes(line.text),0);
  const limit = historyBytes(known,prior);
  if (!limit) return;
  for (let index = start; index < lines.length; index++) {
    const m = lines[index];
    if (m.publication || m.stopped || !canQuoteLine(office,m,limit) || m.text.endsWith("…")) continue;
    if ("kind" in m) {
      if (m.manualAttachment || m.workOnly || m.steering ||
          !(m.kind === "boss" && m.instruction === true || m.kind === "lead" && m.staffId === staff.id)) continue;
    } else if (m.delegation || (m.role !== "direct" && m.role !== "out")) continue;
    const user = "kind" in m ? m.kind === "boss" : m.role === "direct";
    const label = officeT(user ? "model.pastRequest" : "model.pastAnswer",locale);
    rows.push({ index, user, text:"\n\n" + label + "\n" + m.text.replace(/^/gm,"> ") });
  }
  // 直近の依頼、直近の返答、最初の依頼の順に枠を確保。発言の途中では切らない。
  const header = (selected:number) => officeT("model.historyQuote",locale)+"\n"+
    officeT("model.historyCoverage",locale,{n:selected,total:rows.length});
  const chosen: typeof rows = [];
  let remaining = limit - 2 - bytes(header(rows.length));
  const latestAsk = rows.findLast(m=>m.user);
  const latestReply = rows.findLast(m=>!m.user);
  const first = rows.find(m=>m.user);
  for (const row of [latestAsk,latestReply,first,...rows.reverse()]) {
    if (!row || chosen.includes(row)) continue;
    const size = bytes(row.text);
    if (size > remaining) continue;
    chosen.push(row);
    remaining -= size;
  }
  if (!chosen.length) return;
  const draft = header(chosen.length) + chosen.sort((a,b) => a.index-b.index).map(m => m.text).join("");
  return bytes(draft)+2<=limit && canQuote(office,draft,limit) ? draft : undefined;
}
