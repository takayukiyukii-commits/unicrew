"use client";

import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import type { CaptureFeedback } from "@/lib/office/capture-feedback";
import { cropBetween, type Crop, type Point } from "@/lib/office/window-shot";

type Props = {
  image: HTMLCanvasElement;
  feedback?: CaptureFeedback;
  busy: boolean;
  add: (crop: Crop) => void;
  cancel: () => void;
};

export function WindowCrop({ image, feedback, busy, add, cancel }: Props) {
  const { t } = useOfficeT();
  const { width, height } = image;
  const full = { x: 0, y: 0, width, height };
  const [area, setArea] = useState<Crop | null>(full);
  const [dragging, setDragging] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const start = useRef<{ id: number; point: Point; previous: Crop | null } | null>(null);
  const help = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    canvas.current!.getContext("2d")!.drawImage(image, 0, 0);
    help.current?.focus();
  }, [image]);

  const point = (e: PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - box.left) * width / box.width, y: (e.clientY - box.top) * height / box.height };
  };
  const move = (e: PointerEvent) => {
    const from = start.current;
    if (from && from.id === e.pointerId) setArea(cropBetween(image, from.point, point(e)));
  };
  const interrupt = (e: PointerEvent) => {
    if (start.current?.id !== e.pointerId) return;
    setArea(start.current.previous);
    start.current = null;
    setDragging(false);
  };

  const { x, y, width: w, height: h } = area ?? full;
  const right = x + w;
  const bottom = y + h;
  const edge = (label: "left" | "top" | "right" | "bottom", min: number, max: number, value: number, adjust: (n: number) => Crop) =>
    <label className="flex flex-wrap items-center justify-between gap-2">
      {t(`capture.${label}`)}
      <input type="range" className="min-w-0 flex-1" min={min} max={max} value={value}
        disabled={busy || dragging} onChange={(e) => setArea(adjust(e.target.valueAsNumber))} />
      <span className="w-10 text-right tabular-nums">{value}</span>
    </label>;
  return <div className="space-y-3 overflow-y-auto p-1 text-[13px]" data-window-crop="">
    <p ref={help} tabIndex={-1} className="outline-none" role="status">{t("capture.review")}</p>
    <div className="relative mx-auto touch-none select-none overflow-hidden rounded-sm"
      data-capture-flash={feedback?.flash} data-capture-motion={feedback?.animate}
      style={{ width: `min(100%, ${36 * width / height}dvh, ${width}px)` }}>
      <canvas ref={canvas} width={width} height={height} className="block h-auto w-full cursor-crosshair"
        role="img" aria-label={t("capture.image")}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || start.current || busy) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { id: e.pointerId, point: point(e), previous: area };
          setDragging(true);
          setArea(null);
        }}
        onPointerMove={move}
        onPointerUp={(e) => {
          if (start.current?.id !== e.pointerId) return;
          move(e);
          start.current = null;
          setDragging(false);
        }}
        onPointerCancel={interrupt} onLostPointerCapture={interrupt} />
      {area && <span aria-hidden className="pointer-events-none absolute border-2 border-white"
        style={{ left: 100 * x / width + "%", top: 100 * y / height + "%", width: 100 * w / width + "%",
          height: 100 * h / height + "%", boxShadow: "0 0 0 9999px rgb(0 0 0 / 60%), inset 0 0 0 1px #222" }} />}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-1">
      <span>{area ? `${w} × ${h} px` : t("capture.empty")}</span>
      <button className="p-1 underline" type="button" disabled={busy || dragging} onClick={() => setArea(full)}>{t("capture.full")}</button>
    </div>
    <details>
      <summary className="cursor-pointer font-medium">{t("capture.adjust")}</summary>
      <div className="mt-2 space-y-2">
        {edge("left", 0, right - 1, x, (n) => ({ x: n, y, width: right - n, height: h }))}
        {edge("top", 0, bottom - 1, y, (n) => ({ x, y: n, width: w, height: bottom - n }))}
        {edge("right", x + 1, width, right, (n) => ({ x, y, width: n - x, height: h }))}
        {edge("bottom", y + 1, height, bottom, (n) => ({ x, y, width: w, height: n - y }))}
      </div>
    </details>
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className="rounded-lg px-3 py-2" onClick={cancel}>{t("setup.cancel")}</button>
      <button type="button" className="rounded-lg bg-[var(--color-text)] px-3 py-2 font-semibold text-[var(--color-surface)] disabled:opacity-50"
        disabled={busy || !area || dragging} onClick={() => area && add(area)}>{t("capture.add")}</button>
    </div>
  </div>;
}
