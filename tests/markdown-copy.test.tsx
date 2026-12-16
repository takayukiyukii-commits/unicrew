import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Markdown } from "@/components/Markdown";
import { LiveAnswer } from "@/components/office/LiveAnswer";
import { setLocale } from "@/lib/i18n";
import { collectThreadFindRanges } from "@/lib/office/thread-find";
import { loadRemarkPlugins } from "@/lib/remark-plugins";
import { loadSettings } from "@/lib/storage";

const write = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", async (original) => ({ ...await original<typeof import("@/lib/tauri")>(), tryWriteClipboard: write }));
vi.mock("@/lib/toast", () => ({ showToast: toast }));
vi.mock("@/lib/diagram-queue", () => ({ drawDiagram: () => new Promise(() => {}) }));

let host: HTMLDivElement;
let root: Root;
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>(".code-frame button")];
const draw = (node: React.ReactNode) => act(async () => root.render(node));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  write.mockReset().mockResolvedValue(true);
  toast.mockReset();
  await Promise.all([loadRemarkPlugins(), import("remark-math"), import("katex")]);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const two = "先に打ちます。\n\n```sh\nif true; then\n  echo 1\n\nfi\n```\n\n次はこちら。\n\n    npm test\n\n終わり";

it.each([["ふだんの文", two, 0], ["数式を含む文", two + "\n\n$$\nx^2\n$$", 1]])("%s：枠の中身だけを写し、押した方だけ印が変わる", async (_, text, formulas) => {
  vi.useFakeTimers();
  await draw(<Markdown format={{ mathRendering: true }}>{text}</Markdown>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(host.querySelectorAll("math")).toHaveLength(formulas);
  const [first, second] = buttons();
  expect(buttons()).toHaveLength(2);
  expect(first.getAttribute("aria-label")).toBe("コードをコピー");
  await act(async () => first.click());
  expect(write.mock.calls).toEqual([["if true; then\n  echo 1\n\nfi"]]);
  expect(buttons().map((b) => b.getAttribute("aria-label"))).toEqual(["コピーしました", "コードをコピー"]);
  await act(async () => second.click());
  expect(write).toHaveBeenLastCalledWith("npm test");
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(buttons().map((b) => b.getAttribute("aria-label"))).toEqual(["コードをコピー", "コードをコピー"]);
});

it("図と数式の枠は今のまま。空白だけの枠・書き方の設定を渡さない所・写さない指定の所には出さない", async () => {
  await draw(<Markdown format={{ mathRendering: true }}>{"```mermaid\nflowchart TD\n A --> B\n```\n\n```math\nx^2\n```"}</Markdown>);
  expect(host.querySelector("math")).not.toBeNull();
  expect(host.querySelector(".code-frame")).toBeNull();
  await draw(<Markdown format={{}}>{"```\n  \n```"}</Markdown>);
  expect(host.querySelector("pre")).not.toBeNull();
  expect(host.querySelector(".code-frame")).toBeNull();
  await draw(<Markdown>{two}</Markdown>);
  expect(buttons()).toHaveLength(0);
  for (const text of [two, two + "\n\n$$\nx\n$$"]) {
    await draw(<Markdown format={{ mathRendering: true }} copyCode={false}>{text}</Markdown>);
    expect(host.querySelectorAll("pre")).toHaveLength(2);
    expect(buttons()).toHaveLength(0);
  }
});

it("書きかけの返事には出さない", async () => {
  vi.useFakeTimers();
  await draw(<LiveAnswer conversation="a" member="b" settings={loadSettings()}
    state={{ status: "working", draft: two + "\n\n続き\n\n", turns: 1 } as never} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(host.querySelector("pre")).not.toBeNull();
  expect(buttons()).toHaveLength(0);
});

it("写せないときは知らせ、印は変えない", async () => {
  write.mockResolvedValue(false);
  await draw(<Markdown format={{}}>{two}</Markdown>);
  await act(async () => buttons()[0].click());
  expect(toast).toHaveBeenCalledWith(expect.stringContaining("コピーできませんでした"), "error");
  expect(buttons()[0].getAttribute("aria-label")).toBe("コードをコピー");
});

it("会話内検索と読み上げの文字に、ボタンの言葉が混ざらない", async () => {
  await draw(<div data-agent-body=""><Markdown format={{}}>{two}</Markdown></div>);
  expect(buttons()).toHaveLength(2);
  expect(host.textContent).not.toContain("コピー");
  expect(collectThreadFindRanges(host, "コピー")).toHaveLength(0);
  expect(collectThreadFindRanges(host, "echo")).toHaveLength(1);
});
