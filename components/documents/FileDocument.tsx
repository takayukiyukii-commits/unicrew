"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { ArrowLeft, Maximize2, Minimize2, RefreshCw } from "lucide-react";
import { askUser } from "@/lib/ask-user";
import { documentType } from "@/lib/documents/format";
import { useTranslation } from "@/lib/i18n";
import { getMarks, putMarks, type ImageMarks } from "@/lib/office/file-edits";
import { useOfficeT } from "@/lib/office/i18n";
import type { ReviewRequest } from "@/lib/office/line-review";
import { readDocumentPreview } from "@/lib/tauri";
import FileCopyButton from "../FileCopyButton";

const IndexedDocument = dynamic(() => import("./IndexedDocument").then((m) => m.IndexedDocument), { ssr: false });
const FontPreview = dynamic(() => import("./FontPreview").then((m) => m.FontPreview), { ssr: false });
const PdfPreview = dynamic(() => import("./PdfPreview").then((m) => m.PdfPreview), { ssr: false });
const ImagePreview = dynamic(() => import("./ImagePreview").then((m) => m.ImagePreview), { ssr: false });

export function useDocumentEdits() {
  const dirty = useRef(false);
  const { t } = useTranslation();
  const noteEdits = useCallback((value: boolean) => { dirty.current = value; }, []);
  /** kept は、画面には出ていない書き込みが残っているとき。 */
  const mayLeave = useCallback(async (kept = false) => !(kept || dirty.current) ||
    await askUser(t("doc.leave"), { ok: t("doc.leaveYes"), cancel: t("doc.leaveNo") }), [t]);
  const marked = useCallback(() => dirty.current, []);
  return { noteEdits, mayLeave, marked };
}

export function FileDocument({ file, workspace, onDirty, marks, onMarks }: {
  file: string; workspace: string | null; onDirty: (value: boolean) => void;
  /** 画像への、保存前の書き込みの続き */
  marks?: ImageMarks; onMarks?: (marks?: ImageMarks) => void;
}) {
  const { t } = useTranslation();
  const [data, setData] = useState<ArrayBuffer>();
  const [error, setError] = useState("");
  const kind = documentType(file);
  useEffect(() => {
    let alive = true;
    setData(undefined);
    setError("");
    void readDocumentPreview(file, workspace).then((bytes) => {
      if (alive) setData(bytes);
    }, (cause) => {
      if (!alive) return;
      const limit = String(cause).includes("REVIEW_SIZE");
      setError(limit && kind ? `fileLimits.${kind}` : "doc.read");
    });
    return () => { alive = false; };
  }, [file, workspace, kind]);
  if (error) return <div className="space-y-2 p-3 text-sm" role="alert">
    <p>{t(error)}</p>
    {error === "fileLimits." + kind && (kind === "docx" || kind === "xlsx" || kind === "pptx" || kind === "epub") &&
      <p>{t("fileLimits.packed")} {t("fileLimits.zip")}</p>}
  </div>;
  if (!data) return <p className="p-3 text-sm" role="status">{t("doc.load")}</p>;
  if (kind && kind !== "font" && kind !== "pdf" && kind !== "image") return <IndexedDocument kind={kind} bytes={data} />;
  if (kind === "font") return <FontPreview file={file} bytes={data} />;
  if (kind === "pdf") return <PdfPreview bytes={data} />;
  if (kind === "image") return <ImagePreview file={file} bytes={data} onDirty={onDirty} kept={marks} onMarks={onMarks} />;
  return <p role="alert">{t("doc.read")}</p>;
}

export function DocumentPanel({ request, onBack }: { request: ReviewRequest; onBack: () => void }) {
  const { file, workspace } = request;
  const { t } = useOfficeT();
  const [full, setFull] = useState(false);
  const [revision, setRevision] = useState(0);
  const back = useRef<HTMLButtonElement>(null);
  const { mayLeave, noteEdits, marked } = useDocumentEdits();
  useEffect(() => { back.current?.focus({ preventScroll: true }); }, []);
  // 会話を移っても、ほかの資料を開いても、画像への書き込みは残す。消すのは、本人が「保存せずに閉じる」を選んだとき。
  const noteMarks = useCallback((marks?: ImageMarks) => putMarks(request, marks), [request]);
  const leave = async (go: () => void) => {
    if (!await mayLeave(!!getMarks(request))) return;
    putMarks(request);
    go();
  };
  const close = () => void leave(onBack);
  // 画像を読めていない間は、残してある書き込みが画面に出ていない。読み直すだけなら、聞かずにそのまま残す。
  const again = () => {
    const read = () => setRevision((r) => r + 1);
    if (marked()) void leave(read);
    else read();
  };
  return <section className="unicrew-review flex min-h-0 min-w-0 flex-1 flex-col gap-2 text-xs"
    data-full={full} aria-label={t("review.file")} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (full) setFull(false);
      else close();
    }}>
    <header className="max-h-[30%] overflow-auto px-2 pt-2">
      <div className="flex flex-wrap items-center gap-1 [&_button]:rounded-lg [&_button]:p-1.5 [&_button:hover]:underline">
        <button type="button" ref={back} onClick={close}><ArrowLeft size={13} className="mr-1 inline" aria-hidden />{t("review.back")}</button>
        <button type="button" onClick={again}>
          <RefreshCw size={13} className="mr-1 inline" aria-hidden />{t("review.again")}
        </button>
        <FileCopyButton key={file} file={file} workspace={workspace} marked={marked} />
        <button type="button" className="ml-auto hidden lg:block" onClick={() => setFull(!full)}>
          {full ? <Minimize2 size={13} className="mr-1 inline" aria-hidden /> : <Maximize2 size={13} className="mr-1 inline" aria-hidden />}
          {t(full ? "review.small" : "review.full")}
        </button>
      </div>
      <p className="truncate font-medium" title={file}><bdi>{file.split(/[\\/]/).pop()}</bdi></p>
    </header>
    <div className="min-h-0 flex-1">
      <FileDocument key={JSON.stringify([workspace, file, revision])} file={file} workspace={workspace} onDirty={noteEdits}
        marks={getMarks(request)} onMarks={noteMarks} />
    </div>
  </section>;
}
