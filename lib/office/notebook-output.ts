import { imageSize } from "image-size";
import { imageDimensions } from "../documents/image";

/** Jupyterの保存済み出力だけ。コード・HTML・SVGや外部の画像は解釈しない。 */
export type SavedOutput = {
  cell: number;
  kind: "text" | "error" | "unsupported";
  text: string;
  image?: { src: string; width: number; height: number };
};

export type NotebookResult =
  | { outputs: SavedOutput[] }
  | { error: "notebook.limit" | "notebook.invalid" | "notebook.missing" };

export function isNotebook(file: string) {
  return /\.ipynb$/i.test(file);
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value: unknown, joiner = ""): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value.join(joiner);
  return null;
}

// PNGかJPEGの保存値に限る。名前が画像になっていても、形式と寸法が異なれば文字を優先する。
function readRaster(data: Record<string, unknown>): SavedOutput["image"] {
  for (const [mime, format] of [["image/png", "png"], ["image/jpeg", "jpg"]]) {
    const raw = stringValue(data[mime])?.replace(/\s+/g, "");
    if (!raw || !/^[a-z0-9+/]+={0,2}$/i.test(raw)) continue;
    try {
      const binary = atob(raw);
      if (format === "png" && binary.includes("acTL")) continue;
      const info = imageSize(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
      if (info.type !== format || !imageDimensions(info)) continue;
      return { src: `data:${mime};base64,${raw}`, width: info.width, height: info.height };
    } catch {
      // 画像が壊れていても、同じ出力の文字は残す。
      continue;
    }
  }
}

function readOutput(cell: number, output: unknown, remaining: number): SavedOutput | null {
  if (!object(output) || typeof output.output_type !== "string" || !output.output_type) return null;
  let kind: SavedOutput["kind"] = "text";
  let text: string | null;
  let image: SavedOutput["image"];
  switch (output.output_type) {
    case "stream":
      text = stringValue(output.text);
      if (output.name === "stderr") kind = "error";
      break;
    case "error": {
      kind = "error";
      const trace = stringValue(output.traceback, "\n");
      if (trace === null) return null;
      text = trace || [output.ename, output.evalue].filter((v) => typeof v === "string").join(" · ");
      break;
    }
    case "display_data":
    case "execute_result":
      if (!object(output.data)) return null;
      image = remaining ? readRaster(output.data) : undefined;
      if (image && image.width * image.height > remaining) image = undefined;
      if (!Object.hasOwn(output.data, "text/plain")) {
        return image ? { cell, kind: "text", text: "", image } : { cell, kind: "unsupported", text: "" };
      }
      text = stringValue(output.data["text/plain"]);
      break;
    default:
      return { cell, kind: "unsupported", text: "" };
  }
  if (text === null) return null;
  // 端末の色指定を除く。テキストからリンクや要素を作らない。
  return { cell, kind, ...(image && { image }), text: text.replace(/\u001b\[[0-9;]*m/g, "") };
}

export function savedOutputs(body: string): NotebookResult {
  if (!body.trim()) return { error: "notebook.missing" };
  if (body.length > 512 * 1024 || new TextEncoder().encode(body).length > 512 * 1024) {
    return { error: "notebook.limit" };
  }
  const invalid = { error: "notebook.invalid" } as const;
  let data: unknown;
  try {
    data = JSON.parse(body.replace(/^\uFEFF/, ""));
  } catch {
    return invalid;
  }
  if (!object(data) || data.nbformat !== 4 || !Array.isArray(data.cells)) return invalid;
  if (data.cells.length > 1000) return { error: "notebook.limit" };
  const outputs: SavedOutput[] = [];
  let remaining = 16_000_000;
  for (const [index, cell] of data.cells.entries()) {
    if (!object(cell)) return invalid;
    if (cell.cell_type === "raw" || cell.cell_type === "markdown") {
      if (Object.hasOwn(cell, "outputs")) return invalid;
      continue;
    }
    if (cell.cell_type !== "code" || !Array.isArray(cell.outputs)) return invalid;
    if (cell.outputs.length > 500 - outputs.length) return { error: "notebook.limit" };
    for (const raw of cell.outputs) {
      const output = readOutput(index + 1, raw, remaining);
      if (!output) return invalid;
      if (output.image) remaining -= output.image.width * output.image.height;
      outputs.push(output);
    }
  }
  return { outputs };
}
