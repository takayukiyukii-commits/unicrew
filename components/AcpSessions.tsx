"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { nativeChat, type ImportedChat } from "@/lib/office/imported-chat";
import { hasNativeSession, type NativeSession } from "@/lib/office/native-import";
import { loadOffices } from "@/lib/office/store";
import { cutTitle } from "@/lib/office/thread-title";
import { acpSessionRead, acpSessionsList, type AcpSessionPage, type AcpSessionRow } from "@/lib/tauri";
import type { Provider } from "@/lib/types";
import { ImportedHistory } from "./office/ImportedHistory";
import { useClock } from "./TimeFormat";

export type AddSession = (session: NativeSession) => "saved" | "already" | "failed";
type Picked = { id: string; chat?: ImportedChat; partial?: boolean; result?: "imported" | "already" };

const failures: Record<string, string> = { UNSUPPORTED: "unsupported", LOGIN: "login", TIMEOUT: "timeout" };
const failure = (error: unknown) => {
  const mark = Object.keys(failures).find((name) => String(error).includes(name));
  return "acpSessions." + (mark ? failures[mark] : "failed");
};
const small = "rounded-lg border border-[var(--color-border)] px-3 py-1.5 hover:bg-[var(--color-bg)] disabled:cursor-wait disabled:opacity-50";

/** AI に残っている会話を探して取り込む。押すまで何も起動しない。フォルダが変わったら作り直す（呼び出し側の key）。 */
export function AcpSessions({ provider, folder, add }: { provider: Provider; folder: string | null; add: AddSession }) {
  const { t } = useTranslation();
  const clock = useClock();
  const revision = useRef(0);
  const [page, setPage] = useState<AcpSessionPage>();
  const [busy, setBusy] = useState<"finding" | "reading">();
  const [error, setError] = useState<string>();
  const [picked, setPicked] = useState<Picked>();
  // 閉じた後に届いた結果は使わない。
  const reset = () => {
    revision.current++;
    setPage(undefined);
    setBusy(undefined);
    setError(undefined);
    setPicked(undefined);
  };
  useEffect(() => () => { revision.current++; }, []);

  async function work(kind: "finding" | "reading", job: () => Promise<() => void>) {
    const n = ++revision.current;
    setBusy(kind);
    setError(undefined);
    setPicked(undefined);
    let done: () => void;
    try { done = await job(); }
    catch (reason) { done = () => setError(failure(reason)); }
    if (n !== revision.current) return;
    setBusy(undefined);
    done();
  }
  const find = (more?: AcpSessionPage) => work("finding", async () => {
    if (!more) setPage(undefined);
    const next = await acpSessionsList(provider, folder!, more?.next_cursor ?? null);
    const known = new Set(more?.rows.map((row) => row.id));
    return () => setPage({ ...next, rows: [...more?.rows ?? [], ...next.rows.filter((row) => !known.has(row.id))] });
  });
  const pick = (id: string) => work("reading", async () => {
    const empty = await nativeChat(provider, id, []);
    if (empty && hasNativeSession(loadOffices(), provider, id, empty.key)) return () => setPicked({ id, result: "already" });
    const text = await acpSessionRead(provider, folder!, id);
    const chat = await nativeChat(provider, id, text.lines);
    if (!chat) throw new Error("FAILED");
    return () => setPicked({ id, chat, partial: text.truncated });
  });
  const save = (row: AcpSessionRow, chat: ImportedChat) => {
    const title = cutTitle(row.title ?? "") || t("acpSessions.untitled");
    const result = add({ provider, id: row.id, title, folder: folder!, chat });
    if (result === "failed") setError("acpSessions.notSaved");
    else {
      setError(undefined);
      setPicked({ id: row.id, result: result === "saved" ? "imported" : "already" });
    }
  };
  const when = (at: string | null) => at && Number.isFinite(Date.parse(at)) ? clock.date(Date.parse(at)) : "";

  return <details data-acp-sessions={provider} className="mt-2 min-w-0 text-[11.5px] text-[var(--color-text)] [overflow-wrap:anywhere]"
    onToggle={(e) => { if (e.target === e.currentTarget && !e.currentTarget.open) reset(); }}>
    <summary className="cursor-pointer py-1 font-medium">{t("acpSessions.title")}</summary>
    <div className="space-y-2 pt-1">
      <p className="leading-relaxed text-[var(--color-muted)]">{t("acpSessions.about")}</p>
      {folder ? <bdi className="block select-text" dir="ltr">{folder}</bdi> : <p>{t("acpSessions.needFolder")}</p>}
      <button type="button" data-acp-find="" className={small} disabled={!folder || !!busy} onClick={() => void find()}>{t("acpSessions.find")}</button>
      {busy && <p role="status">{t("acpSessions." + busy)}</p>}
      {error && <p role="alert">{t(error)}</p>}
      {page && !page.rows.length && <p role="status">{t(page.next_cursor ? "acpSessions.emptySoFar" : "acpSessions.empty")}</p>}
      {!!page?.rows.length && <ul className="max-h-80 space-y-1 overflow-y-auto overscroll-contain">
        {page.rows.map((row) => {
          const open = picked?.id === row.id ? picked : undefined;
          return <li key={row.id}>
            <button type="button" data-acp-session="" aria-expanded={!!open} disabled={!!busy} onClick={() => open ? setPicked(undefined) : void pick(row.id)}
              className="flex w-full min-w-0 flex-wrap items-baseline justify-between gap-x-3 rounded-lg px-2 py-1.5 text-left hover:bg-[var(--color-bg)] disabled:cursor-wait disabled:opacity-60">
              <bdi className="min-w-0 flex-[1_1_10rem]">{row.title ?? t("acpSessions.untitled")}</bdi>
              <span className="text-[var(--color-muted)]">{when(row.updated_at)}</span>
            </button>
            {open && <div className="space-y-2 px-2 pb-2">
              {open.result && <p role="status">{t("acpSessions." + open.result)}</p>}
              {provider === "opencode" && open.result !== "already" && <p>{t("acpSessions.localNote")}</p>}
              {open.chat && <>
                {open.chat.messages.length ? <ImportedHistory chat={open.chat} preview /> : <p>{t("acpSessions.noText")}</p>}
                {open.partial && <p>{t("acpSessions.partial")}</p>}
                <button type="button" data-acp-import="" className={small} onClick={() => save(row, open.chat!)}>{t("acpSessions.import")}</button>
              </>}
            </div>}
          </li>;
        })}
      </ul>}
      {page?.next_cursor && <button type="button" className={small} disabled={!!busy} onClick={() => void find(page)}>{t("acpSessions.more")}</button>}
    </div>
  </details>;
}
