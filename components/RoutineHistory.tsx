"use client";

import { useClock } from "@/components/TimeFormat";
import { useEffect, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { RESULT_LIMIT } from "@/lib/office/routine-history";
import { isRunKey, loadOffices, PROJECTS_KEY, RUN_SAVED, savedResults } from "@/lib/office/store";

type Entry = ReturnType<typeof savedResults>[number];

export function RoutineHistory({ conversationId, routineId }: { conversationId: string | null; routineId?: string }) {
  const { t } = useTranslation();
  const clock = useClock();
  const [offices, setOffices] = useState(loadOffices);
  const [selected, setSelected] = useState(() => conversationId ?? offices[0]?.id ?? "");
  const [rows, setRows] = useState<Entry[]>([]);
  const [filter, setFilter] = useState(routineId ?? "");
  const [failed, setFailed] = useState(false);
  const current = offices.find((o) => o.id === selected);

  useEffect(() => {
    const refresh = () => {
      try {
        const next = current ? savedResults(current.id) : [];
        setRows(next);
        setFilter((id) => id === routineId || next.some((row) => row.id === id) ? id : "");
        setFailed(false);
      } catch (err) {
        console.warn("定期の仕事の履歴を読み込めませんでした", err);
        setRows([]);
        setFailed(true);
      }
    };
    refresh();
    const storage = (event: StorageEvent) => {
      if (event.key === PROJECTS_KEY || event.key === null) setOffices(loadOffices());
      if (isRunKey(event.key)) refresh();
    };
    const saved = (event: Event) => {
      if ((event as CustomEvent<string>).detail === selected) refresh();
    };
    window.addEventListener("storage", storage);
    window.addEventListener(RUN_SAVED, saved);
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener(RUN_SAVED, saved);
    };
  }, [selected, current, routineId]);

  const labels = new Map<string, string>();
  for (const row of rows) if (!labels.has(row.id)) labels.set(row.id, row.label);
  const entries = rows.filter((r) => !filter || r.id === filter);
  const format = (time: number) => clock.date(time);
  return <section data-routine-history="" className="min-h-0 space-y-3 overflow-y-auto px-5 py-4 text-xs">
    <label className="block">{t("routines.historyConversation")}
      <select value={current?.id ?? ""} className="mt-1 block w-full rounded-md border p-2" onChange={(e) => {
        setRows([]); setFilter(""); setSelected(e.target.value);
      }}>
        {!current && <option value="">{t("routines.chooseConversation")}</option>}
        {offices.map((o) => <option key={o.id} value={o.id}>{o.name} · #{o.id.slice(-6)} · {o.workspace}</option>)}
      </select>
    </label>
    {(labels.size > 1 || filter) && <label className="block">{t("routines.historyFilter")}
      <select value={filter} className="ms-2 max-w-full rounded-md border p-1" onChange={(e) => setFilter(e.target.value)}>
        <option value="">{t("routines.all")}</option>
        {filter && !labels.has(filter) && <option value={filter}>#{filter.slice(-6)}</option>}
        {[...labels].map(([id, name]) => <option key={id} value={id}>{name} · #{id.slice(-6)}</option>)}
      </select>
    </label>}
    <p className="leading-relaxed text-slate-600">{t("routines.historyHint", { count: RESULT_LIMIT })}</p>
    {failed ? <p role="alert">{t("routines.historyFailed")}</p> : entries.length === 0 ?
      <p className="py-6 text-center text-slate-500">{t("routines.historyEmpty")}</p> :
      <ol className="space-y-2" aria-live="polite">
        {entries.map((row, i) => <li key={row.id + row.startedAt + ":" + i} className="space-y-1.5 rounded-lg border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="break-all text-sm font-semibold">{row.label}</span>
            <span className={"rounded px-2 py-1 font-semibold " + (row.state === "reported" ? "bg-emerald-50 text-emerald-800" :
              row.state === "failed" || row.state === "waiting" ? "bg-amber-50 text-amber-900" : "bg-slate-100 text-slate-700")}>
              {t("routines.state." + row.state)}
            </span>
          </div>
          <p className="text-slate-600">{t(row.manual ? "routines.manual" : "routines.automatic")} · {format(row.startedAt)}
            {row.updatedAt > row.startedAt && " · " + t("routines.updated", { time: format(row.updatedAt) })}</p>
          {row.branch && <p className="break-all font-mono">{row.branch}</p>}
          {row.text ? <p className="whitespace-pre-wrap break-words leading-relaxed">{row.text.length > 400 ? row.text.slice(0, 400) + "…" : row.text}</p>
            : row.messageId && <p>{t("routines.messageGone")}</p>}
        </li>)}
      </ol>}
  </section>;
}
