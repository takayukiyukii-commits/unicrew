import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { agentSessionKey, knownAgent } from "./agents";
import { requestTarget } from "./paused-requests";
import { canSeparate } from "./projects";
import type { Office, OfficeRun } from "./types";

export type Continuation = { target: string; config: string };

export function readContinuation(value: unknown): Continuation | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { target, config } = value as Continuation;
  if (typeof target === "string" && typeof config === "string" &&
      /^[0-9a-f]{64}$/.test(target) && /^[0-9a-f]{64}$/.test(config)) return { target, config };
}

// 指示・設定・場所は実際の起動条件から照合する。個別指示や依頼本文の複製は保存しない。
export function continuationFor(office: Office, session: object): Continuation {
  return { target: requestTarget(office), config: bytesToHex(sha256(utf8ToBytes(JSON.stringify(session)))) };
}

export function mayContinue(office: Office, run: OfficeRun) {
  const items = office.staff.filter((s) => s.lead);
  const lead = items[0], before = run.interruption;
  if (!readContinuation(run.continuation) || items.length !== 1 || !before || before.workers !== 1 ||
      before.awaiting || before.held || before.approvals || run.officeId !== office.id || office.legacy ||
      !office.workspace || !knownAgent(lead.provider) || (office.autoLevel ?? (office.autoMode ? "full" : "ask")) !== "ask" ||
      !canSeparate(run) || run.usage.budgetStopped || run.limitWait || run.reports.length || run.checkingRecipient ||
      run.waitingFiles || run.pausedRequests?.length || ["running","waiting"].includes(run.routineResults?.[0]?.state ?? "")) return false;
  const saved = run.staff[lead.id];
  return !!saved?.cliSessionId && !saved.started && saved.sessionKey === agentSessionKey(office, lead) &&
    run.continuation?.target === requestTarget(office);
}
