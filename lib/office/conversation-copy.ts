import { agentName, agentTitle, stampedName } from "./agents";
import { memberAt, requestSender } from "./assigned-work";
import type { Office, OfficeRun, Staff } from "./types";
import type { Thread } from "../types";

export type ConversationSource =
  | { office: Office; run: OfficeRun; direct: Staff | null }
  | { past: Thread };

export type ConversationLabels = {
  you: string; unknown: string; sending: string; uncertain: string; stopped: string;
};

type Turn = { speaker: string; at: number; text: string };

/** 途中で終わった返事は、コードの囲みが開いたままのことがある。閉じないと、後ろの会話まで全部コードになる。 */
function closeFence(text: string) {
  const quotes = (start: string) => start.split(">").length;
  let open = "";
  let indent = "";
  let listed = false;
  for (const line of text.split("\n")) {
    const start = /^[\s>]*/.exec(line)![0];
    // 囲みが始まった引用や箇条書きが終わったら、囲みもそこで終わる。
    if (open && (quotes(start) < quotes(indent) || listed && line.trim() && start.length < indent.length)) open = "";
    // 箇条書きや引用の印の後ろから始まる囲みも数える。
    const mark = /^((?:[\s>]|[-*+]\s|\d{1,9}[.)]\s)*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!mark) continue;
    if (!open) {
      if (mark[2][0] !== "~" && mark[3].includes("`")) continue;
      open = mark[2];
      indent = mark[1].replace(/[^\s>]/g, " ");
      listed = mark[1] !== start;
    } else if (mark[1] === start && quotes(start) === quotes(indent) && mark[2][0] === open[0] && mark[2].length >= open.length && !mark[3].trim()) open = "";
  }
  // 箇条書きの中の囲みは、同じ字下げで閉じないと、新しい囲みの始まりになる。
  return open ? text + "\n" + indent + open : text;
}

// 画面で区切った1つの会話だけを対象にする。下書き・ツール入力・手順・接続情報・他のAIとの会話は扱わない。
function turns(source: ConversationSource, labels: ConversationLabels): Turn[] {
  const { you, unknown } = labels;
  if ("past" in source) {
    return source.past.messages.map((message) => ({
      speaker: message.role === "user" ? you : agentTitle(message.provider, unknown),
      at: message.createdAt,
      text: message.content || message.blocks?.filter((b) => b.kind === "text").map((b) => b.text).join("\n\n") || "",
    }));
  }
  const { office, run, direct } = source;
  if (office.id !== run.officeId) return [];
  if (direct) {
    const staff = office.staff.find((s) => s.id === direct.id && !s.lead);
    if (!staff || staff.provider !== direct.provider || staff.assignment?.number !== direct.assignment?.number) return [];
    const name = agentName(office, staff, unknown);
    const lead = agentName(office, office.staff.find((s) => s.lead), unknown);
    return (run.threads?.[staff.id] ?? []).flatMap((line) => {
      if (line.role !== "direct" && line.role !== "in" && line.role !== "out") return [];
      const target = memberAt(line, name);
      const speaker = line.role === "out" ? target :
        (line.role === "direct" ? you : requestSender(line) ?? lead) + " → " + target;
      return [{ speaker: line.stopped ? speaker + " · " + labels.stopped : speaker, at: line.at,
        text: line.role === "out" ? closeFence(line.text) : line.text }];
    });
  }
  return run.log.flatMap((line) => {
    if (line.kind === "system" || line.workOnly) return [];
    const sender = office.staff.find((s) => s.id === line.staffId);
    const state = line.steering === "sending" ? labels.sending : line.steering === "unknown" ? labels.uncertain : "";
    const speaker = line.kind === "boss" ? (state ? you + " · " + state : you)
      : line.agent ? stampedName(line.agent, unknown) : agentName(office, sender, unknown);
    return [{ speaker: line.stopped ? speaker + " · " + labels.stopped : speaker, at: line.at,
      text: line.kind === "lead" ? closeFence(line.text) : line.text }];
  });
}

function heading(s: string) {
  return s.replace(/[\r\n\t]+/g, " ").replace(/[\\`*_{}\[\]()<>#|!~]/g, "\\$&").trim();
}

export function conversationMarkdown(source: ConversationSource, labels: ConversationLabels): string {
  const name = "past" in source ? source.past.title : source.office.name;
  const body = turns(source, labels).filter((m) => m.text.trim()).map((m) => {
    const date = new Date(m.at);
    const time = Number.isFinite(date.getTime()) ? " · " + date.toISOString() : "";
    // 原文はコード・空行・数式も含めてそのまま保存する。
    return "## " + heading(m.speaker) + time + "\n\n" + m.text;
  });
  return body.length ? "# " + (heading(name) || "UNICREW") + "\n\n" + body.join("\n\n") + "\n" : "";
}
