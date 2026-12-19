// T3 Code 64fe9a63 packages/contracts/src/orchestratorMcp.ts の取り込み元と発言形式を参照。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { AcpLine } from "../tauri";
import type { Provider } from "../types";

export const IMPORT_LIMIT = 1024 * 1024;
export interface ImportedLine {
  privateQuote?: true;
  role: "user" | "assistant";
  text: string;
  /** AI に残っていた会話には無い。取り込んだ時刻を、発言の時刻として見せない。 */
  createdAt?: string;
}
export interface ImportedChat {
  key: string;
  messages: ImportedLine[];
  /** AI の側の会話の番号。いまの担当がまだこの続きで話しているかを見る。 */
  session?: string;
}
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const validTime = (value: unknown) => typeof value === "string" && value.length <= 48 &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
function lines(value: unknown, timed = false, saved = false): ImportedLine[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 2000) return null;
  const result: ImportedLine[] = [];
  let size = 0;
  for (const item of value) {
    if (!record(item)) return null;
    const { role, text, createdAt } = item;
    if ((role !== "user" && role !== "assistant") || typeof text !== "string" ||
        text.length > 200_000 || !text.trim() || /[\0\p{Cs}]/u.test(text) ||
        ((timed || createdAt !== undefined) && !validTime(createdAt))) return null;
    size += text.length;
    if (size > IMPORT_LIMIT) return null;
    result.push({ role, text, ...(saved && item.privateQuote === true ? {privateQuote:true} : {}),
      ...(createdAt !== undefined ? { createdAt: createdAt as string } : {}) });
  }
  return result;
}

// 元の環境や会話のIDは保存せず、二重取り込みの照合に必要な印だけを残す。
export async function importChat(raw: string): Promise<ImportedChat | null> {
  if (!raw || raw.length > IMPORT_LIMIT || new TextEncoder().encode(raw).length > IMPORT_LIMIT) return null;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!record(data) || !record(data.source)) return null;
  const { environmentId, threadId, handoffId } = data.source;
  const ids = [environmentId, threadId, handoffId];
  if (!ids.every((v) => typeof v === "string" && v.length <= 1024 && !!v.trim() && v === v.trim() &&
      !/[\p{Cc}\p{Cs}]/u.test(v)) || typeof handoffId !== "string" || handoffId.length > 128) return null;
  const messages = lines(data.messages, true);
  if (!messages) return null;
  // 元の権限・作業先・実行指示・添付は一切引き継がない。
  return { key: await mark(ids), messages };
}

async function mark(ids: unknown[]) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(ids)));
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
}

/** AI に残っていた会話。過去の発言を渡さない AI では messages が空になる（保存するのは印だけ）。 */
export async function nativeChat(provider: Provider, id: string, said: readonly AcpLine[]): Promise<ImportedChat | null> {
  const messages = said.length ? lines(said) : [];
  return messages && { key: await mark(["acp", provider, id]), messages, session: id };
}

export function restoreImportedChat(value: unknown): ImportedChat | undefined {
  if (!record(value) || typeof value.key !== "string" || !/^[0-9a-f]{64}$/.test(value.key)) return;
  const messages = lines(value.messages, false, true);
  const session = typeof value.session === "string" && value.session.length <= 1024 ? { session: value.session } : {};
  return messages ? { key: value.key, messages, ...session } : undefined;
}
