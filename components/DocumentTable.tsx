"use client";

import { useId, useMemo, useRef, useState, type ComponentProps } from "react";
import type { ExtraProps } from "react-markdown";
import { ChevronDown, ChevronUp, Copy } from "lucide-react";
import { readTable } from "@/lib/delimited";
import { tryWriteClipboard } from "@/lib/tauri";
import { useTranslation } from "@/lib/i18n";
import { tableCells, tableCsv, type TableRows } from "@/lib/table-copy";

// T3 Code 64fe9a63 apps/web/src/components/chat/MarkdownTable.tsx の表ごとのコピー。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
function CsvButton({ getRows }: { getRows: () => TableRows | null }) {
  const { t } = useTranslation();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const copy = async () => {
    setMessage("");
    setBusy(true);
    try {
      const rows = getRows();
      const csv = rows && tableCsv(rows);
      if (!csv) { setMessage("table.copyLimit"); return; }
      const ok = await tryWriteClipboard(csv.text);
      setMessage(!ok ? "table.copyFailed" : csv.escaped ? "table.copiedText" : "table.copiedCsv");
    } catch {
      setMessage("table.copyFailed");
    } finally {
      setBusy(false);
    }
  };
  return <div className="flex min-w-0 select-none flex-wrap items-center gap-1 text-xs">
    <button type="button" data-copy-csv="" disabled={busy} onClick={() => void copy()}
      className="inline-flex items-center gap-1 rounded px-1 py-1 hover:underline disabled:opacity-50">
      <Copy size={13} aria-hidden />{t("table.copyCsv")}
    </button>
    <span role="status" className="break-words">{message && t(message)}</span>
  </div>;
}

export function MarkdownTable({ node: _node, ...props }: ComponentProps<"table"> & ExtraProps) {
  const table = useRef<HTMLTableElement>(null);
  return <div className="my-2 min-w-0 max-w-full">
    <div className="overflow-auto"><table {...props} ref={table}
      className="border-collapse text-left [&_th]:border-b [&_th]:p-2 [&_td]:border-b [&_td]:p-2" /></div>
    <CsvButton getRows={() => table.current && tableCells(table.current)} />
  </div>;
}

function LongCell({ value }: { value: string }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const label = t(expanded ? "table.collapseCell" : "table.expandCell");
  const Arrow = expanded ? ChevronUp : ChevronDown;
  return <div className="min-w-16">
    <div id={id} className={expanded ? "break-all" : "line-clamp-4 break-all"}>{value}</div>
    <button type="button" aria-controls={id} aria-expanded={expanded} aria-label={label} title={label}
      className="flex min-h-6 w-full items-center justify-center rounded-md hover:bg-current/10"
      onClick={() => setExpanded(!expanded)}><Arrow size={15} aria-hidden /></button>
  </div>;
}

export function DocumentGrid({ rows, clipped = false, columns, offset = 0, copyHeaders = true }: {
  rows: TableRows; clipped?: boolean; columns?: string[]; offset?: number; copyHeaders?: boolean;
}) {
  const { t } = useTranslation();
  return <>
    {rows.length > 0 && <CsvButton getRows={() => columns && copyHeaders ? [columns, ...rows] : rows} />}
    {clipped && <p className="text-xs">{t("table.visible")}</p>}
    <div className="min-h-0 min-w-0 flex-1 overflow-auto">
      {rows.length || columns?.length ? <table className="border-collapse text-left text-xs tabular-nums">
        {columns && <thead className="sticky top-0 z-10 bg-[var(--color-surface)]"><tr>
          <th className="sticky left-0 border bg-[var(--color-surface)] px-2" aria-hidden />
          {columns.map((column, i) => <th key={i} className="max-w-80 break-words border px-2 py-1" scope="col"><bdi>{column}</bdi></th>)}
        </tr></thead>}
        <tbody>{rows.map((row, i) => <tr key={i} className="even:bg-black/[.03]">
          <th scope="row" className="sticky left-0 border bg-[var(--color-surface)] px-2 font-normal">{offset + i + 1}</th>
          {row.map((cell, j) => <td key={j} dir="auto" className="max-w-80 whitespace-pre-wrap break-words border px-2 py-1 align-top">
            {cell.length > 240 || /(?:[^\n]*\n){5}/.test(cell) ? <LongCell value={cell} /> : cell}
          </td>)}
        </tr>)}</tbody>
      </table> : null}
      {!rows.length && !clipped && <p className="p-1">{t("table.empty")}</p>}
    </div>
  </>;
}

export function TablePreview({ text, sep, clipped }: { text: string; sep: "," | "\t"; clipped: boolean }) {
  const { t } = useTranslation();
  const [raw, setRaw] = useState(false);
  const table = useMemo(() => readTable(text, sep, clipped), [text, sep, clipped]);
  return <div className="flex h-full min-w-0 flex-col gap-2 p-3 text-sm">
    {table.truncated && <p className="text-xs">{t("table.limit")}</p>}
    {table.invalid ? <p>{t("table.invalid")}</p> :
      <button type="button" onClick={() => setRaw(!raw)} className="self-start rounded border px-2 py-1">{t(raw ? "table.grid" : "table.raw")}</button>}
    {raw || table.invalid ? <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all">{text}</pre> :
      <DocumentGrid rows={table.rows} clipped={table.truncated} />}
  </div>;
}
