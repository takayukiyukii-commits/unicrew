"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, FileText, Search, Table2 } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { imageBlob } from "@/lib/documents/image";
import type { ReaderContent, ReaderGrid, ReaderIndex, ReaderKind, ReaderRequest, ReaderResult } from "@/lib/documents/reader";
import { DocumentArticle } from "./DocumentArticle";
import { DocumentPassword, type UnlockRequest } from "./DocumentPassword";
import { TABLE_ROWS } from "@/lib/table-copy";
import { DocumentGrid, TablePreview } from "../DocumentTable";
import { ChatHint } from "../office/ChatHint";

type Selection = { index: number; page: number; loading?: boolean; value?: ReaderContent };
const control = "rounded-lg p-1.5 hover:bg-current/10 disabled:opacity-40 aria-disabled:opacity-40";

export function IndexedDocument({ kind, bytes }: { kind: ReaderKind; bytes: ArrayBuffer }) {
  const { t } = useTranslation();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState<UnlockRequest>();
  const [list, setList] = useState<ReaderIndex>();
  const [selection, setSelection] = useState<Selection>();
  const ItemIcon = kind === "sqlite" || kind === "xlsx" ? Table2 : FileText;
  const [search, setSearch] = useState("");
  const read = useRef<(request: ReaderRequest) => void>(() => {});
  const focus = useRef<HTMLButtonElement>(null);
  const last = useRef<number | undefined>(undefined);
  const automatic = useRef(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    let worker: Worker | undefined;
    let timer: number;
    function stop() {
      clearTimeout(timer);
      worker?.terminate();
      worker = undefined;
    }
    function fail(message: string) {
      stop();
      if (!active) return;
      setList(undefined);
      setSelection(undefined);
      if (message === "password-required" || message === "password-incorrect") {
        setPrompt({ wrong: message === "password-incorrect", submit: open });
      } else setError(message);
    }
    function ready(event: MessageEvent<ReaderResult>) {
      if (!active || event.target !== worker) return;
      clearTimeout(timer);
      const reply = event.data;
      if (reply.type === "error") fail(reply.message);
      else if (reply.type === "index") {
        setList(reply.value);
        const index = reply.value.first;
        if (index !== undefined && reply.value.items[index]) {
          automatic.current = true;
          setSelection({ index, page: 0, loading: true });
          post({ type: "read", index, page: 0 });
        }
      }
      else setSelection((prev) => prev?.index === reply.index && prev.page === reply.page ? reply : prev);
    }
    function post(request: ReaderRequest) {
      if (!active || !worker) return;
      clearTimeout(timer);
      timer = window.setTimeout(() => fail("doc.slow"), 20_000);
      try { worker.postMessage(request, request.type === "open" ? [request.file] : []); }
      catch { fail("doc.read"); }
    }
    function open(password?: string) {
      if (!active) return;
      setPrompt(undefined);
      setError("");
      stop();
      try {
        worker = new Worker(new URL("../../lib/documents/reader-worker.ts", import.meta.url), { type: "module" });
        worker.onerror = worker.onmessageerror = () => fail("doc.read");
        worker.onmessage = ready;
        post({ type: "open", file: bytes.slice(0), kind, password });
      } catch { fail("doc.read"); }
    }
    read.current = post;
    open();
    return () => { active = false; stop(); };
  }, [bytes, kind, retry]);

  const selected = selection?.index;
  useEffect(() => {
    if (selected !== undefined) {
      last.current = selected;
      // 自動で本文を開いたときは操作中の場所を保ち、見出しに説明を重ねない。
      if (!automatic.current) focus.current?.focus({ preventScroll: true });
      automatic.current = false;
    } else if (last.current !== undefined) {
      menu.current?.querySelector<HTMLButtonElement>(`[data-doc-index="${last.current}"]`)?.focus();
      last.current = undefined;
    }
  }, [selected]);

  if (prompt) return <DocumentPassword request={prompt} onCancel={() => { setPrompt(undefined); setError("doc.locked"); }} />;
  if (error) return <div className="space-y-2 p-3 text-sm">
    <p role="alert">{t(error)}</p>
    {error === "fileLimits." + kind && (kind === "docx" || kind === "xlsx" || kind === "pptx" || kind === "epub") &&
      <p>{t("fileLimits.packed")} {t("fileLimits.zip")}</p>}
    <button type="button" className="rounded-lg underline" onClick={() => setRetry(retry + 1)}>{t("common.retry")}</button>
  </div>;
  if (!list) return <p role="status" className="p-3 text-sm">{t("doc.load")}</p>;
  const filter = search.normalize("NFKC").trim().toLowerCase();
  const items = list.items.flatMap((item, index) => item.name.normalize("NFKC").toLowerCase().includes(filter) ? [index] : []);
  const item = selection && list.items[selection.index];
  const position = selection ? items.indexOf(selection.index) : -1;
  const choose = (index: number, page = 0) => {
    if (!list.items[index]) return;
    setSelection((prev) => ({ index, page, value: prev?.index === index ? prev.value : undefined, loading: true }));
    read.current({ type: "read", index, page });
  };
  return <div data-reader={kind} className="flex h-full min-w-0 flex-col gap-1 text-xs text-[var(--color-text)]"
    onKeyDown={(e) => {
      if (e.key !== "Escape" || e.nativeEvent.isComposing || e.defaultPrevented) return;
      if (selection || search) {
        e.preventDefault();
        e.stopPropagation();
        if (selection) setSelection(undefined);
        else setSearch("");
      }
    }}>
    {selection && item ? <>
      <div className="flex max-h-[35%] flex-wrap items-center gap-1 overflow-auto p-1">
        <ChatHint text={t("doc.list")}><button ref={focus} aria-label={t("doc.list")} type="button" className={control}
          onClick={() => setSelection(undefined)}><ArrowLeft size={16} aria-hidden /></button></ChatHint>
        <bdi title={item.name} className="min-w-0 flex-1 truncate font-medium">{item.name}</bdi>
        <span className="tabular-nums">{position + 1} / {items.length}</span>
        <ChatHint text={t("doc.prev")}><button type="button" className={control} aria-label={t("doc.prev")}
          disabled={position <= 0 || selection.loading} onClick={() => choose(items[position - 1])}>
          <ChevronLeft size={16} aria-hidden /></button></ChatHint>
        <ChatHint text={t("doc.next")}><button type="button" className={control} aria-label={t("doc.next")}
          disabled={position >= items.length - 1 || selection.loading} onClick={() => choose(items[position + 1])}>
          <ChevronRight size={16} aria-hidden /></button></ChatHint>
      </div>
      <div key={selection.index} className="min-h-0 flex-1">
        {selection.value?.type === "grid" ? <GridPage content={selection.value} page={selection.page} sheet={kind === "xlsx"}
          busy={!!selection.loading} turn={(page) => choose(selection.index, page)} /> :
          selection.value ? <Body name={item.name} content={selection.value} /> : <p role="status" className="p-2">{t("doc.load")}</p>}
      </div>
    </> : <>
      <div className="flex flex-wrap items-center gap-2 p-2">
        <Search size={15} aria-hidden />
        <input className="min-w-0 flex-1 rounded-lg bg-[var(--color-surface)] p-2 text-[var(--color-text)] ring-1 ring-current/15"
          placeholder={t("doc.filter")} type="search" value={search} autoComplete="off" aria-label={t("doc.filter")}
          onChange={(e) => setSearch(e.currentTarget.value)} maxLength={256} />
        <span role="status" className="tabular-nums">{t("doc.items", { n: items.length })}</span>
      </div>
      {kind === "sqlite" && <p className="px-2 pb-1 text-[var(--color-muted)]">{t("sqlite.note")}</p>}
      <div ref={menu} className="min-h-0 flex-1 overflow-auto">
        {!items.length && <p className="p-3">{t(list.items.length ? "doc.noMatch" : "doc.empty")}</p>}
        {items.map((index) => {
          const entry = list.items[index];
          return <button type="button" key={index} data-doc-index={index} onClick={() => choose(index)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-current/10">
            <ItemIcon className="shrink-0" size={15} aria-hidden />
            <bdi className="min-w-0 flex-1 break-all">{entry.name}</bdi>
            <span className="shrink-0 tabular-nums text-[var(--color-muted)]">{entry.count !== undefined ? t("doc.rows", { n: entry.count })
              : entry.size === undefined ? null : entry.size < 1024 ? entry.size + " B" : Math.ceil(entry.size / 1024) + " KiB"}</span>
          </button>;
        })}
      </div>
    </>}
  </div>;
}

function GridPage({ content, page, busy, turn, sheet }: {
  content: ReaderGrid; page: number; busy: boolean; turn: (page: number) => void; sheet: boolean;
}) {
  const { t } = useTranslation();
  const { total, pageSize } = content;
  const offset = page * pageSize;
  return <div className="flex h-full min-w-0 flex-col gap-1 px-2 pb-2" aria-busy={busy}>
    <div className="max-h-[45%] shrink-0 space-y-1 overflow-auto">
      {total > 0 && <div className="flex flex-wrap items-center gap-1">
        <span className="mr-auto tabular-nums" role="status">{busy ? t("doc.load")
          : t("doc.rowRange", { first: offset + 1, last: offset + content.rows.length, n: total })}</span>
        {total > pageSize && <>
          <ChatHint text={t("doc.prevRows")}><button type="button" className={control} aria-label={t("doc.prevRows")}
            aria-disabled={busy || !page} onClick={() => { if (!busy && page) turn(page - 1); }}>
            <ChevronLeft size={16} aria-hidden /></button></ChatHint>
          <ChatHint text={t("doc.nextRows")}><button type="button" className={control} aria-label={t("doc.nextRows")}
            aria-disabled={busy || offset + pageSize >= Math.min(TABLE_ROWS, total)}
            onClick={() => { if (!busy && offset + pageSize < Math.min(TABLE_ROWS, total)) turn(page + 1); }}>
            <ChevronRight size={16} aria-hidden /></button></ChatHint>
        </>}
      </div>}
      {sheet && <p>{t("office.values")}</p>}
      {content.missing && <p>{t("office.noValue")}</p>}
      {content.clipped && <p>{t("doc.gridLimit")}</p>}
      {total > pageSize && <p>{t("doc.gridCopy")}</p>}
    </div>
    {!busy && <DocumentGrid key={page} rows={content.rows} columns={content.columns} offset={offset} copyHeaders={!sheet} />}
  </div>;
}

function Body({ name, content }: { name: string; content: Exclude<ReaderContent, ReaderGrid> }): ReactNode {
  const { t } = useTranslation();
  if (content.type === "article") return <DocumentArticle page={content} />;
  if (content.type === "notice") return <p role="status" className="p-3">{t(content.message)}</p>;
  if (content.type === "image") return <ReadOnlyImage name={name} data={content.data} />;
  if (content.separator) return <TablePreview text={content.text} sep={content.separator} clipped={content.clipped} />;
  return <div className="h-full overflow-auto p-3">
    {content.clipped && <p>{t("previewPane.limit")}</p>}
    <pre dir="auto" className="select-text whitespace-pre-wrap break-words text-sm">{content.text || t("zip.blank")}</pre>
  </div>;
}

function ReadOnlyImage({ name, data }: { name: string; data: ArrayBuffer }) {
  const { t } = useTranslation();
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const [natural, setNatural] = useState(false);
  useEffect(() => {
    try {
      const url = URL.createObjectURL(imageBlob(name, data));
      setSrc(url);
      return () => URL.revokeObjectURL(url);
    } catch (failure) { setError(failure instanceof Error && failure.message === "REVIEW_SIZE" ? "fileLimits.image" : "doc.read"); }
  }, [name, data]);
  if (error) return <p role="alert" className="p-3">{t(error)}</p>;
  return <div className="h-full overflow-auto rounded-md bg-black/5">
    {src && <button type="button" onClick={() => setNatural(!natural)} aria-pressed={natural}
      className={natural ? "block" : "block h-full w-full"} aria-label={t("doc.zoom")}>
      {/* 読み込み済みの画像データだけを同じ窓に表示する。 */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img alt={name} src={src} onError={() => setError("doc.read")}
        className={natural ? "block max-w-none" : "mx-auto block h-auto max-h-full max-w-full object-contain"} />
    </button>}
  </div>;
}
