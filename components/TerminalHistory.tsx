"use client";

import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { historyId, historyLines, offerTerminal, terminalHistory, type DisplayBuffer, type HistoryPage } from "@/lib/terminal-history";
import type { StaffTerminal } from "@/lib/staff-terminal";

export type HistoryListener = { changed: () => void; flush: () => void; ready: () => Promise<void> };
type Props = {
  owner: StaffTerminal;
  events: MutableRefObject<HistoryListener | null>;
  read: () => DisplayBuffer | undefined;
  current: () => boolean;
};

export function TerminalHistory({ owner, events, read, current }: Props) {
  const { t } = useTranslation();
  const latest = useRef({ read, current });
  latest.current = { read, current };
  const dialog = useRef<HTMLDialogElement>(null);
  const [record, setRecord] = useState<{ key: string; revision?: string }>();
  const [problem, setProblem] = useState(false);
  const [preview, setPreview] = useState<HistoryPage[]>([]);
  const [busy, setBusy] = useState(false);
  const live = useRef(false);
  // 所有者が変わるとペインも作り直される。表示名の変更では履歴を分けない。
  const bound = useRef(owner);
  useEffect(() => offerTerminal(bound.current, () =>
    latest.current.current() ? latest.current.read() : undefined), []);
  useEffect(() => {
    let stopped = false;
    live.current = true;
    void historyId(bound.current).then(async (key) => {
      const data = await terminalHistory(key);
      if (!stopped) setRecord({ key, revision: data?.revision });
    }).catch(() => { if (!stopped) setProblem(true); });
    return () => { stopped = true; live.current = false; };
  }, []);

  useEffect(() => {
    if (!record?.revision || problem) return;
    const { key, revision } = record;
    const session = crypto.randomUUID();
    let timer = 0, dirty = true, stopped = false;
    // 同じ窓で書き込み順が前後しないよう、前の保存が済んでから新しい分を反映する。
    let chain = Promise.resolve();
    function flush() {
      window.clearTimeout(timer); timer = 0;
      if (!dirty || stopped || !latest.current.current()) return;
      const buffer = latest.current.read();
      if (!buffer) return;
      dirty = false;
      try {
        const page = { id: session, at: Date.now(), lines: historyLines(buffer) };
        if (!page.lines.length) return;
        chain = chain.then(async () => {
          await terminalHistory(key, { kind: "save", revision: revision!, page });
        }).catch(() => { if (!stopped) setProblem(true); });
      } catch { if (!stopped) setProblem(true); }
    }
    function changed() {
      dirty = true;
      if (!timer && !stopped) timer = window.setTimeout(flush, 2200);
    }
    events.current = { changed, flush, ready: () => { flush(); return chain; } };
    changed();
    window.addEventListener("pagehide", flush);
    return () => {
      flush();
      stopped = true;
      events.current = null;
      window.removeEventListener("pagehide", flush);
    };
  }, [events, record, problem]);

  async function toggle() {
    if (!record || busy) return;
    setBusy(true);
    try {
      const enabled = !!record.revision;
      if (!await askUser(t(enabled ? "terminal.historyStop" : "terminal.historyStart")) ||
          !live.current || (!enabled && !latest.current.current())) return;
      const next = await terminalHistory(record.key, record.revision
        ? { kind: "stop", revision: record.revision } : { kind: "start" });
      if (!live.current) return;
      setPreview([]);
      setRecord({ key: record.key, revision: next?.revision });
      setProblem(false);
    } catch { setProblem(true); }
    finally { if (live.current) setBusy(false); }
  }

  async function open() {
    if (busy || !record?.revision || !latest.current.current()) return;
    setBusy(true);
    try {
      await events.current?.ready();
      const data = await terminalHistory(record.key);
      if (!live.current || !latest.current.current()) return;
      if (data?.revision !== record.revision) {
        setRecord({ key: record.key, revision: data?.revision }); setProblem(true); return;
      }
      setPreview(data.pages);
      dialog.current?.showModal();
    } catch { setProblem(true); }
    finally { if (live.current) setBusy(false); }
  }

  return <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[11px] text-[var(--color-text)]">
    <button type="button" data-terminal-save="" aria-pressed={!!record?.revision} disabled={busy || !record} onClick={() => void toggle()}
      className="underline underline-offset-2">{t(record?.revision ? "terminal.historyForget" : "terminal.historyEnable")}</button>
    {record?.revision && <button type="button" disabled={busy} data-terminal-history="" onClick={() => void open()}
      className="font-medium underline underline-offset-2">{t("terminal.historyOpen")}</button>}
    {problem && <span role="alert">{t("terminal.historyError")}</span>}
    <dialog ref={dialog} className="m-auto max-h-[88dvh] w-[min(56rem,94vw)] rounded-md bg-[var(--color-surface)] p-4 text-[var(--color-text)] shadow-lg backdrop:bg-black/40"
      aria-label={t("terminal.historyOpen")} onClose={() => setPreview([])} onKeyDown={(e) => e.stopPropagation()}>
      <header className="flex items-center justify-between gap-3">
        <h2 className="min-w-0 break-all text-sm font-semibold">{owner.target.name} / {owner.staffName}</h2>
        <button className="rounded border px-2 py-1" type="button" onClick={() => dialog.current?.close()}>{t("common.close")}</button>
      </header>
      <p className="my-2 text-xs">{t("terminal.historyHint")}</p>
      <div className="max-h-[65dvh] overflow-auto" tabIndex={0}>
        {!preview.length && <p>{t("terminal.historyEmpty")}</p>}
        {preview.map((page) => <section key={page.id}>
          <h3 className="my-2 border-b border-[var(--color-border)] text-xs">{new Date(page.at).toLocaleString()}</h3>
          <pre dir="ltr" className="whitespace-pre-wrap font-mono text-xs [overflow-wrap:anywhere]">{page.lines.join("\n")}</pre>
        </section>)}
      </div>
    </dialog>
  </div>;
}
