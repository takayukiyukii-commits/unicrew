// T3 Code 64fe9a63 apps/web/src/lib/annotationStroke.ts と
// apps/web/src/components/chat/ImageAnnotationOverlay.tsx の曲線と矢印の形を利用。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export type Point = { x: number; y: number };
export type Size = { width: number; height: number };

// 長い線を分割し、描いている途中は最後の100区間だけを更新する。
const STROKE_SEGMENTS_PER_PATH = 100;

export interface StrokeGeometry {
  readonly points: Point[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  openPath: string;
  openSegments: number;
}

export function startStroke(point: Point): StrokeGeometry {
  return {
    points: [point],
    minX: point.x,
    minY: point.y,
    maxX: point.x,
    maxY: point.y,
    openPath: `M ${point.x} ${point.y}`,
    openSegments: 0,
  };
}

export function addStrokePoint(
  geometry: StrokeGeometry,
  point: Point,
): string | null {
  const previous = geometry.points[geometry.points.length - 1]!;
  let closedPath: string | null = null;
  if (geometry.points.length > 1) {
    const midX = (previous.x + point.x) / 2;
    const midY = (previous.y + point.y) / 2;
    geometry.openPath += ` Q ${previous.x} ${previous.y} ${midX} ${midY}`;
    geometry.openSegments += 1;
    if (geometry.openSegments === STROKE_SEGMENTS_PER_PATH) {
      closedPath = geometry.openPath;
      geometry.openPath = `M ${midX} ${midY}`;
      geometry.openSegments = 0;
    }
  }
  geometry.points.push(point);
  geometry.minX = Math.min(geometry.minX, point.x);
  geometry.minY = Math.min(geometry.minY, point.y);
  geometry.maxX = Math.max(geometry.maxX, point.x);
  geometry.maxY = Math.max(geometry.maxY, point.y);
  return closedPath;
}

export function openStrokePath(geometry: StrokeGeometry): string {
  const last = geometry.points[geometry.points.length - 1]!;
  return `${geometry.openPath} L ${last.x} ${last.y}`;
}

function arrowPath(
  from: Point,
  to: Point,
  width: number,
  image: Size,
) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const fraction = Math.min(
    1,
    dx === 0 ? 1 : ((dx > 0 ? image.width : 0) - from.x) / dx,
    dy === 0 ? 1 : ((dy > 0 ? image.height : 0) - from.y) / dy,
  );
  const length = Math.hypot(dx, dy) * fraction;
  if (length < width) return null;
  const tip = { x: from.x + dx * fraction, y: from.y + dy * fraction };
  const angle = Math.atan2(dy, dx);
  const head = Math.min(width * 4.5, length * 0.65);
  const headPoint = (angle: number) => ({
    x: tip.x - head * Math.cos(angle),
    y: tip.y - head * Math.sin(angle),
  });
  const left = headPoint(angle - Math.PI / 7);
  const right = headPoint(angle + Math.PI / 7);
  return `M ${from.x} ${from.y} L ${tip.x} ${tip.y} M ${left.x} ${left.y} L ${tip.x} ${tip.y} L ${right.x} ${right.y}`;
}

export const TOOLS = ["draw", "line", "arrow", "region"] as const;
export const INKS = { red: "#dc2626", blue: "#2563eb", green: "#047857", black: "#161616", white: "#ffffff" };
export const MAX_MARKS = 100;
export type Tool = typeof TOOLS[number];
export type Ink = keyof typeof INKS;
export type Mark = { paths: string[]; width: number; ink: Ink; region: boolean };
export type Drawing = { tool: Tool; ink: Ink; width: number; stroke: StrokeGeometry; paths: string[] };

export function within({ x, y }: Point, size: Size): Point {
  const limit = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(n * 10) / 10));
  return { x: limit(x, size.width), y: limit(y, size.height) };
}

export function markAt(draft: Drawing, to: Point, size: Size): Mark | null {
  const { tool, stroke, width, ink, paths } = draft;
  const from = stroke.points[0];
  const line = `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  let path: string | null;
  switch (tool) {
    case "arrow":
      path = arrowPath(from, to, width, size);
      break;
    case "region":
      path = Math.abs(from.x - to.x) < width || Math.abs(from.y - to.y) < width ? null :
        `M ${from.x} ${from.y} H ${to.x} V ${to.y} H ${from.x} Z`;
      break;
    case "line":
      path = Math.hypot(to.x - from.x, to.y - from.y) < width ? null : line;
      break;
    case "draw": {
      const last = stroke.points[stroke.points.length - 1];
      if (stroke.points.length < 4096 && (last.x !== to.x || last.y !== to.y)) {
        const done = addStrokePoint(stroke, to);
        if (done) paths.push(done);
      }
      path = stroke.points.length > 1 ? openStrokePath(stroke) : null;
      break;
    }
  }
  return path ? { paths: [...paths, path], width, ink, region: tool === "region" } : null;
}

export function keyboardPoint(point: Point, key: string, size: Size, coarse: boolean): Point | null {
  const unit = coarse ? Math.max(5, Math.round(Math.min(size.width, size.height) / 20)) : 1;
  const { x, y } = point;
  switch (key) {
    case "ArrowUp": return within({ x, y: y - unit }, size);
    case "ArrowDown": return within({ x, y: y + unit }, size);
    case "ArrowLeft": return within({ x: x - unit, y }, size);
    case "ArrowRight": return within({ x: x + unit, y }, size);
    default: return null;
  }
}

export async function paintImage(image: HTMLImageElement, size: Size, marks: readonly Mark[]) {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  try {
    const context = canvas.getContext("2d");
    if (!context) throw Error("COPY_WRITE");
    context.drawImage(image, 0, 0, size.width, size.height);
    context.lineCap = "round";
    context.lineJoin = "round";
    for (const mark of marks) {
      context.lineWidth = mark.width;
      context.strokeStyle = INKS[mark.ink];
      context.fillStyle = INKS[mark.ink] + "26";
      for (const path of mark.paths) {
        const shape = new Path2D(path);
        if (mark.region) context.fill(shape);
        context.stroke(shape);
      }
    }
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((value) => value?.size && value.type === "image/png" ? resolve(value) : reject(Error("COPY_WRITE")), "image/png");
    });
    if (blob.size > 16 * 1024 * 1024) throw Error("COPY_LIMIT");
    return blob.arrayBuffer();
  } finally {
    canvas.width = canvas.height = 0;
  }
}
