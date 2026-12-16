import { afterEach, describe, expect, it, vi } from "vitest";
import { stillDiagram } from "./diagram-image";
import { drawDiagram } from "./diagram-queue";
import { renderDiagram } from "./diagram-render";
import { closedFence, diagramFits, diagramSize, mathDisplay, mathFits, mayContainMath } from "./markdown-formats";
import { plannedResets, applyResets } from "./settings-registry";
import { updateSettings, syncLiveSettings } from "./settings-store";
import { loadSettings } from "./storage";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("会話の数式と図", () => {
  it("開始記号と閉じる記号を確かめる。書きかけでは描かない", () => {
    expect(mayContainMath("$5 だけ")).toBe(false);
    expect(mayContainMath("$X\n$Y")).toBe(false);
    for (const s of ["$x$", "\\(x\\)", "\\[a+b\\]", "$$\na+b\n$$", "~~~math"]) expect(mayContainMath(s)).toBe(true);
    expect(mayContainMath("$x$".repeat(200_000))).toBe(false);
    expect(mathDisplay("language-math math-inline", "\\[a+b\\]")).toBe(true);
    expect(mathDisplay("language-math math-inline", "$a$")).toBe(false);
    expect(mathDisplay("language-math", "a")).toBeNull();
    expect(closedFence("````mermaid\nA\n```", 1)).toBe(false);
    expect(closedFence("```mermaid\nA\n~~~", 1)).toBe(false);
    expect(closedFence("~~~math\nA\n> ~~~", 1)).toBe(true);
    expect(closedFence("```mermaid\nA\n```", 2)).toBe(false);
    expect(closedFence("```mermaid\r\nA\r\n```", 1)).toBe(true);
  });
  it("上限内の式と図だけを描き、外部参照や書き換えを行わない", () => {
    expect(mathFits("a".repeat(4000))).toBe(true);
    expect(mathFits("a".repeat(4001))).toBe(false);
    for (const op of ["href", "includegraphics", "gdef", "newcommand", "htmlClass"]) {
      expect(mathFits("\\" + op + "{example}")).toBe(false);
    }
    expect(diagramFits("graph TD\n" + "x\n".repeat(249))).toBe(false);
    expect(diagramFits("x".repeat(16_000))).toBe(true);
    expect(diagramFits("x".repeat(16_001))).toBe(false);
    expect(diagramSize(4000, 4000)).toBe(true);
    for (const pair of [[4001, 4000], [8193, 5], [Infinity, 4], [0, 30]]) {
      expect(diagramSize(pair[0], pair[1])).toBe(false);
    }
    const image = stillDiagram('<svg><g style="fill:url(https://example.test/img)" /><image href="https://example.test"/><path marker-end="url(#tip)"/></svg>', 128, 125);
    const xml = decodeURIComponent(image.split(",")[1]);
    expect(xml).not.toContain("example.test");
    expect(xml).toContain("url(#tip)");
    expect(xml).toContain('width="128"');
    expect(() => stillDiagram("<svg/><svg/>", 1, 3)).toThrow();
    expect(() => stillDiagram("<svg/>", 9000, 3)).toThrow("limit");
  });
  it("フローチャートと順序図を端末内で静止画にする", async () => {
    // ワーカーと同じく DOM の文字幅測定が使えない状態で確認する。
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    for (const text of ["flowchart LR\n  A[受付] --> B[完了]", "sequenceDiagram\n  A->>B: done"]) {
      const graph = await renderDiagram(text);
      expect(graph.width).toBeGreaterThan(0);
      expect(stillDiagram(graph.svg, graph.width, graph.height)).toMatch(/^data:image\/svg\+xml/);
    }
    await expect(renderDiagram("just text")).rejects.toThrow();
    await expect(renderDiagram("a".repeat(16_001))).rejects.toThrow("limit");
  });
  it("同時に2図。開いていない会話の待ちと実行を破棄し、描画が止まったら8秒で終える", async () => {
    vi.useFakeTimers();
    const sent = vi.fn(), stopped = vi.fn();
    vi.stubGlobal("Worker", class { postMessage = sent; terminate = stopped; });
    const controllers = Array.from({ length: 4 }, () => new AbortController());
    const tasks = controllers.map((c, i) => drawDiagram("graph TD\nA-->B" + i, c.signal)
      .catch((error) => error.message));
    expect(sent).toHaveBeenCalledTimes(2);
    controllers[2].abort();
    controllers[0].abort();
    expect(sent).toHaveBeenLastCalledWith("graph TD\nA-->B3");
    expect(stopped).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(8000);
    expect(await Promise.all(tasks)).toEqual(["aborted", "limit", "aborted", "limit"]);
    expect(stopped).toHaveBeenCalledTimes(3);
  });
  it("設定は別の窓へ反映し、見た目だけを元へ戻せる", () => {
    const base = loadSettings();
    updateSettings({ mathRendering: true, renderDiagrams: false, ctrlEnterToSend: true });
    const latest = syncLiveSettings(base, loadSettings());
    expect(latest.mathRendering).toBe(true);
    expect(latest.renderDiagrams).toBe(false);
    const reset = applyResets(latest, plannedResets(latest, "appearance"));
    expect(reset.mathRendering).toBeUndefined();
    expect(reset.renderDiagrams).toBeUndefined();
    expect(reset.ctrlEnterToSend).toBe(true);
  });
});
