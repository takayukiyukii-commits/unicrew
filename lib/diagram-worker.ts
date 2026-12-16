import { renderDiagram } from "./diagram-render";

// 会話の操作を待たせず、長くかかる図は呼び出し側で停止する。
self.onmessage = async ({ data }: MessageEvent<string>) => {
  try { self.postMessage(await renderDiagram(data)); }
  catch (error) { self.postMessage({ error: error instanceof Error && error.message === "limit" ? "limit" : "invalid" }); }
};
