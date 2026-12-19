import { agentSessionKey, agentStamp, knownAgent, type AgentStamp } from "./office/agents";
import { turnLines } from "./office/context-sample";
import type { Office, OfficeRun, Staff } from "./office/types";

export const androidKeys = ["back", "home", "up", "down", "left", "right"] as const;
export type AndroidAction =
  | { kind: typeof androidKeys[number] }
  | { kind: "tap"; x: number; y: number }
  | { kind: "swipe"; x: number; y: number; to_x: number; to_y: number };
export type AndroidTarget = { name: string; session: string; version: number };
export type AndroidRequest =
  | { op: "list" }
  | { op: "open"; name: string }
  | { op: "check"; session: string }
  | { op: "capture" | "close"; session: string; version: number }
  | { op: "apply"; session: string; version: number; action: AndroidAction };
export type AndroidReply = { devices: string[]; current: AndroidTarget | null; picture?: string };

const validName = (name: unknown): name is string => typeof name === "string"
  && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(name) && !name.includes("..");

export function readReply(data: AndroidReply, request: AndroidRequest) {
  if (!data || !Array.isArray(data.devices) || data.devices.length > 100 || !data.devices.every(validName))
    throw new Error("ANDROID_FAILED");
  const t = data.current;
  if (t !== null && (!t || !validName(t.name) || typeof t.session !== "string" || !/^uc[a-f0-9]{2,38}$/.test(t.session)
    || !Number.isSafeInteger(t.version) || t.version < 0)) throw new Error("ANDROID_FAILED");
  if (request.op === "open" && (!t || t.name !== request.name || t.version !== 0))
    throw new Error("ANDROID_CHANGED");
  if (request.op === "close" && t !== null) throw new Error("ANDROID_CHANGED");
  if (request.op === "capture" && (!t || t.version !== request.version || t.session !== request.session ||
      typeof data.picture !== "string" || data.picture.length > 4_000_000 || !data.picture.startsWith("/9j/") ||
      !/^[a-z0-9+/]+=*$/i.test(data.picture))) throw new Error("ANDROID_CHANGED");
  if (request.op !== "capture" && data.picture !== undefined) throw new Error("ANDROID_CHANGED");
  if ((request.op === "check" || request.op === "apply") && (!t || t.session !== request.session
    || (request.op === "apply" && t.version !== request.version + 1))) throw new Error("ANDROID_CHANGED");
  return data;
}

export async function androidRequest(request: AndroidRequest) {
  const { invoke } = await import("@tauri-apps/api/core");
  return readReply(await invoke<AndroidReply>("android_preview", { request }), request);
}

export function deviceError(error: unknown) {
  const reason = error instanceof Error ? error.message : error;
  switch (reason) {
    case "ANDROID_UNAVAILABLE": return "android.windows";
    case "ANDROID_MISSING": return "android.missing";
    case "ANDROID_BUSY": return "android.busy";
    case "ANDROID_CHANGED": return "android.changed";
    case "ANDROID_STARTING": return "android.starting";
    case "ANDROID_INVALID": return "android.invalid";
    default: return "android.failed";
  }
}

// 既存の本文には意味を付けない。利用者がこの会話で直前に頼んだ、操作案だけの一行を受け取る。
export function parseStep(text: string, code: string): AndroidAction | undefined {
  if (!/^[a-f0-9]{16}$/.test(code) || text.length > 96) return;
  const prefix = "ANDROID " + code + " ";
  const line = text.trim();
  if (!line.startsWith(prefix)) return;
  const [kind, ...args] = line.slice(prefix.length).split(" ");
  const key = androidKeys.find((k) => k === kind);
  if (key && !args.length) return { kind: key };
  if (!args.every((v) => /^(?:0|[1-9]\d{0,3})$/.test(v) && Number(v) < 8192)) return;
  const [x, y, to_x, to_y] = args.map(Number);
  if (kind === "tap" && args.length === 2) return { kind, x, y };
  if (kind === "swipe" && args.length === 4 && (x !== to_x || y !== to_y)) return { kind, x, y, to_x, to_y };
}

export function androidContext(office: Office, staff: Staff) {
  return JSON.stringify([office.id, agentSessionKey(office, staff), staff.lead]);
}

export interface AndroidQuestion {
  context: string;
  code: string;
  instruction: string;
  issued: number;
  target: AndroidTarget;
}

export function sameTarget(a: AndroidTarget | undefined, b: AndroidTarget | null) {
  return !!a && !!b && a.session === b.session && a.name === b.name && a.version === b.version;
}

export function recentStep(office: Office, staff: Staff, run: OfficeRun, question: AndroidQuestion, now: number) {
  if (!knownAgent(staff.provider) || office.id !== run.officeId || !office.workspace
    || question.context !== androidContext(office, staff) || now < question.issued || now - question.issued > 600_000
    || !question.instruction.includes("ANDROID " + question.code) || run.busy || run.pending?.length
    || run.awaiting.length || run.approval || run.permissions.length) return;
  const status = run.staff[staff.id]?.status;
  if (status !== "idle" && status !== "done") return;
  const expected = agentStamp(office, staff);
  const matches = (stamp?: AgentStamp) => stamp?.provider === expected.provider && stamp.number === expected.number;
  if (staff.lead) {
    const [sent, reply] = turnLines(run.log).slice(-2);
    if (reply?.kind !== "lead" || reply.workOnly || reply.stopped || reply.staffId !== staff.id || !matches(reply.agent)
      || sent?.kind !== "boss" || !(sent.instruction || sent.manualAttachment)
      || !(sent.at >= question.issued && reply.at >= sent.at && reply.at <= now) || !sent.text.includes(question.instruction)) return;
    return parseStep(reply.text, question.code);
  }
  const lines = run.threads?.[staff.id]?.filter((line) => line.role !== "tool" && !line.publication);
  const sent = lines?.at(-2);
  const reply = lines?.at(-1);
  if (reply?.role !== "out" || reply.stopped || !matches(reply.agent) || sent?.role !== "direct" || !matches(sent.agent)
    || !(sent.at >= question.issued && reply.at >= sent.at && reply.at <= now) || !sent.text.includes(question.instruction)) return;
  return parseStep(reply.text, question.code);
}
