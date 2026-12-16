// T3 Code の packages/client-runtime/src/threadReference.ts を参照。
// この端末の会話検索用。URL にファイル名・本文・表示名・作業場所を含めない。
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { agentAddress } from "./agents";
import type { Office, Staff } from "./types";

const prefix = "unicrew://conversation/v1#";

export function isChatReference(value: string) {
  return value.trim().startsWith(prefix);
}

export function chatReference(office: Office, member: Staff) {
  const assignment = agentAddress(member);
  if (!assignment || !office.id || !Number.isFinite(office.createdAt) || !office.staff.includes(member) ||
      office.staff.filter((s) => s.id === member.id).length !== 1 || office.staff.filter((s) => s.lead).length !== 1) return;
  // 題名や並び順が変わっても参照できる。再割り当て前の番号は引き継がない。
  const key = JSON.stringify([office.id, office.createdAt, member.lead, assignment]);
  return prefix + bytesToHex(sha256(key));
}

export function findChatReference(value: string, offices: Office[]) {
  const url = value.trim();
  if (!isChatReference(url) || !/^[a-f0-9]{64}$/.test(url.slice(prefix.length))) return;
  let match: { office: Office; member: Staff } | undefined;
  for (const office of offices) {
    for (const member of office.staff) {
      if (chatReference(office, member) !== url) continue;
      if (match || offices.filter((other) => other.id === office.id).length !== 1) return;
      match = { office, member };
    }
  }
  return match;
}

// 送り先を変更する操作とは切り離し、割り当て済みの相手の会話だけを順に開く。
export function adjacentAI(office: Office, current: Staff, direction: "previousAI" | "nextAI") {
  if (office.staff.filter((s) => s.lead).length !== 1) return;
  const ids = new Set(office.staff.map((s) => s.id));
  if (ids.size !== office.staff.length) return;
  const available = office.staff.filter((s) => agentAddress(s));
  const members = [...available.filter((m) => m.lead), ...available.filter((m) => !m.lead)];
  const index = members.indexOf(current);
  if (index < 0 || members.length < 2) return;
  return members[(index + (direction === "nextAI" ? 1 : -1) + members.length) % members.length];
}
