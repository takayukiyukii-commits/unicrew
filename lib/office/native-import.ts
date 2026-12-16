import type { Provider } from "../types";
import { agentSessionKey, sameSession } from "./agents";
import { emptyRun } from "./engine";
import type { ImportedChat } from "./imported-chat";
import { soloOffice } from "./new-chat";
import { closedProjects, saveFork, savedConversation } from "./store";
import type { Office, OfficeRun, Staff } from "./types";

/** AI に残っていた会話1つ。id は AI 側の会話の番号。 */
export interface NativeSession { provider: Provider; id: string; title: string; folder: string; chat: ImportedChat }

/**
 * 同じ会話が、もう UNICREW にあるか。取り込んだ物だけでなく、UNICREW で始めた会話も見る
 * （同じ番号を2つの会話から使うと、AI の側で話が混ざる）。一覧を読めなければ null。
 */
export function hasNativeSession(saved: Office[], provider: Provider, id: string, key: string): boolean | null {
  const closed = closedProjects();
  if (!closed) return null;
  const quoted = JSON.stringify(id);
  return [...saved, ...closed.flatMap((p) => p.conversations)].some((office) => {
    if (office.importedKey === key) return true;
    const raw = savedConversation(office);
    if (!raw?.includes(quoted)) return false;
    try {
      const staff = JSON.parse(raw)?.staff ?? {};
      return office.staff.some((s) => s.provider === provider && staff[s.id]?.cliSessionId === id);
    } catch { return false; }
  });
}

/** 担当が、取り込んだ会話の続きで話しているか。AI やフォルダを替えた・引き継げなかった後は違う。 */
export function continuesImport(office: Office, run: Pick<OfficeRun, "importedChat" | "staff">, lead: Staff): boolean {
  const kept = run.staff[lead.id];
  return !!kept?.cliSessionId && kept.cliSessionId === run.importedChat?.session && sameSession(kept.sessionKey, agentSessionKey(office, lead));
}

/** 新しい会話として保存する。保存できなければ、何も残さない（saveFork が取り消す）。 */
export function saveNativeSession(source: string, saved: Office[], session: NativeSession): Office | "already" | "failed" {
  const { provider, id, title, folder, chat } = session;
  const known = hasNativeSession(saved, provider, id, chat.key);
  if (known !== false) return known ? "already" : "failed";
  // 許可は毎回聞く。元の会話や、新しい会話の既定の度合いは引き継がない。
  const next = { ...soloOffice(title, folder, { provider }, "ask"), importedKey: chat.key };
  const [lead] = next.staff;
  const state = emptyRun(next);
  if (chat.messages.length) state.importedChat = chat;
  // 話しかけるときに作る印（runner.ts）と同じ物でないと、続きから始まらない。
  state.staff[lead.id] = { ...state.staff[lead.id], cliSessionId: id, sessionKey: agentSessionKey(next, lead),
    // この PC の中のモデルで話した会話かもしれない。外の AI で続ける前に、起動する側（opencode.rs）が記録を確かめる。
    ...(provider === "opencode" ? { onThisPc: true } : {}) };
  return saveFork(source, saved, next, state) ? next : "failed";
}
