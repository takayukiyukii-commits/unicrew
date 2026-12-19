"use client";

// T3 Code 64fe9a63 apps/web/src/browser/browserRecording.ts・recordingCompositor.ts の形式選択と描画の間隔を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { useSyncExternalStore } from "react";
import type { Locale } from "./i18n";

const fps = 30;
const limit = 64 * 1024 * 1024;
const duration = 300_000;
const idle = { phase: "idle" } as const;
type Notice = "protected" | "interrupted" | "size" | "failed" | "limit" | "unavailable" | "saveFailed" | "exists" | "name" | "closeFirst";
type State = typeof idle | { phase: "error"; notice: Notice }
  | { phase: "starting" | "recording" | "stopping"; owner: string; seconds: number }
  | { phase: "ready" | "saving"; seconds: number; bytes: number; format: "WebM" | "MP4"; notice?: Notice };

type Viewport = Pick<HTMLElement, "clientWidth" | "scrollLeft" | "scrollWidth">;
export interface RecordingOptions { clicks: boolean; keys: boolean; viewport?: Viewport }

// 横に動かして読むページでは、実際に見えている部分を切り出す。
export function visibleStrip(pixels: number, view?: Viewport) {
  if (!view) return { x: 0, width: pixels };
  if (!view.clientWidth || !view.scrollWidth) throw new Error("RECORD_STOPPED");
  if (view.scrollWidth <= view.clientWidth) return { x: 0, width: pixels };
  const width = Math.max(1, Math.floor(pixels * view.clientWidth / view.scrollWidth));
  const x = Math.min(pixels - width, Math.max(0, Math.round(pixels * view.scrollLeft / view.scrollWidth)));
  return { x, width };
}
type Action = { action: "start"; clicks: boolean; keys: boolean } | { action: "frame" | "stop" };
type Command = (id: string, session: string, request: Action) => Promise<ArrayBuffer>;

export function videoOptions(width: number, height: number, allowed: (mimeType: string) => boolean) {
  const mimeType = [
    "video/mp4;codecs=avc1", "video/mp4;codecs=avc1.640028", "video/mp4;codecs=avc1.42e01e",
    "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm",
  ].find(allowed);
  if (!mimeType) throw new Error("RECORD_UNAVAILABLE");
  const videoBitsPerSecond = Math.round(Math.min(50_000_000, Math.max(2_500_000, width * height * fps * 0.05)));
  return { mimeType, videoBitsPerSecond };
}

// 端末の倍率で縦横が奇数になる。拡大せず偶数にそろえ、窓の大きさが変わっても縦横比を保つ。
export function videoSize(w: number, h: number) {
  if (![w, h].every((s) => Number.isInteger(s) && s >= 2 && s <= 8192) || w * h > 8_500_000)
    throw new Error("RECORD_SIZE");
  const scale = Math.min(1, 1920 / Math.max(w, h), 1080 / Math.min(w, h));
  return { width: Math.max(2, 2 * Math.floor(w * scale / 2)), height: Math.max(2, 2 * Math.floor(h * scale / 2)) };
}

function problem(error: unknown): Notice {
  switch (error instanceof Error ? error.message : error) {
    case "RECORD_PROTECTED": return "protected";
    case "RECORD_SIZE": return "size";
    case "RECORD_STOPPED": return "interrupted";
    case "RECORD_UNAVAILABLE": return "unavailable";
    default: return "failed";
  }
}

const command: Command = async (id, session, request) => {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<ArrayBuffer>("record_page", { id, session, request });
};

async function watchClose(label: "main" | "browser", request: () => void) {
  // 録画の保存か破棄が済むまで、この窓の閉じる操作をいったん止める。
  const { listen, TauriEvent } = await import("@tauri-apps/api/event");
  const off = await listen(TauriEvent.WINDOW_CLOSE_REQUESTED, request, { target: { kind: "Window", label } });
  const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
  window.addEventListener("beforeunload", warn);
  return () => {
    window.removeEventListener("beforeunload", warn);
    void Promise.resolve(off()).catch(() => console.warn("録画を閉じる前の確認を解除できませんでした"));
  };
}

class Session {
  private id = crypto.randomUUID();
  private stopped = false;
  private chunks: Blob[] = [];
  private count = 0;
  private recorder?: MediaRecorder;
  private stream?: MediaStream;
  private context?: CanvasRenderingContext2D;
  private next?: ReturnType<typeof setTimeout>;
  private elapsed?: ReturnType<typeof setInterval>;
  private expiry?: ReturnType<typeof setTimeout>;
  private finishing?: ReturnType<typeof setTimeout>;
  private startTime?: number;
  private stopTime?: number;
  private viewport?: Viewport;
  private issue?: Notice;
  private end?: Promise<void>;
  private begun = false;

  constructor(readonly owner: string, private send: Command,
    private progress: (seconds: number) => void, private done: (blob?: Blob, notice?: Notice) => void) {}

  async begin(options: RecordingOptions) {
    if (this.stopped) return;
    try {
      if (typeof MediaRecorder === "undefined" || typeof createImageBitmap !== "function"
          || typeof HTMLCanvasElement.prototype.captureStream !== "function") throw new Error("RECORD_UNAVAILABLE");
      this.viewport = options.viewport;
      this.begun = true;
      await this.send(this.owner, this.id, { action: "start", clicks: options.clicks === true, keys: options.keys === true });
      if (this.stopped) {
        // 取り消しと開始の応答が行き違った時も、新しい録画に触れず古い分だけを閉じる。
        await this.send(this.owner, this.id, { action: "stop" });
        return;
      }
      document.addEventListener("visibilitychange", this.visibility);
      if (document.hidden) { this.stop("interrupted"); return; }
      await this.draw();
    } catch (error) { this.stop(problem(error)); }
  }

  private visibility = () => { if (document.hidden) this.stop("interrupted"); };

  private open(sourceWidth: number, sourceHeight: number) {
    const { width, height } = videoSize(sourceWidth, sourceHeight);
    const options = videoOptions(width, height, (type) => MediaRecorder.isTypeSupported(type));
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("RECORD_UNAVAILABLE");
    this.context = ctx;
    this.stream = canvas.captureStream(fps);
    const encoder = this.recorder = new MediaRecorder(this.stream, options);
    encoder.ondataavailable = ({ data }) => {
      if (!data.size || this.count > limit) return;
      this.count += data.size;
      if (this.count <= limit) this.chunks.push(data);
      // 最後の書き出しのために余裕を残す。容量を超えた動画の途中までは保存しない。
      if (this.count >= limit - 4 * 1024 * 1024) this.stop("limit");
    };
    encoder.onerror = () => this.stop("failed");
    encoder.onstop = () => {
      if (!this.stopped) this.stop("interrupted");
      this.finish(encoder.mimeType || options.mimeType);
    };
    encoder.start(500);
    this.startTime = performance.now();
    this.expiry = setTimeout(() => this.stop("limit"), duration);
    this.elapsed = setInterval(() => this.progress(this.seconds()), 1000);
    this.progress(0);
    return ctx;
  }

  private async draw() {
    if (this.stopped) return;
    const started = performance.now();
    try {
      const bytes = await this.send(this.owner, this.id, { action: "frame" });
      if (this.stopped) return;
      if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > 12 * 1024 * 1024)
        throw new Error("RECORD_SIZE");
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
      try {
        if (this.stopped) return;
        const strip = visibleStrip(bitmap.width, this.viewport);
        const ctx = this.context ?? this.open(strip.width, bitmap.height);
        const { width, height } = ctx.canvas;
        const scale = Math.min(width / strip.width, height / bitmap.height);
        const w = strip.width * scale;
        const h = bitmap.height * scale;
        ctx.fillStyle = "#101412";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(bitmap, strip.x, 0, strip.width, bitmap.height, (width - w) / 2, (height - h) / 2, w, h);
      } finally { bitmap.close(); }
      // 同時に請求するのは一枚だけ。間に合わない分をため込まない。
      if (!this.stopped) this.next = setTimeout(() => void this.draw(), Math.max(0, 1000 / fps - (performance.now() - started)));
    } catch (error) {
      if (error === "RECORD_PAUSED" && this.owner.startsWith("ucp-") && !this.stopped) {
        this.next = setTimeout(() => void this.draw(), 160);
      } else this.stop(problem(error));
    }
  }

  seconds() {
    if (this.startTime === undefined) return 0;
    return Math.min(300, Math.floor(((this.stopTime ?? performance.now()) - this.startTime) / 1000));
  }

  stop(notice?: Notice) {
    if (this.stopped) return;
    this.stopped = true;
    this.stopTime = performance.now();
    this.viewport = undefined;
    this.issue = notice;
    document.removeEventListener("visibilitychange", this.visibility);
    clearTimeout(this.next);
    clearInterval(this.elapsed);
    clearTimeout(this.expiry);
    if (this.begun) this.end = this.send(this.owner, this.id, { action: "stop" }).then(() => undefined, () => {
      this.issue ??= "interrupted";
    });
    if (this.recorder && this.recorder.state !== "inactive") {
      this.finishing = setTimeout(() => { this.issue = "failed"; this.finish(); }, 4000);
      try { this.recorder.stop(); return; } catch { this.issue = "failed"; }
    }
    this.finish();
  }

  private released = false;
  private finish(type?: string) {
    if (this.released) return;
    this.released = true;
    clearTimeout(this.finishing);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.context = undefined;
    if (this.count > limit) this.issue = "size";
    const blob = type && this.count > 0 && this.count <= limit ? new Blob(this.chunks, { type }) : undefined;
    this.chunks = [];
    void Promise.resolve(this.end).then(() => this.done(blob, this.issue ?? (type && !blob ? "failed" : undefined)));
  }
}

export class PageRecording {
  private state: State = idle;
  private listeners = new Set<() => void>();
  private session?: Session;
  private clip?: Blob;
  private unlock?: () => void;
  private closed = false;
  constructor(private send = command, private guard = watchClose) {}

  read = () => this.state;
  /** 窓の×を、この録画が止めているか。 */
  holdsClose = () => !!this.unlock;
  subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
  private publish(state: State) {
    this.state = state;
    for (const notify of this.listeners) notify();
  }
  private release(next: State = idle) {
    this.clip = undefined;
    this.unlock?.();
    this.unlock = undefined;
    this.closed = false;
    this.publish(next);
  }
  private close = () => {
    this.closed = true;
    if (this.state.phase === "ready") this.publish({ ...this.state, notice: "closeFirst" });
    else this.stop();
  };

  async start(label: "main" | "browser", owner: string, options: RecordingOptions) {
    if (!owner || this.state.phase !== "idle") return;
    const session = new Session(owner, this.send,
      (seconds) => { if (this.session === session) this.publish({ phase: "recording", owner, seconds }); },
      (blob, notice) => {
        if (this.session !== session) return;
        this.session = undefined;
        if (!blob) {
          this.release(notice ? { phase: "error", notice } : idle);
          return;
        }
        this.clip = blob;
        this.publish({ phase: "ready", seconds: session.seconds(), bytes: blob.size,
          format: blob.type.startsWith("video/mp4") ? "MP4" : "WebM", notice: notice ?? (this.closed ? "closeFirst" : undefined) });
      });
    this.session = session;
    this.publish({ phase: "starting", owner, seconds: 0 });
    try {
      const release = await this.guard(label, this.close);
      if (this.session !== session) { release(); return; }
      this.unlock = release;
      await session.begin(options);
    } catch { session.stop("unavailable"); }
  }

  stop(owner?: string) {
    const session = this.session;
    if (!session || (owner && owner !== session.owner) || this.state.phase === "stopping") return;
    this.publish({ phase: "stopping", owner: session.owner, seconds: session.seconds() });
    session.stop(owner ? "interrupted" : undefined);
  }

  discard() {
    if (this.state.phase === "ready" || this.state.phase === "error") this.release();
  }

  async save(locale: Locale) {
    const ready = this.state;
    if (!this.clip || ready.phase !== "ready") return false;
    this.publish({ ...ready, phase: "saving" });
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = new Uint8Array(await this.clip.arrayBuffer());
      const saved = await invoke<boolean>("save_browser_recording", bytes, { headers: { "x-unicrew-language": locale } });
      if (saved === true) { this.release(); return true; }
      if (saved !== false) throw Error("COPY_WRITE");
      this.publish(ready);
    } catch (error) {
      const notice = error === "COPY_NAME" ? "name" : error === "COPY_EXISTS" ? "exists" : "saveFailed";
      this.publish({ ...ready, notice });
    }
    return false;
  }
}

// 一つの窓で一件だけ。別の会話を開いても、未保存の動画はこの窓のメモリーに残す。
export const recording = new PageRecording();
export function usePageRecording() {
  return useSyncExternalStore(recording.subscribe, recording.read, () => idle);
}
