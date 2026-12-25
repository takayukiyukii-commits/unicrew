"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Maximize2, Minimize2, PencilLine, RefreshCw } from "lucide-react";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import { compareLines, displayRows, lineDraft, reviewLines, reviewOptions, reviewRange,
  type ReviewLine, type ReviewRequest, type ReviewRow } from "@/lib/office/line-review";
import { readReview, type FileDiff } from "@/lib/tauri";
import { windowRow } from "@/lib/window-frame";
import type { AppSettings } from "@/lib/types";
import { PreviewFrame, usePreviewSize } from "../PreviewWidth";
import { htmlSample, isHtmlDocument } from "@/lib/office/html-sample";
import { isNotebook } from "@/lib/office/notebook-output";
import { NotebookOutputs } from "./NotebookOutputs";
import { reviewStyle } from "../ReviewSettings";
import { DocumentPanel } from "../documents/FileDocument";
import { documentType } from "@/lib/documents/format";
import { TablePreview } from "../DocumentTable";
import { Markdown } from "../Markdown";
import { Mermaid } from "../MarkdownGraphics";
import { MAX_MARKDOWN, markupKind } from "@/lib/markdown-formats";
import { showToast } from "@/lib/toast";
import { editorSupports, resolveFilePath } from "@/lib/file-link";
import { projectKey } from "@/lib/project-settings";
import { useTranslation } from "@/lib/i18n";
import OpenInEditorButton from "../OpenInEditorButton";
import FileCopyButton from "../FileCopyButton";
import { FileEdit } from "./FileEdit";
import { editKey, getEdit } from "@/lib/office/file-edits";

const PAGE = 80;
const control = "rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium hover:bg-indigo-50 disabled:opacity-50";
type Picked = { side: "before" | "after"; line: ReviewLine; lines?: ReviewLine[] };

export type ReviewMemo = { request: ReviewRequest; picked: Picked; note: string };

function errorKey(error: unknown): OfficeKey {
  const code = String(error);
  if (code.includes("REPOSITORY_CHANGED")) return "repos.changed";
  if (code.includes("BRANCH_CHANGED")) return "changes.retry";
  if (code.includes("REVIEW_BINARY")) return "review.binary";
  if (/REVIEW_SIZE|REVIEW_LINES/.test(code)) return "review.limit";
  return "review.error";
}

type ReviewProps = {
  memo?: ReviewMemo; onMemo: (value?: ReviewMemo) => void;
  request: ReviewRequest; settings: AppSettings; onBack: () => void; onDraft: (text: string, keepReview?:boolean) => boolean;
  sequence?:import("@/lib/office/change-review").ChangeSequence;
  onMove?:(index:number)=>void;
  /** AI が作業中の作業場所。編集は止めずに知らせる。 */
  working?: string | null;
};

export function ReviewPane(props: ReviewProps) {
  const { request, onBack } = props;
  if (!props.memo && request.comparison === "document" && documentType(request.file)) {
    return <DocumentPanel file={request.file} workspace={request.workspace} onBack={onBack} />;
  }
  return <LineReview {...props} />;
}

function LineReview({ request, settings, onBack, onDraft, memo, onMemo, working, sequence, onMove }: ReviewProps) {
  const { t, locale } = useOfficeT();
  const { t: common } = useTranslation();
  const documentOnly = request.comparison === "document";
  const html = isHtmlDocument(request.file);
  const notebook = isNotebook(request.file);
  const markup = markupKind(request.file);
  const table = /\.(csv|tsv)$/i.test(request.file);
  const canPreview = html || notebook || !!markup || table;
  const previewSize = usePreviewSize();
  const [view, setView] = useState<"code" | "before" | "after">(canPreview && documentOnly && !memo ? "after" : "code");
  const [full, setFull] = useState(false);
  const [options, change] = useState(() => reviewOptions(settings));
  const [ignoreEndings, setIgnoreEndings] = useState(true);
  const [page, setPage] = useState(0);
  // 会話へ戻った時は、選択当時の行と書きかけのメモを一緒に復元する。
  const [resumed] = useState(!!memo);
  const [picked, setPicked] = useState<Picked | null>(memo?.picked ?? null);
  const [note, setNote] = useState(memo?.note ?? "");
  const [revision, setRevision] = useState(0);
  const [content, setContent] = useState<FileDiff | null>(null);
  const [error, setError] = useState<OfficeKey | null>(null);
  // 直している途中の、読んだときの全文。書きかけが残っていれば、続きから開く。
  const [editing, setEditing] = useState<string | null>(() =>
    documentOnly && !memo ? getEdit(editKey(request))?.original ?? null : null);
  // 書きかけは別の作業場所の分も開ける。ここの AI が触らない場所では知らせない。
  const busy = !!working && projectKey(working, { caseInsensitive: true }) === projectKey(request.workspace, { caseInsensitive: true });
  const starting = useRef(0);
  const back = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const source = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (editing === null) back.current?.focus({ preventScroll: true });
  }, [editing]);
  useEffect(() => () => { starting.current++; }, []);
  useEffect(() => {
    if (resumed) return;
    let current = true;
    void readReview(request).then((result) => {
      if (current) setContent(result);
    }, (err) => {
      if (current) setError(errorKey(err));
    });
    return () => { current = false; };
  }, [request, revision, resumed]);

  // 読み込んだ時点の本文を使う。ファイルやブランチが後から変わっても、行と見本を混ぜない。
  const preview = editing === null && canPreview && !!content && view !== "code";
  const shown = content && view !== "code" ? (view === "before" ? content.original : content.modified) : "";
  const sample = useMemo(() => {
    if (!content || !html || !preview) return null;
    try {
      return htmlSample(view === "before" ? content.original : content.modified);
    } catch (err) {
      console.warn("HTML の見本を作れませんでした", err);
      return null;
    }
  }, [content, view, html, preview]);

  const mixedEndings = useMemo(() => !!content && !documentOnly &&
    (content.original.includes("\r\n") || content.modified.includes("\r\n")) &&
    (/(^|[^\r])\n/.test(content.original) || /(^|[^\r])\n/.test(content.modified)), [content, documentOnly]);
  const comparison = useMemo(() => {
    if (!content || preview || editing !== null) return null;
    try {
      if (documentOnly) {
        const rows: ReviewRow[] = reviewLines(content.modified).map((after) => ({ after, same: true }));
        return { rows, added: 0, deleted: 0, approximate: false };
      }
      return compareLines(content.original, content.modified, options.ignoreSpaces, ignoreEndings);
    } catch (err) {
      return { error: errorKey(err) };
    }
  }, [content, documentOnly, options.ignoreSpaces, ignoreEndings, preview, editing]);
  const result = comparison && "rows" in comparison ? comparison : null;
  const rows = useMemo(() => result?.rows ? displayRows(result.rows, documentOnly || !!options.expand) : [],
    [result, documentOnly, options.expand]);
  const pages = Math.ceil(rows.length / PAGE);
  const split = !documentOnly && options.layout === "split";
  const failed = error ?? (comparison && "error" in comparison ? comparison.error : null);
  const identical = !documentOnly && result && !result.added && !result.deleted;
  const go = (n: number) => {
    setPage(n);
    if (scroll.current) scroll.current.scrollTop = 0;
  };
  const reread = () => { starting.current++; setContent(null); setError(null); go(0); setRevision((r) => r + 1); };
  // 古い表示を元に直すと、外での変更とぶつかる。押した時点の中身を読み直してから始める。
  const startEdit = async () => {
    const turn = ++starting.current;
    try {
      const fresh = await readReview(request);
      if (turn !== starting.current) return;
      reviewLines(fresh.modified);
      setContent(fresh);
      setEditing(fresh.modified);
    } catch (err) {
      if (turn !== starting.current) return;
      console.warn("編集を始められませんでした", err);
      showToast(t(errorKey(err)), "error");
    }
  };
  const dismiss = () => {
    onMemo();
    if (resumed) { onBack(); return; }
    setPicked(null);
    setNote("");
    if (source.current?.isConnected) source.current.focus();
    else back.current?.focus();
  };
  const pick = (side: Picked["side"], line: ReviewLine, target: HTMLButtonElement) => {
    if (picked) {
      const selection=side===picked.side&&reviewRange(rows.slice(page*PAGE,(page+1)*PAGE),side,picked.line.number,line.number,split);
      if(!selection){showToast(t("review.sameSide"),"error");return;}
      const next={...picked,lines:selection};
      setPicked(next);
      onMemo({request,picked:next,note});
      return;
    }
    source.current = target;
    setPicked({ side, line });
    setNote(t("review.ask"));
  };
  useEffect(() => {
    if (picked && !resumed) { field.current?.focus(); field.current?.select(); }
  }, [picked, resumed]);

  const cell = (item: ReviewLine | undefined, side: Picked["side"], same: boolean) => {
    if (!item) return <span aria-hidden="true" />;
    const before = side === "before";
    const mark = same ? " " : before ? "−" : "+";
    const tone = same ? "bg-white text-slate-800" : reviewStyle(options.colors, before);
    return (
      <button type="button" data-review-line={side + "-" + item.number}
        aria-pressed={!!picked&&side===picked.side&&(picked.lines??[picked.line]).some(x=>x.number===item.number)}
        className={"flex min-w-0 w-full items-start gap-1 border-b border-black/5 py-1 pr-2 text-left hover:underline focus-visible:outline-offset-[-2px] aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-indigo-500 " + tone}
        onClick={(event) => pick(side, item, event.currentTarget)}>
        <span className="sr-only">{t(documentOnly ? "review.file" : before ? "review.before" : "review.after")}</span>
        <span className="min-w-[4ch] shrink-0 select-none text-right tabular-nums">{item.number}</span>
        <span className="w-[1ch] shrink-0 font-bold">{mark}</span>
        <span data-line-text="" className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] [tab-size:4] [unicode-bidi:plaintext]">
          {item.text}
          {item.ending !== "\n" && <span className="ml-1 rounded border border-current px-1 text-[10px]">
            {item.ending ? "CRLF" : t("review.nonewline")}
          </span>}
        </span>
      </button>
    );
  };
  const selected=picked?.lines??(picked?[picked.line]:[]);
  const draft = picked ? lineDraft(request, picked.side, picked.line, note, locale, selected) : null;

  return (
    <section className="unicrew-review flex min-h-0 min-w-0 flex-1 flex-col bg-white text-xs text-slate-900"
      data-full={full} aria-label={documentOnly ? t("review.file") : t("review.title")}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        if (picked) dismiss();
        else if (full) setFull(false);
        else onBack();
      }}>
      <div className="max-h-[46%] space-y-2 overflow-auto border-b p-2">
        <div ref={windowRow} className="flex flex-wrap items-center gap-1">
          <button type="button" ref={back} className={control} onClick={onBack} disabled={!!picked}>
            <ArrowLeft className="mr-1 inline" size={13} />{t("review.back")}
          </button>
          {editing===null && sequence && onMove && sequence.items.length>1 && <div data-change-nav="" className="flex flex-wrap items-center gap-1">
            <button type="button" data-prev-file="" className={control} disabled={!!picked || !sequence.index}
              onClick={()=>onMove(sequence.index-1)}>{t("review.prevFile")}</button>
            <span role="status">{sequence.index+1} / {sequence.items.length}</span>
            <button type="button" data-next-file="" className={control} disabled={!!picked || sequence.index+1>=sequence.items.length}
              onClick={()=>onMove(sequence.index+1)}>{t("review.nextFile")}</button>
          </div>}
          {editing === null && <button type="button" className={control} disabled={!!picked || (!content && !failed)} onClick={reread}>
            <RefreshCw className="mr-1 inline" size={12} />{t("review.again")}
          </button>}
          {documentOnly && content && editing === null && !failed && !picked && !notebook && !request.related && editorSupports(request.file) &&
            <button type="button" data-edit-file="" className={control} onClick={() => void startEdit()}>
              <PencilLine className="mr-1 inline" size={12} aria-hidden />{t("review.edit")}
            </button>}
          {documentOnly && content && <OpenInEditorButton key={request.file} showName disabled={!!picked}
            file={resolveFilePath(request.file, request.workspace)} editor={settings.preferredEditor}
            onError={(error) => {
              console.warn("エディタで開けませんでした", error);
              showToast(common("preferred.failed"), "error");
            }} />}
          {/* 文字コードや大きさでここに出せない資料も、写すことはできる。 */}
          {documentOnly && (content || failed === "review.binary" || failed === "review.limit") && editing === null && <FileCopyButton file={request.file} workspace={request.workspace} disabled={!!picked} />}
          <button type="button" className={control + " ml-auto hidden lg:block"} onClick={() => setFull(!full)}>
            {full ? <Minimize2 size={13} className="mr-1 inline" /> : <Maximize2 size={13} className="mr-1 inline" />}
            {t(full ? "review.small" : "review.full")}
          </button>
        </div>
        <p className="break-all font-semibold"><bdi>{request.file}</bdi></p>
        {!documentOnly && <p>{request.label}</p>}
        {canPreview && content && editing === null && <>
          <div role="group" aria-label={t((markup || table) ? "review.formatView" : notebook ? "notebook.view" : "review.htmlView")} className="flex flex-wrap gap-1">
            {(["code", "before", "after"] as const).map((key) => {
              if (key === "before" && documentOnly) return null;
              return <button key={key} type="button" aria-pressed={view === key}
                className={control + " aria-pressed:border-indigo-600 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-900"}
                disabled={!!picked}
                onClick={() => setView(key)}>
                {t(key === "code" ? documentOnly ? "review.source" : "review.title" :
                  notebook ? documentOnly ? "notebook.saved" : key === "before" ? "notebook.before" : "notebook.after" :
                  documentOnly ? ((markup || table) ? "review.formatSample" : "review.sample") : key === "before" ? "review.beforeSample" : "review.afterSample")}
              </button>;
            })}
          </div>
          {preview && !table && <p className="text-slate-600">{t(markup ? "review.formatHint" : notebook ? "notebook.hint" : "review.sampleHint")}</p>}
        </>}
        {!preview && !documentOnly && result?.rows && <>
          <div className="flex flex-wrap items-center gap-2">
            <select className={control} aria-label={t("review.layout")} value={options.layout ?? ""}
              onChange={(e) => change({ ...options, layout: e.target.value === "split" ? "split" : undefined })}>
              <option value="">{t("review.unified")}</option>
              <option value="split">{t("review.split")}</option>
            </select>
            <label className="flex items-center gap-1"><input type="checkbox" checked={!!options.ignoreSpaces} disabled={!!picked}
              onChange={(e) => { go(0); change({ ...options, ignoreSpaces: e.target.checked }); }} />{t("review.ignore")}</label>
            {mixedEndings && <label className="flex items-center gap-1"><input type="checkbox" checked={ignoreEndings} disabled={!!picked}
              onChange={(e) => { go(0); setIgnoreEndings(e.target.checked); }} />{t("review.endings")}</label>}
            <label className="flex items-center gap-1"><input type="checkbox" checked={!options.expand} disabled={!!picked}
              onChange={(e) => { go(0); change({ ...options, expand: !e.target.checked }); }} />{t("review.fold")}</label>
          </div>
          <p>{result.approximate ? t("review.coarse") : identical ?
            t(content?.original !== content?.modified ? "review.ignored" : "review.equal") :
            t("review.count", { added: result.added, deleted: result.deleted })}</p>
        </>}
        {!preview && !!rows.length && <p className="text-slate-600">{t("review.hint")}</p>}
      </div>
      {editing !== null && <FileEdit request={request} original={editing} busy={busy} colors={options.colors}
        onDone={() => { setEditing(null); reread(); }} />}
      {editing !== null ? null : preview ? <div className="min-h-0 flex-1">
        {table ? <TablePreview key={view} text={shown} sep={/\.tsv$/i.test(request.file) ? "\t" : ","} clipped={false} /> :
        markup ? <div key={view} className="office-md h-full overflow-auto break-words p-3 text-sm leading-relaxed" data-format-preview={markup}>
          {!shown.trim() ? <p>{t("review.noSample")}</p> :
            shown.length > MAX_MARKDOWN ? <p>{t("review.formatLimit")}</p> :
            markup === "mermaid" ? (settings.renderDiagrams === false ? <pre>{shown}</pre> : <Mermaid key={shown} source={shown} />) :
            <Markdown format={settings} components={{
              a: ({ children }) => <span>{children}</span>,
              img: ({ alt }) => <span>{alt}</span>,
            }}>{shown}</Markdown>}
        </div> : notebook ? <NotebookOutputs key={view} body={shown} /> :
          sample ? <PreviewFrame settings={settings} selection={previewSize}>
          <iframe sandbox="" referrerPolicy="no-referrer" className="h-full w-full border-0"
            title={t(documentOnly ? "review.sample" : view === "before" ? "review.beforeSample" : "review.afterSample")}
            srcDoc={sample} />
        </PreviewFrame> : <p role="status" className="p-3 text-amber-900">
          {t((view === "before" ? content.original : content.modified).trim() ? "review.sampleLimit" : "review.noSample")}
        </p>}
      </div> : resumed ? <p role="status" className="p-3 text-amber-900">{t("review.resumed")}</p> :
        failed ? <p role="alert" className="p-3 text-amber-900">{t(failed)}</p> :
        !result ? <p role="status" className="p-3">{t("review.load")}</p> :
        !rows.length && documentOnly ? <p className="p-3">{t("review.empty")}</p> : null}
      {!preview && split && !!rows.length && <div className="grid grid-cols-2 border-b bg-slate-50 p-1 text-center font-medium">
        <span>{t("review.before")}</span><span>{t("review.after")}</span>
      </div>}
      <div ref={scroll} hidden={preview || editing !== null} className="min-h-0 flex-1 overflow-auto">
        <div data-source-lines="">
          {rows.slice(page * PAGE, (page + 1) * PAGE).map((row, i) => {
            if ("folded" in row) return <button key={i} type="button" disabled={!!picked}
              className="w-full bg-indigo-50 py-2 text-center text-indigo-800 underline" onClick={() => {
                const index = page * PAGE + i;
                const start = rows.slice(0, index).reduce((n, r) => n + ("folded" in r ? r.folded : 1), 0);
                change({ ...options, expand: true });
                go(Math.floor(start / PAGE));
              }}>{t("review.gap", { n: row.folded })}</button>;
            return split ?
              <div key={i} className="grid grid-cols-2 divide-x bg-slate-100">{cell(row.before, "before", row.same)}{cell(row.after, "after", row.same)}</div> :
              <div key={i}>{!row.same && row.before && cell(row.before, "before", false)}{row.after && cell(row.after, "after", row.same)}</div>;
          })}
        </div>
      </div>
      {!preview && pages > 1 && <div className="flex items-center justify-between border-t p-1">
        <button className={control} type="button" disabled={page === 0 || !!picked} onClick={() => go(page - 1)}>{t("review.prev")}</button>
        <span aria-live="polite">{t("review.page", { n: page + 1, total: pages })}</span>
        <button className={control} type="button" disabled={page + 1 >= pages || !!picked} onClick={() => go(page + 1)}>{t("review.next")}</button>
      </div>}
      {picked && <div className="max-h-[55%] space-y-2 overflow-auto border-t bg-slate-50 p-2">
        <p data-picked-lines="" className="max-h-28 overflow-auto whitespace-pre-wrap break-all"><strong>{t(documentOnly ? "review.file" : picked.side === "before" ? "review.before" : "review.after")} {selected[0].number}
          {selected.length>1&&"–"+selected.at(-1)!.number}</strong>{" · "}<bdi>{selected.map(x=>x.text).join("\n")}</bdi></p>
        <label className="block">{t("review.note")}
          <textarea ref={field} className="mt-1 block w-full resize-y rounded border bg-white p-2" rows={2}
            value={note} onChange={(e) => {
              setNote(e.target.value);
              onMemo({ request, picked, note: e.target.value });
            }} />
        </label>
        <p role="status">{t(draft ? "review.confirm" : "review.invalid")}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-add-review="" className="rounded-md bg-indigo-600 px-3 py-2 font-bold text-white disabled:opacity-50"
            disabled={!draft} onClick={() => {
              if (!draft || !onDraft(draft,!documentOnly)) { showToast(t("review.lost"), "error"); return; }
              if(documentOnly){onMemo();onBack();}else dismiss();
            }}>{t("review.add")}</button>
          <button type="button" className={control} onClick={dismiss}>{t("review.cancel")}</button>
        </div>
      </div>}
    </section>
  );
}
