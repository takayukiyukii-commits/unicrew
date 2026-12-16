"use client";

// T3 Code 64fe9a63 apps/web/src/components/files/PdfViewer.tsx の上限、検索と最初の一致への移動。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy, PageViewport, RenderTask } from "pdfjs-dist";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Search } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { openPdf, PDF_MAX_PAGES, PDF_SEARCH_BYTES, pdfSize, pdfText } from "@/lib/documents/pdf";
import { pdfFindIncludes, pdfFindMatchRuns } from "@/lib/documents/pdf-find";
import { ChatHint } from "../office/ChatHint";
import { DocumentPassword, type UnlockRequest } from "./DocumentPassword";

const field = "min-w-0 rounded-md bg-[var(--color-surface)] p-1.5 text-[var(--color-text)]";

export function PdfPreview({ bytes }: { bytes: ArrayBuffer }) {
  const { t } = useTranslation();
  const [document, setDocument] = useState<PDFDocumentProxy>();
  const [failure, setFailure] = useState("");
  const [request, setRequest] = useState<UnlockRequest>();
  const [attempt, setAttempt] = useState(0);
  const cancel = useRef<() => void>(() => {});
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    function stop(reason: string) {
      if (signal.aborted) return;
      clearTimeout(timer);
      controller.abort();
      setRequest(undefined);
      setFailure(reason);
      setDocument(undefined);
    }
    cancel.current = () => stop("doc.locked");
    const timeout = () => { timer = window.setTimeout(() => stop("doc.slow"), 20_000); };
    const fail = () => stop("doc.read");
    setFailure("");
    timeout();
    void openPdf(bytes, signal, fail).then(({ task, wrong }) => {
      task.onPassword = (unlock: (password: string) => void, reason: number) => {
        if (signal.aborted) return;
        clearTimeout(timer);
        setRequest({ wrong: reason === wrong, submit(value) {
          if (signal.aborted) return;
          setRequest(undefined);
          timeout();
          unlock(value);
        } });
      };
      return task.promise;
    }).then((doc) => {
      if (signal.aborted) return;
      clearTimeout(timer);
      if (!doc.numPages || doc.numPages > PDF_MAX_PAGES) stop("fileLimits.pdf");
      else setDocument(doc);
    }, (err) => stop(err?.message === "REVIEW_SIZE" ? "fileLimits.pdf" : "doc.read"));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [bytes, attempt]);
  if (request) return <DocumentPassword request={request} onCancel={() => cancel.current()} />;
  if (failure) return <p role="alert" className="p-3 text-sm">{t(failure)}{" "}
    {failure !== "fileLimits.pdf" && <button type="button" className="underline" onClick={() => setAttempt(attempt + 1)}>{t("common.retry")}</button>}
  </p>;
  if (!document) return <p role="status" className="p-3 text-sm">{t("doc.load")}</p>;
  return <Pages key={attempt} doc={document} />;
}

type Find = { matches: number[]; checked: number; partial: boolean; done: boolean };
const empty: Find = { matches: [], checked: 0, partial: false, done: false };

function usePdfSearch(doc: PDFDocumentProxy, query: string, move: (n: number) => void) {
  const [results, setResults] = useState<Find>(empty);
  const [cache] = useState(() => new Map<number, string>());
  useEffect(() => {
    setResults(empty);
    if (!query) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      const deadline = window.setTimeout(() => {
        controller.abort();
        setResults((value) => ({ ...value, partial: true, done: true }));
      }, 30_000);
      signal.addEventListener("abort", () => clearTimeout(deadline), { once: true });
      const matches: number[] = [];
      let checked = 0;
      let used = 0;
      let partial = false;
      const encoder = new TextEncoder();
      for (let n = 1; n <= doc.numPages; n++) {
        if (signal.aborted) return;
        let text = cache.get(n);
        if (text === undefined) {
          try {
            const page = await doc.getPage(n);
            if (signal.aborted) return;
            text = (await pdfText(page, signal)).text;
          } catch {
            if (signal.aborted) return;
            partial = true;
          }
        }
        if (signal.aborted) return;
        if (text !== undefined) {
          used += encoder.encode(text).byteLength;
          if (used > PDF_SEARCH_BYTES) { partial = true; break; }
          cache.set(n, text);
          if (pdfFindIncludes(text, query)) {
            matches.push(n);
            if (matches.length === 1) move(n);
          }
        }
        checked = n;
        if (checked % 12 === 0 || (matches.length === 1 && matches[0] === n)) {
          setResults({ matches: [...matches], checked, partial, done: false });
          await new Promise((resolve) => window.setTimeout(resolve, 0));
        }
      }
      clearTimeout(deadline);
      if (!signal.aborted) setResults({ matches, checked, partial, done: true });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [doc, query, cache, move]);
  return results;
}

function Pages({ doc }: { doc: PDFDocumentProxy }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const total = doc.numPages;
  const move = useCallback((n: number) => {
    if (n >= 1 && n <= total && Number.isInteger(n)) setPage(n);
  }, [total]);
  const { matches, partial, checked, done } = usePdfSearch(doc, search, move);
  function find(backwards: boolean) {
    const n = backwards ? matches.findLast((n) => n < page) ?? matches.at(-1)
      : matches.find((n) => n > page) ?? matches[0];
    if (n) move(n);
  }
  function button(name: string, action: () => void, disabled: boolean, Icon: typeof ChevronLeft) {
    const label = t("pdf." + name);
    return <ChatHint text={label}><button type="button" aria-label={label} data-pdf={name}
      disabled={disabled} onClick={action} className="rounded-lg p-1.5 hover:bg-current/10 disabled:opacity-40">
      <Icon size={16} aria-hidden />
    </button></ChatHint>;
  }
  return <div data-pdf-preview="" className="flex h-full min-w-0 flex-col gap-1 text-xs text-[var(--color-text)]"
    onKeyDown={(e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && !e.altKey) {
        e.preventDefault(); e.stopPropagation(); input.current?.select();
      }
    }}>
    <div className="flex max-h-[45%] flex-wrap items-center gap-1 overflow-auto p-1">
      <div className="flex items-center gap-0.5">
        {button("prev", () => move(page - 1), page === 1, ChevronLeft)}
        <input key={page} className={field + " w-16 tabular-nums"} aria-label={t("pdf.page")} type="number"
          min={1} max={total} defaultValue={page} onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }}
          onBlur={(e) => {
            const n = e.currentTarget.valueAsNumber;
            if (!e.currentTarget.validity.valid || !n) e.currentTarget.value = String(page);
            else move(n);
          }} />
        <span aria-hidden className="tabular-nums">/ {total}</span>
        {button("next", () => move(page + 1), page === total, ChevronRight)}
      </div>
      <select aria-label={t("doc.zoom")} value={zoom} className={field} onChange={(e) => setZoom(Number(e.target.value))}>
        <option value={0}>{t("pdf.fit")}</option>
        {[0.5, 0.75, 1, 1.5, 2, 3].map((n) => <option key={n} value={n}>{n * 100}%</option>)}
      </select>
      <div className="flex min-w-0 max-w-sm flex-[1_1_13rem] items-center gap-0.5">
        <Search className="mx-1 shrink-0" size={14} aria-hidden />
        <input ref={input} type="search" className={field + " flex-1"} maxLength={256} autoComplete="off"
          aria-label={t("pdf.find")} placeholder={t("pdf.find")} value={query}
          onCompositionEnd={(e) => setSearch(e.currentTarget.value.trim())}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            if (!(e.nativeEvent as InputEvent).isComposing) setSearch(e.currentTarget.value.trim());
          }} onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") { e.preventDefault(); find(e.shiftKey); }
            if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); setQuery(""); setSearch(""); }
          }} />
        {button("before", () => find(true), !matches.length, ChevronUp)}
        {button("after", () => find(false), !matches.length, ChevronDown)}
      </div>
      <span role="status" className="px-1 tabular-nums">
        <span className="sr-only">{t("pdf.pageOf", { page, total })} </span>
        {search && (done ? t("pdf.matches", { count: matches.length }) : t("pdf.scanning", { count: checked, total }))}
        {search && partial && " " + t("pdf.partial")}
      </span>
    </div>
    <Sheet key={page} doc={doc} number={page} zoom={zoom} query={search} />
  </div>;
}

// 用紙の向きも考慮し、検索結果を原文の文字列ごとに重ねる。
function highlight(item: TextItem, view: PageViewport) {
  const [dx, dy, , , x, y] = item.transform;
  const [left, top] = view.convertToViewportPoint(x, y);
  const [endX, endY] = view.convertToViewportPoint(x + dx, y + dy);
  const angle = Math.atan2(endY - top, endX - left);
  const width = item.width * view.scale;
  const height = item.height * view.scale;
  if (![left, top, width, height, angle].every(Number.isFinite) || width <= 0 || height <= 0) return;
  return { left, top, width, height, transformOrigin: "top left", transform: `rotate(${angle}rad) translateY(-85%)` };
}

function Sheet({ doc, number, zoom, query }: { doc: PDFDocumentProxy; number: number; zoom: number; query: string }) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [available, setAvailable] = useState(0);
  const [page, setPage] = useState<PDFPageProxy>();
  const [view, setView] = useState<PageViewport>();
  const [items, setItems] = useState<TextItem[]>([]);
  const [failure, setFailure] = useState(false);
  const matches = useMemo(() => pdfFindMatchRuns(items.map((item) => item.str + (item.hasEOL ? "\n" : "")), query), [items, query]);
  useEffect(() => {
    const el = area.current!;
    const update = () => setAvailable(el.clientWidth);
    const observer = new ResizeObserver(update);
    observer.observe(el);
    update();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let opened: PDFPageProxy | undefined;
    void doc.getPage(number).then(async (current) => {
      if (signal.aborted) return;
      opened = current;
      setPage(current);
      const content = await pdfText(current, signal);
      if (!signal.aborted) setItems(content.items);
    }).catch(() => {
      if (!signal.aborted && !opened) setFailure(true);
      // 文字がない場合や文字数の上限を超えた場合は紙面を残す。
    });
    return () => { controller.abort(); opened?.cleanup(); };
  }, [doc, number]);
  useEffect(() => {
    if (!available || !page) return;
    const el = canvas.current!;
    let render: RenderTask | undefined;
    let active = true;
    setFailure(false);
    setView(undefined);
    const timer = window.setTimeout(() => { active = false; render?.cancel(); setFailure(true); }, 20_000);
    try {
      const { width, height } = page.getViewport({ scale: 1 });
      const dims = pdfSize(width, height, available, zoom, window.devicePixelRatio || 1);
      const viewport = page.getViewport({ scale: dims.scale });
      el.width = dims.width;
      el.height = dims.height;
      el.style.width = viewport.width + "px";
      el.style.height = viewport.height + "px";
      render = page.render({ canvas: el, viewport, transform: [dims.ratio, 0, 0, dims.ratio, 0, 0] });
      void render.promise.then(() => {
        if (active) setView(viewport);
      }, () => { if (active) setFailure(true); }).finally(() => clearTimeout(timer));
    } catch {
      clearTimeout(timer);
      setFailure(true);
    }
    return () => { active = false; clearTimeout(timer); render?.cancel(); el.width = 0; el.height = 0; };
  }, [page, available, zoom]);
  return <>
    <div ref={area} tabIndex={0} className="relative min-h-0 flex-1 overflow-auto rounded-lg bg-black/10"
      aria-label={t("pdf.pageOf", { page: number, total: doc.numPages })}>
      {!view && <p className="p-3" role={failure ? "alert" : "status"}>{t(failure ? "pdf.noPage" : "doc.load")}</p>}
      <div hidden={!view} className="relative mx-auto w-fit overflow-hidden">
        <canvas ref={canvas} className="block max-w-none" role="img" aria-label={t("pdf.pageOf", { page: number, total: doc.numPages })} />
        {view && query && items.map((item, i) => {
          const style = matches[i] && highlight(item, view);
          return style ? <span aria-hidden data-pdf-hit="" key={i} style={style} className="pointer-events-none absolute bg-amber-300/50 mix-blend-multiply" /> : null;
        })}
      </div>
    </div>
    <details className="max-h-[40%] overflow-auto p-1">
      <summary className="cursor-pointer font-medium">{t("pdf.text")}</summary>
      <p className="select-text whitespace-pre-wrap break-words p-1 text-sm">
        {items.length ? items.map((item, i) => {
          const text = item.str + (item.hasEOL ? "\n" : "");
          return matches[i] ? <mark key={i}>{text}</mark> : text;
        }) : t("pdf.noText")}
      </p>
    </details>
  </>;
}
