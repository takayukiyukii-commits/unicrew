import { expect, it } from "vitest";
import { keyboardPoint, markAt, startStroke, within, type Drawing, type Tool } from "./annotation";
import { documentType } from "./format";
import { imageBlob, imageDimensions } from "./image";

const size = { width: 800, height: 600 };
function start(tool: Tool): Drawing {
  return { tool, stroke: startStroke({ x: 120, y: 80 }), ink: "green", width: 4, paths: [] };
}

it("線と矢印は原画の端に収め、逆向きの選択範囲もそのまま描く", () => {
  const end = within({ x: -100, y: 900 }, size);
  expect(end).toEqual({ x: 0, y: 600 });
  expect(markAt(start("line"), end, size)?.paths).toEqual(["M 120 80 L 0 600"]);
  expect(markAt(start("arrow"), { x: 1000, y: 80 }, size)?.paths[0]).toContain("L 800 80 M");
  const region = markAt(start("region"), end, size);
  expect(region?.region).toBe(true);
  expect(region?.paths[0]).toBe("M 120 80 H 0 V 600 H 120 Z");
  for (const kind of ["region", "arrow", "draw", "line"] as const) {
    expect(markAt(start(kind), { x: 120, y: 80 }, size)).toBeNull();
  }
});

it("曲線は100区間ずつつなぎ、1本分の記録に上限を設ける", () => {
  const line = start("draw");
  for (let k = 0; k < 5000; k++) markAt(line, { x: k % 760, y: k % 450 }, size);
  expect(line.stroke.points).toHaveLength(4096);
  expect(line.paths).toHaveLength(40);
  expect(line.paths[0]).toContain(" Q 0 0 0.5 0.5");
  expect(line.paths[0].endsWith("99.5 99.5")).toBe(true);
  expect(line.paths[1].startsWith("M 99.5 99.5")).toBe(true);
});

it("矢印は原画の1画素ずつ、Shiftを押すと大きく動かす", () => {
  const from = { x: 10, y: 30 };
  expect(keyboardPoint(from, "ArrowLeft", size, true)).toEqual({ x: 0, y: 30 });
  expect(keyboardPoint(from, "ArrowRight", size, false)).toEqual({ x: 11, y: 30 });
  expect(keyboardPoint(from, "ArrowDown", size, true)).toEqual({ x: 10, y: 60 });
  expect(keyboardPoint(from, "Escape", size, true)).toBeNull();
});

it("見本にする前に拡張子と実際の画像の寸法を照合する", () => {
  const svg = (w: number, h: number) => new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="1" height="2"/></svg>`,
  ).buffer as ArrayBuffer;
  expect(documentType("日本語.JPEG")).toBe("image");
  expect(documentType("図.png.json")).toBeNull();
  expect(imageBlob("図.SVG", svg(4000, 4000)).type).toBe("image/svg+xml");
  expect(() => imageBlob("wrong.png", svg(2, 2))).toThrow();
  expect(() => imageBlob("huge.svg", svg(4001, 4000))).toThrow("REVIEW_SIZE");
  expect(() => imageBlob("large.png", new ArrayBuffer(16 * 1024 * 1024 + 1))).toThrow("REVIEW_SIZE");
  expect(() => imageBlob("empty.png", new ArrayBuffer(0))).toThrow();
  expect(imageDimensions({ width: 8192, height: 1 })).toBe(true);
  expect(imageDimensions({ width: 1, height: 8193 })).toBe(false);
  expect(imageDimensions({ width: 0, height: 1 })).toBe(false);
});
