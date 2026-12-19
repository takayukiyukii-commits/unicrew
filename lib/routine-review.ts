import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Office } from "./office/types";
import type { AppSettings } from "./types";
import { workflowTeam } from "./workflow-schedule";

// 本人が確認した担当と自動化の範囲を固定する。名前、指示の本文、パスは予定の印に残さない。
export function reviewedTeam(office: Office, settings: AppSettings) {
  if (settings.conversationTools !== true || settings.workspaceTools !== true || settings.authMode !== "subscription") return "";
  const team = workflowTeam(office, settings.authMode);
  if (!team) return "";
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([team, office.staff.map((s) => s.manual)]))));
}
