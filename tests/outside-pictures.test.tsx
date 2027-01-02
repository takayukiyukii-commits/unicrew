import { act, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Markdown } from "@/components/Markdown";
import { PastConversation } from "@/components/PastConversation";
import { useReplyActions } from "@/components/office/ReplyActions";
import { setLocale } from "@/lib/i18n";
import type { Thread } from "@/lib/types";

const open = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/web-view", async (original) => ({ ...await original<typeof import("@/lib/web-view")>(), openSystemPage: open }));
vi.mock("@/lib/diagram-queue", () => ({ drawDiagram: () => new Promise(() => {}) }));

// 返事・過去の会話・資料の別窓と同じ部品の組で描き、外の画像を取りに行く物が1つも出ないことを見る。
const format = { mathRendering: true };
function Reply({ children }: { children: string }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const office = { id: "o", workspace: "D:/x", staff: [] };
  const components = useReplyActions({ office, here: true, box, set() {}, max: 1000 } as never);
  return <Markdown openFiles actions format={format} components={components}>{children}</Markdown>;
}
const past = (content: string) => ({ id: "t", title: "t", createdAt: 1, updatedAt: 1,
  messages: [{ id: "m", role: "assistant", content, createdAt: 1 }] }) as unknown as Thread;
const places: [string, (text: string) => ReactNode][] = [
  ["確定した返事", (text) => <Reply>{text}</Reply>],
  ["過去の会話", (text) => <PastConversation thread={past(text)} format={format} onOpenOffice={() => {}} />],
  ["資料の別窓", (text) => <Markdown format={format}>{text}</Markdown>],
  ["更新のお知らせ", (text) => <Markdown>{text}</Markdown>],
  ["図と数式のある返事", (text) => <Reply>{text + "\n\n```mermaid\nflowchart TD\n A --> B\n```\n"}</Reply>],
];
const secret = "https://pictures.example/p.png?d=SECRET";
const fetched = /<(?:img|link)[^>]*(?:src|srcset|href|imagesrcset)="[^"]*pictures\.example/i;

let host: HTMLDivElement;
let root: Root;
const draw = (node: ReactNode) => act(async () => root.render(node));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  open.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it.each(places)("%s：外の画像は、表示しただけでは取りに行かず、押したら開くリンクになる", async (_, view) => {
  for (const [text, shown] of [
    [`調べました。\n\n![売上のグラフ](${secret})\n\n以上です。`, "画像を開く：売上のグラフ"],
    [`調べました。\n\n![](${secret})\n\n以上です。`, "画像を開く"],
    [`調べました。\n\n![表][p]\n\n以上です。\n\n[p]: ${secret}`, "画像を開く：表"],
    ["調べました。\n\n![短い書き方](//pictures.example/p.png?d=SECRET)\n\n以上です。", "画像を開く：短い書き方"],
  ]) {
    expect(renderToString(view(text))).not.toMatch(fetched);
    await draw(view(text));
    expect(host.innerHTML + document.head.innerHTML).not.toMatch(fetched);
    expect(host.textContent).toContain("以上です。");
    const link = [...host.querySelectorAll("a")].find((item) => item.textContent === shown)!;
    expect(new URL(link.href).host).toBe("pictures.example");
    expect(link.title).toContain("pictures.example/p.png?d=SECRET");
  }
  expect(open).not.toHaveBeenCalled();
});

it("返事の画像を押したときだけ、ブラウザで開く", async () => {
  await draw(<Reply>{`![グラフ](${secret})`}</Reply>);
  expect(open).not.toHaveBeenCalled();
  await act(async () => host.querySelector("a")!.click());
  expect(open.mock.calls).toEqual([[secret]]);
});

it("リンクの中の画像は、そのリンクの文字にする。リンクを二重にしない", async () => {
  await draw(<Markdown format={format}>{"[![試験の結果](https://pictures.example/b.svg)](https://code.example/repo) [![](https://pictures.example/c.svg)](https://code.example/two)"}</Markdown>);
  const links = [...host.querySelectorAll("a")];
  expect(links.map((link) => [link.textContent, link.getAttribute("href")]))
    .toEqual([["試験の結果", "https://code.example/repo"], ["画像", "https://code.example/two"]]);
  expect(host.innerHTML).not.toMatch(fetched);
});

it("アプリの中の画像は、今までどおり表示する", async () => {
  await draw(<Markdown>{"![印](/brand/mark.png)"}</Markdown>);
  expect(host.querySelector("img")!.getAttribute("src")).toBe("/brand/mark.png");
});
