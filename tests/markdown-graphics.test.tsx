import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Markdown } from "@/components/Markdown";
import { loadRemarkPlugins } from "@/lib/remark-plugins";
import type { MarkdownSettings } from "@/lib/markdown-formats";

const renderGraph = vi.hoisted(() => vi.fn());
vi.mock("@/lib/diagram-queue", () => ({ drawDiagram: renderGraph }));

it("数式を明示して選んだ時も金額・変数・コード・リンクと未完の記述は保つ", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await Promise.all([loadRemarkPlugins(), import("katex"), import("remark-math")]);
  const host = document.createElement("div");
  const root = createRoot(host);
  const draw = async (s: string, format?: MarkdownSettings) => {
    await act(async () => root.render(<Markdown format={format}>{s}</Markdown>));
  };
  const mixed = "$5-$10, $FOO,$BAR and $x+y$, `$x$`, [note](https://example.test)\n\n$$\nx^2\n$$\n\n\\(z\\) and \\[a+b\\]";
  try {
    await draw(mixed, {});
    expect(host.querySelector("math")).toBeNull();
    await draw(mixed, { mathRendering: true });
    expect(host.querySelectorAll("math")).toHaveLength(4);
    expect(host.querySelectorAll('math[display="block"]')).toHaveLength(2);
    expect(host.textContent).toContain("$5-$10, $FOO,$BAR");
    expect(host.querySelector("p > code")?.textContent).toBe("$x$");
    expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.test");
    await draw("$$\na+b", { mathRendering: true });
    expect(host.querySelector("math")).toBeNull();
    expect(host.textContent).toContain("$$");
    await draw("~~~math\nx^2\n~~~", { mathRendering: true });
    expect(host.querySelector("math")).not.toBeNull();
    const button = host.querySelector("button")!;
    await act(async () => button.click());
    expect(host.querySelector("code")?.hidden).toBe(false);
    expect(host.querySelector("code")?.textContent).toBe("~~~math\nx^2\n~~~");
    await draw("```math\n\\includegraphics{https://example.test/image.png}\n```", { mathRendering: true });
    expect(host.querySelector("img,math,a")).toBeNull();
    expect(host.querySelector("[data-formula=error] code")?.textContent).toContain("includegraphics");
    await draw(mixed, { mathRendering: false });
    expect(host.querySelector("math")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("図は記述が閉じてから描き、後続の文章が変わっても同じ図を保つ。解除時は元のコードに戻す", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  renderGraph.mockReturnValue(new Promise(() => {}));
  const host = document.createElement("div");
  const root = createRoot(host);
  const draw = async (s: string, format?: MarkdownSettings) => {
    await act(async () => root.render(<Markdown format={format}>{s}</Markdown>));
  };
  const source = "```mermaid\nflowchart TD\n A --> B\n";
  try {
    await draw(source, {});
    await draw(source + "```");
    await draw(source + "```", { renderDiagrams: false });
    expect(renderGraph).not.toHaveBeenCalled();
    await draw(source + "```", {});
    await draw(source + "```\n\n続き", {});
    expect(renderGraph).toHaveBeenCalledTimes(1);
    expect(host.querySelector("details code")?.textContent).toBe("flowchart TD\n A --> B");
    const signal = renderGraph.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    await draw(source + "```", { renderDiagrams: false });
    expect(signal.aborted).toBe(true);
    expect(host.querySelector("pre > code.language-mermaid")?.textContent).toContain("A --> B");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
