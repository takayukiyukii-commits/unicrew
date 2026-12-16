// T3 Code 64fe9a63 packages/client-runtime/src/imageAttachmentSize.ts と
// apps/web/src/lib/imageCanvas.ts を、利用者が選んだ窓の1枚と、添付する大きい画像に適用する。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { imageBytes, oversizedImage } from "./attachments";

export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
export type Crop = Point & Size;
const edge = 2000;

export function fitShot({ width, height }: Size) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw Error("frame");
  const scale = Math.min(1, edge / Math.max(width, height));
  const fit = (n: number) => Math.max(1, Math.min(edge, Math.round(n * scale)));
  return { width: fit(width), height: fit(height) };
}

// どちらから引いても、端を越えても、選択の外側の画素を広げない。
export function cropBetween(size: Size, a: Point, b: Point): Crop | null {
  const x = Math.max(0, Math.ceil(Math.min(a.x, b.x)));
  const y = Math.max(0, Math.ceil(Math.min(a.y, b.y)));
  const width = Math.min(size.width, Math.floor(Math.max(a.x, b.x))) - x;
  const height = Math.min(size.height, Math.floor(Math.max(a.y, b.y))) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function canvasFor(size: Size) {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("frame");
  return { canvas, ctx };
}

function windowTrack(stream: MediaStream) {
  const [track] = stream.getVideoTracks();
  if (stream.getTracks().length !== 1 || track?.getSettings().displaySurface !== "window") throw Error("surface");
  if (track.readyState !== "live" || !track.enabled) throw Error("frame");
  return track;
}

function firstFrame(video: HTMLVideoElement, track: MediaStreamTrack, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let id: number | undefined;
    const done = (error?: string) => {
      clearTimeout(timer);
      video.removeEventListener("loadeddata", ready);
      track.removeEventListener("ended", failed);
      signal.removeEventListener("abort", failed);
      if (id !== undefined) video.cancelVideoFrameCallback(id);
      if (error) reject(Error(error));
      else resolve();
    };
    const failed = () => done("frame");
    const ready = () => {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) done();
      else video.addEventListener("loadeddata", ready, { once: true });
    };
    const timer = setTimeout(failed, 6000);
    track.addEventListener("ended", failed, { once: true });
    signal.addEventListener("abort", failed, { once: true });
    if (typeof video.requestVideoFrameCallback === "function") id = video.requestVideoFrameCallback(ready);
    else video.addEventListener("loadeddata", ready, { once: true });
    try { video.play().catch(failed); } catch { failed(); }
  });
}

export async function captureWindow(signal: AbortSignal) {
  const devices = navigator.mediaDevices;
  if (!devices?.getDisplayMedia) throw Error("unavailable");
  signal.throwIfAborted();
  // 画面全体やタブを候補から隠せない環境がある。選択結果も画像を読む前に調べる。
  const options = {
    video: { displaySurface: "window" }, audio: false, monitorTypeSurfaces: "exclude",
    selfBrowserSurface: "exclude", surfaceSwitching: "exclude", systemAudio: "exclude", windowAudio: "exclude",
  } as const;
  const stream = await devices.getDisplayMedia(options);
  let video: HTMLVideoElement | undefined;
  try {
    signal.throwIfAborted();
    const track = windowTrack(stream);
    video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    // 最初の描画通知だけ先に来ると、映像を写しても全面が透明なことがある。
    // 実際の画素を確認するまで未取得とし、空の画像を下書きへ渡さない。
    for (let attempt = 0; attempt < 2; attempt++) {
      await firstFrame(video, track, signal);
      signal.throwIfAborted();
      if (windowTrack(stream) !== track || track.muted) throw Error("frame");
      const size = fitShot({ width: video.videoWidth, height: video.videoHeight });
      const { canvas, ctx } = canvasFor(size);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(video, 0, 0, size.width, size.height);
      const pixels = ctx.getImageData(0, 0, size.width, size.height).data;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] !== 0) return canvas;
      }
      canvas.width = 0;
    }
    throw Error("frame");
  } finally {
    // 許可待ちで会話を離れた時や、窓以外が返った時も全ての共有を止める。
    stream.getTracks().forEach((track) => track.stop());
    if (video) video.srcObject = null;
  }
}

function asBlob(canvas: HTMLCanvasElement, quality?: number) {
  const type = quality === undefined ? "image/png" : "image/jpeg";
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => result?.size && result.type === type ? resolve(result) : reject(Error("frame")), type, quality);
  });
}

// 上限に収まる形式を順に試す。名前の拡張子は、実際にできた形式に合わせる。
async function compactFile({ canvas, ctx }: ReturnType<typeof canvasFor>, base: string) {
  for (const quality of [undefined, 0.9, 0.75, 0.55]) {
    if (quality === 0.9) {
      // JPEG は透明を持てず、そのままでは黒くなる。
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    const blob = await asBlob(canvas, quality);
    if (blob.size <= imageBytes) {
      return new File([blob], base + (blob.type === "image/png" ? ".png" : ".jpg"), { type: blob.type });
    }
  }
  throw Error("size");
}

const decodeBytes = 60_000_000;
/** 上限を超える PNG・JPEG だけを縮める。ほかの形式と収まる画像は、同じ File をそのまま返す。 */
export async function shrinkImage(file: File) {
  const name = /^(.*)\.(?:png|jpe?g)$/i.exec(file.name);
  if (!name || !file.size || file.size > decodeBytes) return file;
  const bitmap = await createImageBitmap(file);
  try {
    if (!oversizedImage(file.size, bitmap.width, bitmap.height)) return file;
    const size = fitShot(bitmap);
    const draft = canvasFor(size);
    try {
      draft.ctx.imageSmoothingQuality = "high";
      draft.ctx.drawImage(bitmap, 0, 0, size.width, size.height);
      return await compactFile(draft, name[1]);
    } finally {
      draft.canvas.width = 0;
    }
  } finally {
    bitmap.close();
  }
}

export async function cropFile(image: HTMLCanvasElement, crop: Crop, index: number) {
  const { x, y, width, height } = crop;
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 ||
      width < 1 || height < 1 || x + width > image.width || y + height > image.height) throw Error("frame");
  const draft = canvasFor(crop);
  draft.ctx.imageSmoothingEnabled = false;
  draft.ctx.drawImage(image, x, y, width, height, 0, 0, width, height);
  try {
    return await compactFile(draft, `window-${index}`);
  } finally {
    draft.canvas.width = 0;
  }
}

export function captureError(error: unknown) {
  if (error instanceof Error || error instanceof DOMException) {
    if (error.message === "surface") return "capture.windowOnly";
    if (error.message === "unavailable" || error.name === "NotSupportedError") return "capture.unavailable";
    if (error.message === "size") return "attach.size";
    if (error.name === "NotAllowedError" || error.name === "AbortError") return "capture.canceled";
  }
  return "capture.failed";
}

export function playCaptureCue() {
  // 効果音が使えなくても、撮った画像の確認には進む。
  try {
    const context = new AudioContext();
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.frequency.value = 880;
    gain.gain.setValueAtTime(0.045, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.09);
    tone.connect(gain).connect(context.destination);
    tone.onended = () => void context.close().catch(() => console.warn("capture sound: close failed"));
    tone.start();
    tone.stop(context.currentTime + 0.1);
  } catch {
    console.warn("capture sound unavailable");
  }
}
