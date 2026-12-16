import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageRecording, videoOptions, videoSize, visibleStrip } from "./page-recording";

const release = vi.fn();
const begin = vi.fn();
const draw = vi.fn();
const close = vi.fn();
const unplug = vi.fn();
const turnOff = vi.fn();
const noHints = { clicks: false, keys: false };
let guard: (label: "main" | "browser", request: () => void) => Promise<() => void>;
let onClose: () => void;
let unregister: () => void;
let recorder: Encoder;

class Encoder {
  static isTypeSupported(type: string) { return type === "video/webm"; }
  state = "inactive";
  mimeType = "video/webm";
  ondataavailable?: (e: { data: Blob }) => void;
  onstop?: () => void;
  onerror?: () => void;
  constructor() { recorder = this; }
  start() { this.state = "recording"; begin(); }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["sample"]) });
    this.onstop?.();
  }
}
const frame = new ArrayBuffer(21);

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom は既定では performance.now を進めない。開始が本当に0のときから測る。
  const start = Date.now();
  vi.spyOn(performance, "now").mockImplementation(() => Date.now() - start);
  guard = async (_, req) => { onClose = req; return release; };
  vi.stubGlobal("MediaRecorder", Encoder);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 801, height: 461, close }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    canvas: { width: 800, height: 460 }, fillRect: vi.fn(), drawImage: draw,
  } as unknown as CanvasRenderingContext2D);
  Object.defineProperty(HTMLCanvasElement.prototype, "captureStream", {
    configurable: true, value: (fps: number) => {
      expect(fps).toBe(30);
      return { getTracks: () => [{ stop: unplug }] };
    },
  });
  unregister = () => {};
});
afterEach(() => {
  unregister();
  Reflect.deleteProperty(HTMLCanvasElement.prototype, "captureStream");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("対応する形式だけを選び、画素数とビット数の上限を守る", () => {
  expect(videoOptions(360, 410, () => true)).toEqual({ mimeType: "video/mp4;codecs=avc1", videoBitsPerSecond: 2500000 });
  expect(videoOptions(1920, 1080, (type) => type.includes("vp"))).toEqual({
    mimeType: "video/webm;codecs=vp9", videoBitsPerSecond: 3110400,
  });
  expect(videoOptions(16000, 16000, () => true).videoBitsPerSecond).toBe(50000000);
  expect(() => videoOptions(400, 300, () => false)).toThrow("RECORD_UNAVAILABLE");
  expect(videoSize(801, 461)).toEqual({ width: 800, height: 460 });
  expect(videoSize(2160, 3840)).toEqual({ width: 1080, height: 1920 });
  for (const side of [NaN, -20, 0, 1, 8193]) expect(() => videoSize(side, 100)).toThrow("RECORD_SIZE");
  expect(() => videoSize(4096, 4096)).toThrow("RECORD_SIZE");
});

it("横に移動した画面の左右をはみ出さない。隠れたら画像を使わない", () => {
  const narrow = { clientWidth: 390, scrollWidth: 1280, scrollLeft: 450 };
  expect(visibleStrip(1920, narrow)).toEqual({ x: 675, width: 585 });
  expect(visibleStrip(1920, { ...narrow, scrollLeft: 1080 })).toEqual({ x: 1335, width: 585 });
  expect(visibleStrip(1920, { ...narrow, scrollLeft: -1 })).toEqual({ x: 0, width: 585 });
  expect(() => visibleStrip(1920, { ...narrow, clientWidth: 0 })).toThrow("RECORD_STOPPED");
});

it("二重開始を止め、本人が止めた後にだけ動画を残す。破棄するまで次を始めない", async () => {
  const send = vi.fn(async () => frame);
  const c = new PageRecording(send, guard);
  unregister = c.subscribe(turnOff);
  const first = c.start("main", "one", { clicks: true, keys: false });
  await c.start("main", "other", noHints);
  await first;
  expect(c.read()).toMatchObject({ phase: "recording", owner: "one" });
  expect(draw).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(send).toHaveBeenNthCalledWith(1, "one", expect.any(String), { action: "start", clicks: true, keys: false });
  c.stop("other");
  expect(unplug).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1150);
  expect(c.read()).toMatchObject({ seconds: 1 });
  c.stop();
  c.stop();
  await vi.advanceTimersByTimeAsync(80);
  expect(send).toHaveBeenLastCalledWith("one", expect.any(String), { action: "stop" });
  expect(c.read()).toMatchObject({ phase: "ready", format: "WebM", bytes: 6 });
  expect(unplug).toHaveBeenCalledOnce();
  await c.start("main", "after", noHints);
  expect(begin).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
  onClose();
  expect(c.read()).toMatchObject({ notice: "closeFirst" });
  expect(c.holdsClose()).toBe(true);
  c.discard();
  expect(c.holdsClose()).toBe(false);
  expect(c.read()).toEqual({ phase: "idle" });
  expect(release).toHaveBeenCalledOnce();
  expect(turnOff).toHaveBeenCalled();
});

it("保護されたページでは画像を一枚も頼まない。止める手続きと後片付けを行う", async () => {
  const send = vi.fn(async () => frame).mockRejectedValueOnce("RECORD_PROTECTED");
  const c = new PageRecording(send, guard);
  await c.start("main", "one", noHints);
  await vi.advanceTimersByTimeAsync(20);
  expect(c.read()).toEqual({ phase: "error", notice: "protected" });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith("one", expect.any(String), { action: "stop" });
  expect(release).toHaveBeenCalledOnce();
  expect(draw).not.toHaveBeenCalled();
  c.discard();
  expect(c.read()).toEqual({ phase: "idle" });
});

it("画像の返事が遅れたらため込まない。隠したページの返事は使わない", async () => {
  let later!: (data: ArrayBuffer) => void;
  let count = 0;
  const c = new PageRecording(async (_, __, op) => {
    if (op.action === "frame" && ++count > 1) return new Promise((res) => { later = res; });
    return frame;
  }, guard);
  await c.start("browser", "one", noHints);
  await vi.advanceTimersByTimeAsync(1800);
  expect(count).toBe(2);
  c.stop("one");
  later(frame);
  await vi.advanceTimersByTimeAsync(2000);
  expect(draw).toHaveBeenCalledOnce();
  expect(c.read()).toMatchObject({ phase: "ready", notice: "interrupted" });
  c.discard();
});

it("開始が届く前に中止しても、遅れて開始した分だけを閉じる", async () => {
  let accept!: (data: ArrayBuffer) => void;
  const live = new Map<string, string>();
  const c = new PageRecording(async (id, key, op) => {
    if (op.action === "start") {
      if (id === "cancel") await new Promise<ArrayBuffer>((res) => { accept = res; });
      live.set(key, id);
    } else if (op.action === "stop") live.delete(key);
    return frame;
  }, guard);
  const late = c.start("main", "cancel", noHints);
  await vi.advanceTimersByTimeAsync(1);
  c.stop();
  await vi.advanceTimersByTimeAsync(1);
  await c.start("main", "next", noHints);
  accept(frame);
  await late;
  expect([...live.values()]).toEqual(["next"]);
  expect(c.read()).toMatchObject({ phase: "recording", owner: "next" });
  expect(begin).toHaveBeenCalledOnce();
  onClose();
  await vi.advanceTimersByTimeAsync(10);
  expect(c.read()).toMatchObject({ phase: "ready", notice: "closeFirst" });
  expect(live.size).toBe(0);
  c.discard();
});

it("画像が途切れても5分で終了する。空いたあとも勝手に再開しない", async () => {
  let count = 0;
  const c = new PageRecording(async (_, __, op) => {
    if (op.action === "frame" && ++count > 1) return new Promise(() => {});
    return frame;
  }, guard);
  await c.start("main", "one", noHints);
  await vi.advanceTimersByTimeAsync(301000);
  expect(c.read()).toMatchObject({ phase: "ready", seconds: 300, notice: "limit" });
  expect(unplug).toHaveBeenCalledOnce();
  c.discard();
});

it("64 MB を超えたら不完全な動画を残さない", async () => {
  const c = new PageRecording(async () => frame, guard);
  await c.start("main", "one", noHints);
  recorder.ondataavailable?.({ data: { size: 64 * 1024 * 1024 + 1 } as Blob });
  await vi.advanceTimersByTimeAsync(100);
  expect(c.read()).toEqual({ phase: "error", notice: "size" });
  expect(unplug).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});
