"use client";

import Image from "next/image";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Expand, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { drawDiagram, type RenderedDiagram } from "@/lib/diagram-queue";
import { diagramFits, mathFits } from "@/lib/markdown-formats";

function ZoomDiagram({ image, close }: { image: RenderedDiagram; close: () => void }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const current = dialog.current!;
    current.showModal();
    return () => current.close();
  }, []);
  return <dialog ref={dialog} onKeyDown={(e) => { if (e.key === "Escape") e.stopPropagation(); }} aria-label={t("format.diagram")} onCancel={(e) => { e.preventDefault(); close(); }}
    className="fixed inset-0 m-auto max-h-[94dvh] max-w-[94vw] flex-col overflow-hidden rounded-2xl bg-[var(--color-surface)] p-3 text-[var(--color-text)] backdrop:bg-black/35 open:flex">
    <div className="mb-2 flex flex-wrap items-center justify-end gap-2 text-xs">
      <label className="flex flex-wrap items-center gap-2">
        {t("format.zoom")}
        <input type="range" min={0.5} max={3} step={0.25} value={scale}
          onChange={(event) => setScale(event.target.valueAsNumber)} />
        {Math.round(scale * 100)}%
      </label>
      <button type="button" className="rounded-lg p-2" onClick={close} aria-label={t("common.close")}><X size={16} aria-hidden /></button>
    </div>
    <div className="overflow-auto rounded-lg" style={{ backgroundColor: "#fff" }} tabIndex={0}>
      <Image unoptimized width={image.width} height={image.height} alt={t("format.diagram")} src={image.src}
        className="!m-0 !max-w-none" style={{ width: image.width * scale, height: "auto" }} />
    </div>
  </dialog>;
}

export function Mermaid({ source }: { source: string }) {
  const { t } = useTranslation();
  const [image, setImage] = useState<RenderedDiagram>();
  const [zoom, setZoom] = useState(false);
  const [issue, setIssue] = useState<"format.diagramLimit" | "format.diagramFailed" | null>(
    () => diagramFits(source) ? null : "format.diagramLimit",
  );
  const [attempt, setAttempt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!diagramFits(source)) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const render = () => {
      void drawDiagram(source, signal).then((value) => {
        if (!signal.aborted) setImage(value);
      }, (error) => {
        if (!signal.aborted) setIssue(error instanceof Error && error.message === "limit" ? "format.diagramLimit" : "format.diagramFailed");
      });
    };
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === "undefined") render();
    else {
      observer = new IntersectionObserver((entries) => {
        if (!signal.aborted && entries.some((entry) => entry.isIntersecting)) {
          observer?.disconnect();
          render();
        }
      }, { rootMargin: "300px" });
      observer.observe(root.current!);
    }
    return () => { controller.abort(); observer?.disconnect(); };
  }, [source, attempt]);
  return <div ref={root} data-mermaid="" className="my-2 min-w-0 max-w-full">
    {image && !issue ? <button type="button" className="relative block w-full cursor-zoom-in rounded-lg p-1" style={{ backgroundColor: "#fff" }}
      aria-label={t("format.expand")} onClick={() => setZoom(true)}>
      <Image unoptimized width={image.width} height={image.height} alt={t("format.diagram")} src={image.src}
        onError={() => setIssue("format.diagramFailed")} className="!mx-auto !my-0 h-auto max-h-96 max-w-full object-contain" />
      <Expand size={16} className="absolute right-1 top-1 box-content rounded bg-white/85 p-1 text-slate-800" aria-hidden />
    </button> : <p className="text-xs">{t(issue ?? "format.drawing")}{" "}
      {issue === "format.diagramFailed" && <button type="button" className="underline" onClick={() => {
        setImage(undefined);
        setIssue(null);
        setAttempt((n) => n + 1);
      }}>{t("format.retry")}</button>}</p>}
    <details open={!!issue} className="mt-1 text-xs">
      <summary className="cursor-pointer">{t("format.source")}</summary>
      <pre className="max-h-60 overflow-auto"><code>{source}</code></pre>
    </details>
    {zoom && image && <ZoomDiagram image={image} close={() => setZoom(false)} />}
  </div>;
}

export function Formula({ tex, source, block }: { tex: string; source: string; block: boolean }) {
  const { t } = useTranslation();
  const target = useRef<HTMLSpanElement>(null);
  const [mode, setMode] = useState<"text" | "ok" | "error">("text");
  const [show, setShow] = useState(false);
  const id = useId();
  useEffect(() => {
    const output = target.current!;
    if (!mathFits(tex)) { setMode("error"); return; }
    let live = true;
    void import("katex").then(({ default: katex }) => {
      if (!live) return;
      // 標準の数式要素のみ。外部の画像とリンク、独自の命令、共有マクロを使わない。
      katex.render(tex, output, { output: "mathml", displayMode: block, throwOnError: true,
        strict: "error", trust: false, maxSize: 16, maxExpand: 500, macros: {} });
      if (!output.querySelector("math")) throw Error("math");
      setMode("ok");
    }).catch(() => { if (live) setMode("error"); });
    return () => { live = false; output.replaceChildren(); };
  }, [block, tex]);
  return <span data-formula={mode} className={block ? "my-2 block max-w-full overflow-auto text-center" : "inline"}>
    <span ref={target} title={!block ? source : undefined} hidden={mode !== "ok"} />
    {mode === "ok" && block && <button type="button" className="mt-1 inline-flex items-center gap-1 text-xs"
      aria-expanded={show} aria-controls={id} onClick={() => setShow(!show)}>
      <ChevronDown size={13} aria-hidden />{t("format.source")}
    </button>}
    <code id={id} hidden={mode === "ok" && !show} className={block ? "whitespace-pre-wrap text-left" : ""}
      title={mode === "error" ? t("format.formulaFailed") : undefined}>{source}</code>
  </span>;
}
