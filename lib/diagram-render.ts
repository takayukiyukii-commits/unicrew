// T3 Code 64fe9a63 apps/web/src/components/chat/MermaidDiagram.tsx の種類別読込み。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { detectType, load, render } from "pele/lazy";
import { diagramFits, diagramSize, MAX_GRAPH, MAX_EDGES, MAX_SVG } from "./markdown-formats";

export async function renderDiagram(source: string) {
  if (!diagramFits(source)) throw Error("limit");
  const type = detectType(source);
  if (!type || !await load(type)) throw Error("diagram");
  const { svg, width, height } = render(source, {
    links: false, images: false, autoDirection: false, linkSchemes: [], imageSchemes: [],
    limit: MAX_GRAPH, maxEdges: MAX_EDGES, outputLimit: MAX_SVG,
  });
  if (svg.length > MAX_SVG || !diagramSize(width, height)) throw Error("limit");
  return { svg, width, height };
}
