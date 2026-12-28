// @vitest-environment node
import { expect, it } from "vitest";
import { isNotebook, savedOutputs } from "./notebook-output";

function notebook(...outputs: unknown[]) {
  return JSON.stringify({ nbformat: 4, cells: [
    { cell_type: "markdown", source: "以前の説明" },
    { cell_type: "code", source: "実行しない命令", outputs },
  ] });
}

it("出力だけをセルの順に読み、文字を分けて保存した結果もつなぐ", () => {
  expect(isNotebook("原稿.IPYNB")).toBe(true);
  expect(isNotebook("原稿.ipynb.md")).toBe(false);
  expect(savedOutputs("\uFEFF" + notebook(
    { output_type: "stream", name: "stdout", text: ["前半\n", "後半"] },
    { output_type: "stream", name: "stderr", text: "警告" },
    { output_type: "error", traceback: ["\u001b[31m場所\u001b[0m", "詳細"] },
    { output_type: "error", traceback: [], ename: "入力", evalue: "不足" },
    { output_type: "execute_result", data: { "text/plain": ["値", "42"], "text/html": "<b>別の表示</b>" } },
  ))).toEqual({ outputs: [
    { cell: 2, kind: "text", text: "前半\n後半" },
    { cell: 2, kind: "error", text: "警告" },
    { cell: 2, kind: "error", text: "場所\n詳細" },
    { cell: 2, kind: "error", text: "入力 · 不足" },
    { cell: 2, kind: "text", text: "値42" },
  ] });
});

it("画像や HTML だけの出力は件数を保って省き、空の結果と区別する", () => {
  const result = savedOutputs(notebook(
    { output_type: "display_data", data: { "image/png": "画像", "text/html": "本文" } },
    { output_type: "update_display_data", data: { "text/plain": "追加" } },
  ));
  expect(result).toEqual({ outputs: Array(2).fill({ cell: 2, kind: "unsupported", text: "" }) });
  expect(savedOutputs(notebook())).toEqual({ outputs: [] });
  expect(savedOutputs("")).toEqual({ error: "notebook.missing" });
});

it("一部のセルや出力が壊れている場合は、手前の結果だけを正常表示しない", () => {
  const output = { output_type: "stream", text: "A" };
  for (const cell_type of [undefined, null, "unknown", "markdown", "raw"]) {
    const data = JSON.parse(notebook(output));
    data.cells.push({ cell_type, outputs: [{ ...output, text: "B" }] });
    expect(savedOutputs(JSON.stringify(data))).toEqual({ error: "notebook.invalid" });
  }
  expect(savedOutputs(notebook(output, { text: "B" }))).toEqual({ error: "notebook.invalid" });
});

it("読み取れないときは一部だけを表示せず、上限ちょうどなら読める", () => {
  const row = { output_type: "stream", text: "結果" };
  for (const invalid of ["{", "null", '{"nbformat":3,"cells":[]}', notebook(row, null), notebook({ ...row, text: ["A", 4] })]) {
    expect(savedOutputs(invalid)).toEqual({ error: "notebook.invalid" });
  }
  const list = (count: number) => JSON.stringify({ nbformat: 4, cells: Array(count).fill({ cell_type: "markdown" }) });
  expect(savedOutputs(list(1000))).toEqual({ outputs: [] });
  expect(savedOutputs(notebook(...Array(500).fill(row)))).toHaveProperty("outputs.length", 500);
  for (const big of [list(1001), notebook(...Array(501).fill(row)), notebook({ ...row, text: "字".repeat(175000) })]) {
    expect(savedOutputs(big)).toEqual({ error: "notebook.limit" });
  }
});

it("保存済みの静止画だけを上限内で読み、HTMLや外の画像を解釈しない", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const output = (data: object) => ({ output_type: "display_data", data });
  const bigPng = (width: number, height: number) => {
    const buf = Uint8Array.from(atob(png), (v) => v.charCodeAt(0));
    const view = new DataView(buf.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return btoa(String.fromCharCode(...buf));
  };
  const values = savedOutputs(notebook(
    output({ "image/png": [png.slice(0, 22), "\n", png.slice(22)], "text/plain": "図", "text/html": "別の値" }),
    output({ "image/jpeg": png, "text/plain": "代わりの文字" }),
    output({ "image/svg+xml": "<svg></svg>" }),
    output({ "image/png": "https://example.com/a.png" }),
    output({ "image/png": bigPng(4001, 4000) }),
    output({ "image/png": bigPng(3000, 5000) }),
    output({ "image/png": bigPng(1000, 1000) }),
  ));
  if ("error" in values) throw Error("notebook");
  const { outputs } = values;
  expect(outputs[0]).toEqual({ cell: 2, kind: "text", text: "図", image: { src: "data:image/png;base64," + png, width: 1, height: 1 } });
  expect(outputs[1]).toEqual({ cell: 2, kind: "text", text: "代わりの文字" });
  expect(outputs.slice(2).map((v) => v.kind)).toEqual(["unsupported", "unsupported", "unsupported", "text", "unsupported"]);
});
