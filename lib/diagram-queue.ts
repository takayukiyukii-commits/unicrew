import { diagramFits } from "./markdown-formats";

type Diagram = { svg: string; width: number; height: number };
export type RenderedDiagram = { src: string; width: number; height: number };
let active = 0;
const pending = new Set<() => void>();

function drain() {
  if (active < 2) pending.values().next().value?.();
}

// 長い会話で過去の図をまとめて開いても描画は2件まで。切り替えたら順番待ちも解除する。
export function drawDiagram(source: string, signal: AbortSignal): Promise<RenderedDiagram> {
  return new Promise((resolve, reject) => {
    if (!diagramFits(source)) return reject(Error("limit"));
    if (signal.aborted) return reject(Error("aborted"));
    let finished = false;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (image?: RenderedDiagram, reason = "diagram") => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      worker?.terminate();
      if (!pending.delete(start)) active--;
      if (image) resolve(image);
      else reject(Error(reason));
      drain();
    };
    const cancel = () => finish(undefined, "aborted");
    const start = () => {
      pending.delete(start);
      active++;
      timer = setTimeout(() => finish(undefined, "limit"), 8000);
      try {
        worker = new Worker(new URL("./diagram-worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = async (event: MessageEvent<Diagram | { error: string }>) => {
          if (finished) return;
          const data = event.data;
          if ("error" in data) { finish(undefined, data.error); return; }
          try {
            const { stillDiagram } = await import("./diagram-image");
            if (finished) return;
            const { svg, width, height } = data;
            finish({ width, height, src: stillDiagram(svg, width, height) });
          } catch { finish(); }
        };
        worker.onerror = worker.onmessageerror = () => finish();
        worker.postMessage(source);
      } catch { finish(); }
    };
    signal.addEventListener("abort", cancel, { once: true });
    pending.add(start);
    drain();
  });
}
