// T3 Code 64fe9a63 packages/client-runtime/src/state/threadActivityAnnouncement.ts と
// apps/web/src/components/chat/turnDetailAnnouncement.ts の初回判定と長文の区切りを利用。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { Locale } from "../i18n";
import { stripHiddenChars } from "../hidden-chars";
import { agentName, stampedName } from "./agents";
import { officeT } from "./i18n";
import type { Office, OfficeRun, Staff } from "./types";

export type AnnouncementLevel = "status" | "messages" | "everything";
export function announcementLevel(value: unknown): AnnouncementLevel {
  return value === "messages" || value === "everything" ? value : "status";
}

export type WorkStatus = "working" | "permission" | "approval" | "input" | "limit" | "budget" | "idle";
type Status = { kind: WorkStatus; request?: string };

export function workStatus(run: OfficeRun): Status {
  if (run.permissions.length) return { kind: "permission", request: run.permissions[0].id };
  if (run.approval) return { kind: "approval", request: run.approval.id };
  const asked = run.log.find((line) => line.kind === "question" && !line.answered);
  if (asked) return { kind: "input", request: asked.id };
  if (run.usage.budgetStopped) return { kind: "budget" };
  if (run.limitWait && !run.limitWait.claimedAt) return { kind: "limit" };
  return { kind: run.busy ? "working" : "idle" };
}

export function titleText(status: WorkStatus | null, locale: Locale) {
  return status ? officeT(`live.${status}`, locale) + " · UNICREW Beta" : "UNICREW Beta";
}

export function briefText(value: string, max = 2000) {
  const text = stripHiddenChars(value).replace(/\s+/gu, " ").trim();
  if (text.length <= max) return text;
  if (typeof Intl.Segmenter !== "function") {
    const letters = [...text];
    return letters.length > max ? letters.slice(0, max).join("") + "…" : text;
  }
  let length = 0;
  for (const { segment, index } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    length += [...segment].length;
    if (length > max) return text.slice(0, index) + "…";
  }
  return text;
}

// 「すべて」でもコマンドの引数、ファイルの内容、接続先の付けた名前は読まない。
function toolLabel(name: string, locale: Locale) {
  const tool = name.toLowerCase();
  if (/^(read|read_file)$/.test(tool)) return officeT("live.read", locale);
  if (/^(write|write_file|edit|multiedit|apply_patch)$/.test(tool)) return officeT("live.edit", locale);
  if (/^(websearch|webfetch|glob|grep|search_files|web_search)$/.test(tool)) return officeT("live.search", locale);
  if (/^(bash|shell|exec_command|command_execution)$/.test(tool)) return officeT("live.command", locale);
  return officeT("live.tool", locale);
}

interface View {
  office: Office;
  run: OfficeRun;
  direct: Staff | null;
  locale: Locale;
  level: AnnouncementLevel;
}
export interface ReadingPosition {
  scope: string;
  state: Status;
  tail: string | null;
  step: string | null;
}

function rowsOf({ run, direct }: View) {
  return direct ? run.threads?.[direct.id] ?? [] : run.log;
}

function newReplies(view: View, previous: ReadingPosition) {
  const { locale, office, direct } = view;
  const lines = rowsOf(view);
  const seen = previous.tail === null ? -1 : lines.findIndex((line) => line.id === previous.tail);
  if (previous.tail !== null && seen === -1) return [];
  const out: string[] = [];
  for (const row of lines.slice(seen + 1)) {
    // 止めた返事の書きかけは、届いた返事として読み上げない。
    if (row.stopped) continue;
    let sender;
    if ("role" in row) {
      if (row.role !== "out" && row.role !== "in") continue;
      const mark = row.role === "in" ? row.sender : row.agent;
      sender = mark ? stampedName(mark) : agentName(office, row.role === "in" ? office.staff.find((s) => s.lead) : direct);
    } else {
      if ((row.kind !== "lead" && row.kind !== "question") || row.workOnly) continue;
      sender = row.agent ? stampedName(row.agent) : agentName(office, office.staff.find((s) => s.id === row.staffId));
    }
    const text = briefText(row.text);
    if (text) out.push(officeT("live.reply", locale, { agent: sender, text }));
  }
  return out;
}

export function nextReading(view: View, before: ReadingPosition | null) {
  const { office, run, direct, locale, level } = view;
  const member = direct ?? office.staff.find((s) => s.lead);
  const runtime = member && run.staff[member.id];
  const scope = JSON.stringify([office.id, office.workspace, office.folderVisit, member?.id, member?.provider,
    member?.assignment?.number, !!direct, locale, level]);
  const state = workStatus(run);
  const step = level === "everything" && runtime?.status === "working" && state.kind === "working"
    ? Object.entries(runtime.tools).reverse().find(([, tool]) => !tool.done) : undefined;
  const current: ReadingPosition = { scope, state, tail: rowsOf(view).at(-1)?.id ?? null, step: step?.[0] ?? null };
  // 切り替え時の記録は出発点。古い発言の読み直しや、入力途中の読み上げをしない。
  const previous = before?.scope === scope && run.officeId === office.id ? before : null;
  if (!previous) return { current, reset: true, status: "", message: "", activity: "" };
  const changed = state.kind !== previous.state.kind || state.request !== previous.state.request;
  const status = changed ? officeT(`live.${state.kind}`, locale) : "";
  const replies = level !== "status" && previous.tail !== current.tail ? newReplies(view, previous) : [];
  const message = briefText(replies.join(" "));
  const activity = step && previous.step !== current.step ? toolLabel(step[1].name, locale) : "";
  return { current, reset: false, status, message, activity };
}
