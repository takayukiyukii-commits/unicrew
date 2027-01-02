"use client";

// T3 Code 64fe9a63 apps/web/src/components/chat/ImageAnnotationOverlay.tsx の原寸座標と線の保存。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ArrowUpRight, Minus, PenLine, Redo2, SquareDashed, Undo2 } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { INKS, MAX_MARKS, TOOLS, keyboardPoint, markAt, paintImage, startStroke, within,
  type Drawing, type Ink, type Mark, type Point, type Size, type Tool } from "@/lib/documents/annotation";
import { imageBlob, imageDimensions } from "@/lib/documents/image";
import type { ImageMarks } from "@/lib/office/file-edits";
import { ChatHint } from "../office/ChatHint";

const tools = { draw: PenLine, arrow: ArrowUpRight, line: Minus, region: SquareDashed };
const control = "rounded-lg p-1.5 hover:underline disabled:opacity-40 aria-pressed:bg-[var(--color-text)] aria-pressed:text-[var(--color-surface)]";
const select = "max-w-full rounded-md bg-[var(--color-surface)] p-1.5 text-[var(--color-text)]";

function InkPath({ item }: { item: Mark }) {
  return <g stroke={INKS[item.ink]} strokeWidth={item.width} fill={item.region ? INKS[item.ink] + "26" : "none"}
    strokeLinecap="round" strokeLinejoin="round">
    {item.paths.map((path, i) => <path key={i} d={path} />)}
  </g>;
}

export function ImagePreview({ file, bytes, onDirty, kept, onMarks }: {
  file: string; bytes: ArrayBuffer; onDirty: (value: boolean) => void;
  /** 前に開いたときの、保存前の書き込み。 */
  kept?: ImageMarks;
  /** 保存前の書き込みが変わった。無くなったら undefined。 */
  onMarks?: (marks?: ImageMarks) => void;
}) {
  const { t, locale } = useTranslation();
  const [src, setSrc] = useState("");
  const [size, setSize] = useState<Size>();
  const [failure, setFailure] = useState("");
  const area = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<Size>();
  const [zoom, setZoom] = useState(0);
  const [editing, setEditing] = useState(!!kept);
  const [tool, setTool] = useState<Tool>("draw");
  const [ink, setInk] = useState<Ink>("red");
  const [marks, setMarks] = useState<Mark[]>(kept?.marks ?? []);
  const [removed, setRemoved] = useState<Mark[]>([]);
  const [saved, setSaved] = useState<Mark[]>(kept?.saved ?? []);
  const [ghost, setGhost] = useState<Mark | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const draft = useRef<(Drawing & { pointer: number | null }) | null>(null);
  const help = useId();
  const unsaved = marks.length !== saved.length || marks.some((mark, i) => mark !== saved[i]);
  const dirty = !!ghost || unsaved;

  useLayoutEffect(() => { onDirty(dirty || busy); }, [onDirty, dirty, busy]);
  useLayoutEffect(() => () => onDirty(false), [onDirty]);
  useLayoutEffect(() => { onMarks?.(unsaved ? { marks, saved } : undefined); }, [onMarks, unsaved, marks, saved]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    let url: string;
    try {
      url = URL.createObjectURL(imageBlob(file, bytes));
      setSrc(url);
    } catch (err) {
      setFailure(String(err).includes("REVIEW_SIZE") ? "fileLimits.image" : "doc.read");
      return;
    }
    return () => URL.revokeObjectURL(url);
  }, [bytes, file]);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const update = () => setView({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const scale = !size || !view ? 1 : zoom || Math.min(1, view.width / size.width, view.height / size.height);
  const thickness = Math.max(1, Math.min(80, 3 / Math.max(0.01, scale)));

  function at(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return within({ x: (event.clientX - rect.left) * size!.width / rect.width,
      y: (event.clientY - rect.top) * size!.height / rect.height }, size!);
  }
  function cancel() {
    draft.current = null;
    setGhost(null);
  }
  function begin(point: Point, pointer: number | null) {
    if (!size || !editing || busy || draft.current) return false;
    if (marks.length >= MAX_MARKS) { setMessage("image.count"); return false; }
    setMessage("");
    draft.current = { pointer, tool, ink, width: thickness, paths: [], stroke: startStroke(point) };
    return true;
  }
  function move(point: Point, done: boolean) {
    if (!draft.current || !size) return;
    const item = markAt(draft.current, point, size);
    if (!done) { setGhost(item); return; }
    if (item) {
      setMarks((all) => [...all, item]);
      setRemoved([]);
    }
    cancel();
  }
  function undo(forward: boolean) {
    cancel();
    setMessage("");
    const from = forward ? removed : marks;
    const last = from.at(-1);
    if (!last) return;
    (forward ? setRemoved : setMarks)(from.slice(0, -1));
    (forward ? setMarks : setRemoved)((all) => [...all, last]);
  }
  function key(event: KeyboardEvent<SVGSVGElement>) {
    if (busy || !size || event.altKey || event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && draft.current) {
      event.preventDefault(); event.stopPropagation(); cancel(); return;
    }
    if (event.metaKey || event.ctrlKey) {
      if (event.key.toLowerCase() === "z") {
        event.preventDefault(); event.stopPropagation(); undo(event.shiftKey);
      }
      return;
    }
    if (draft.current && draft.current.pointer !== null) return;
    const from = cursor ?? { x: size.width / 2, y: size.height / 2 };
    const next = keyboardPoint(from, event.key, size, event.shiftKey);
    if (!next && event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    if (next) {
      setCursor(next);
      move(next, false);
    } else if (!event.repeat) {
      setCursor(from);
      if (draft.current) move(from, true);
      else begin(from, null);
    }
  }
  async function save() {
    if (!image.current || !size || !marks.length || busy || draft.current) return;
    setBusy(true);
    setMessage("");
    try {
      const bytes = await paintImage(image.current, size, marks);
      const { invoke } = await import("@tauri-apps/api/core");
      const done = await invoke<boolean>("save_annotated_image", bytes, { headers: { "x-unicrew-language": locale } });
      if (done === true) { setSaved(marks); setMessage("image.saved"); }
      else if (done !== false) throw Error("COPY_WRITE");
    } catch (err) {
      const code = String(err);
      setMessage(code.includes("COPY_EXISTS") ? "export.exists" : code.includes("COPY_LIMIT") ? "image.savedLimit"
        : code.includes("COPY_NAME") ? "image.name" : "export.error");
    } finally { setBusy(false); }
  }

  if (failure) return <p role="alert" className="p-3">{t(failure)}</p>;
  return <div data-image-preview="" data-quit-edits={dirty || undefined} data-quit-saving={busy || undefined} className="flex h-full min-w-0 flex-col gap-1 text-xs text-[var(--color-text)]">
    <div className="max-h-[45%] space-y-1 overflow-auto p-1">
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" className={control} aria-pressed={editing} disabled={!size || busy}
          onClick={() => { cancel(); setEditing(!editing); }}>
          <PenLine size={14} aria-hidden className="mr-1 inline" />{t("image.annotate")}
        </button>
        <select className={select} aria-label={t("doc.zoom")} value={zoom} onChange={(e) => { cancel(); setZoom(Number(e.target.value)); }}>
          <option value={0}>{t("doc.fit")}</option>
          {[0.25, 0.5, 1, 1.5, 2, 3].map((n) => <option key={n} value={n}>{n * 100}%</option>)}
        </select>
        {size && <span className="px-1 tabular-nums">{size.width} × {size.height}</span>}
      </div>
      {editing && <>
        <div className="flex flex-wrap items-center gap-1">
          {TOOLS.map((kind) => {
            const Icon = tools[kind];
            const label = t("image." + kind);
            return <ChatHint text={label} key={kind}><button type="button" data-mark={kind} className={control}
              disabled={busy} aria-label={label} aria-pressed={kind === tool} onClick={() => { cancel(); setTool(kind); }}>
              <Icon size={16} aria-hidden />
            </button></ChatHint>;
          })}
          <select aria-label={t("image.color")} className={select} disabled={busy} value={ink}
            onChange={(e) => { cancel(); setInk(e.target.value as Ink); }}>
            {Object.keys(INKS).map((key) => <option key={key} value={key}>{t("image." + key)}</option>)}
          </select>
          <ChatHint text={t("image.undo")}><button type="button" className={control} aria-label={t("image.undo")}
            disabled={busy || !marks.length} onClick={() => undo(false)}><Undo2 size={16} aria-hidden /></button></ChatHint>
          <ChatHint text={t("image.redo")}><button type="button" className={control} aria-label={t("image.redo")}
            disabled={busy || !removed.length} onClick={() => undo(true)}><Redo2 size={16} aria-hidden /></button></ChatHint>
          <button type="button" data-image-save="" className={control + " font-semibold"} disabled={busy || !marks.length} onClick={() => void save()}>
            {t("image.save")}
          </button>
        </div>
        <details className="px-1"><summary className="cursor-pointer">{t("image.notice")}</summary><p id={help}>{t("image.keys")}</p></details>
        {cursor && <span className="sr-only" role="status">{t("image.pointer", { x: Math.round(cursor.x), y: Math.round(cursor.y) })}</span>}
      </>}
      {message && <p role="status" className="p-1">{t(message)}</p>}
    </div>
    <div ref={area} className="flex min-h-0 flex-1 overflow-auto rounded-lg bg-black/10">
      {src && <div className="relative m-auto shrink-0" style={size ?
        { width: size.width * scale, height: size.height * scale } : { visibility: "hidden", width: 1, height: 1 }}>
        {/* 端末の一時URLを原寸で読み、同じ画像に書き込んで保存する。 */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={image} src={src} alt={file.split(/[\\/]/).pop() ?? ""} draggable={false} className="block h-full w-full max-w-none select-none"
          onError={() => setFailure("doc.read")} onLoad={(event) => {
            const value = { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight };
            if (imageDimensions(value)) setSize(value);
            else setFailure("fileLimits.image");
          }} />
        {size && <svg className={"absolute inset-0 h-full w-full select-none " + (editing && !busy ? "touch-none cursor-crosshair" : "pointer-events-none")}
          data-image-marks="" viewBox={`0 0 ${size.width} ${size.height}`}
          role={editing ? "application" : "img"} tabIndex={editing && !busy ? 0 : -1} aria-label={t("image.annotate")} aria-describedby={editing ? help : undefined}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary || !begin(at(e), e.pointerId)) return;
            e.currentTarget.focus({ preventScroll: true });
            setCursor(null);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => { if (draft.current?.pointer === e.pointerId) move(at(e), false); }}
          onPointerUp={(e) => { if (draft.current?.pointer === e.pointerId) move(at(e), true); }}
          onLostPointerCapture={(e) => { if (draft.current?.pointer === e.pointerId) cancel(); }}
          onPointerCancel={(e) => { if (draft.current?.pointer === e.pointerId) cancel(); }}
          onFocus={() => setCursor({ x: size.width / 2, y: size.height / 2 })}
          onBlur={() => { cancel(); setCursor(null); }} onKeyDown={key}>
          {marks.map((item, i) => <InkPath item={item} key={i} />)}
          {ghost && <InkPath item={ghost} />}
          {cursor && editing && <circle cx={cursor.x} cy={cursor.y} r={thickness * 1.6} fill={INKS[ink]} stroke="#fff" strokeWidth={thickness / 2} />}
        </svg>}
      </div>}
    </div>
  </div>;
}
