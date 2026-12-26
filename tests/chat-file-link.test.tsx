import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Markdown } from "@/components/Markdown";
import { chatLinks, FileLinks } from "@/components/office/WebLinks";
import { setLocale } from "@/lib/i18n";
import { collectThreadFindRanges } from "@/lib/office/thread-find";
import { loadRemarkPlugins } from "@/lib/remark-plugins";

const invoke = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/toast", () => ({ showToast: toast }));

let host: HTMLDivElement;
let root: Root;
const open = vi.fn();
const links = () => [...host.querySelectorAll<HTMLElement>("[data-file-link]")];
const reply = (text: string, workspace: string | null = "D:/work") =>
  <FileLinks.Provider value={workspace ? { workspace, open } : null}>
    <div data-agent-body=""><Markdown openFiles format={{ mathRendering: true }} components={chatLinks}>{text}</Markdown></div>
  </FileLinks.Provider>;
const draw = (node: React.ReactNode) => act(async () => root.render(node));
const press = (node: HTMLElement) => act(async () => { node.click(); await new Promise((r) => setTimeout(r)); });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  invoke.mockReset().mockImplementation(async (_: string, { rel }: { rel: string }) => "D:/work/" + rel);
  toast.mockReset();
  open.mockReset();
  await Promise.all([loadRemarkPlugins(), import("remark-math"), import("katex")]);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  if (vi.isFakeTimers()) vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const text = "`src/app.ts:42` と `docs/見積.md` と [表](out/a.csv) と [`b.ts`](src/b.ts#L3) と [D:/work/c.md](D:/work/c.md)。地の文の d.ts、`npm run build`、`4.7`、"
  + "`https://example.test/e.md`、[`f.ts`](https://example.test/f.ts)、[目次](#top)、[便り](mailto:a@b.test)\n\n```\nsrc/g.ts\n```";

it.each([["ふだんの文", "", 0], ["数式を含む文", "\n\n行内の $x+y$ と $$z$$", 2]])("%s：場所だけが押せる", async (_, more, formulas) => {
  await draw(reply(text + more));
  expect(host.querySelectorAll("math")).toHaveLength(formulas);
  expect(links().map((l) => l.textContent)).toEqual(["src/app.ts:42", "docs/見積.md", "表", "b.ts", "D:/work/c.md"]);
  expect(links()[0].title).toBe("src/app.ts を開く");
  expect(host.querySelectorAll("[data-file-link] [data-file-link], a [data-file-link]")).toHaveLength(0);
  expect([...host.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://example.test/f.ts", "#top", "mailto:a@b.test"]);
  // 表示しただけでは調べない
  expect(invoke).not.toHaveBeenCalled();
  for (const link of links()) await press(link);
  expect(open.mock.calls.map(([file]) => file)).toEqual(
    ["src/app.ts", "docs/見積.md", "out/a.csv", "src/b.ts", "c.md"].map((f) => "D:/work/" + f));
  expect(toast).not.toHaveBeenCalled();
  expect(collectThreadFindRanges(host, "app.ts:42")).toHaveLength(1);
});

it.each([["ふだんの文", ""], ["数式を含む文", "\n\n$$x$$"]])("%s：全部書いてある行き先は、表示の名前ではなく行き先で開く", async (_, more) => {
  await draw(reply("[見積](D:/work/見積.md)、[app.ts](D:/work/web/app.ts:42)、[表](/D:/work/out/a.csv)、[図](D:\\work\\b.png)、[外](E:/a.md)" + more));
  expect(links().map((l) => l.textContent)).toEqual(["見積", "app.ts", "表", "図", "外"]);
  expect(links()[2].title).toBe("D:/work/out/a.csv を開く");
  expect(host.querySelectorAll("a")).toHaveLength(0);
  for (const link of links()) await press(link);
  expect(open.mock.calls.map(([file]) => file)).toEqual(["見積.md", "web/app.ts", "out/a.csv", "b.png"].map((f) => "D:/work/" + f));
  expect(toast.mock.calls).toEqual([["この作業フォルダの中に見つかりません：E:/a.md", "error"]]);
  // 作業フォルダが無い会話では、今までどおりただの文字
  await draw(reply("[見積](D:/work/見積.md)" + more, null));
  expect(links()).toHaveLength(0);
  expect(host.querySelectorAll("a")).toHaveLength(0);
});

it.each([["ふだんの文", ""], ["数式を含む文", "\n\n$$x$$"]])("%s：file:/// は書いてある場所で開く。開けない種類の住所は、同じ名前の別のファイルを探さない", async (_, more) => {
  await draw(reply("[app.ts](file:///D:/work/web/app.ts)、[見積](file:///D:/work/%E8%A6%8B%E7%A9%8D.md)、[README.md](file:///E:/other/README.md)、"
    + "[b.ts](vscode://file/D:/work/web/b.ts)、[`e.ts`](vscode://file/D:/work/web/e.ts)、[c.ts](file://server/share/c.ts)、[d.ts:10](d.ts:10)" + more));
  expect(links().map((l) => l.textContent)).toEqual(["app.ts", "見積", "README.md", "d.ts:10"]);
  expect(host.querySelectorAll("a")).toHaveLength(0);
  for (const link of links()) await press(link);
  expect(open.mock.calls.map(([file]) => file)).toEqual(["web/app.ts", "見積.md", "d.ts"].map((f) => "D:/work/" + f));
  expect(toast.mock.calls).toEqual([["この作業フォルダの中に見つかりません：E:/other/README.md", "error"]]);
});

it("Mac・Linux の file:/// も、/ から始まる場所として読む", async () => {
  invoke.mockImplementation(async (_: string, { rel }: { rel: string }) => "/home/a/work/" + rel);
  await draw(reply("[app.ts](file:///home/a/work/web/app.ts)", "/home/a/work"));
  await press(links()[0]);
  expect(open.mock.calls).toEqual([["/home/a/work/web/app.ts"]]);
});

it("マウスで1回押すと少し待って開く。ダブルクリックで名前を選んだときと、待つ間に会話を離れたときは開かない", async () => {
  await draw(reply("`a.md`"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const click = (detail: number) => act(async () => { links()[0].dispatchEvent(new MouseEvent("click", { bubbles: true, detail })); });
  const wait = (ms = 350) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await click(1);
  await wait(299);
  expect(invoke).not.toHaveBeenCalled();
  await wait(1);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(open.mock.calls).toEqual([["D:/work/a.md"]]);
  await click(1);
  await click(2);
  await wait();
  // 2回目の知らせが来なくても、文字が選ばれていれば開かない
  await click(1);
  document.getSelection()!.selectAllChildren(links()[0]);
  await wait();
  document.getSelection()!.removeAllRanges();
  await click(1);
  await draw(reply("終わり"));
  await wait();
  expect(open).toHaveBeenCalledTimes(1);
});

it("探している間に会話を離れた・文字を選び始めたときは、後から開かない・知らせない", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let finish: (found: string | Error) => void = () => {};
  invoke.mockImplementation(() => new Promise((yes, no) => { finish = (found) => typeof found === "string" ? yes(found) : no(found); }));
  const start = async () => {
    await draw(reply("`a.md`"));
    await act(async () => {
      links()[0].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      await vi.advanceTimersByTimeAsync(350);
    });
  };
  const end = (found: string | Error) => act(async () => { finish(found); await vi.advanceTimersByTimeAsync(0); });
  for (const found of ["D:/work/a.md", "", new Error("x")]) {
    await start();
    await draw(reply("終わり"));
    await end(found);
  }
  await start();
  document.getSelection()!.selectAllChildren(links()[0]);
  await end("D:/work/a.md");
  document.getSelection()!.removeAllRanges();
  expect(invoke).toHaveBeenCalledTimes(4);
  expect(open).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
  await start();
  await end("D:/work/a.md");
  expect(open).toHaveBeenCalledTimes(1);
  // キーで開くときも同じ。押す前から選んであった文字は、開く邪魔をしない
  const enter = () => act(async () => { links()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await enter();
  document.getSelection()!.selectAllChildren(links()[0]);
  await end("D:/work/a.md");
  expect(open).toHaveBeenCalledTimes(1);
  await enter();
  await end("D:/work/a.md");
  expect(open).toHaveBeenCalledTimes(2);
  await enter();
  document.getSelection()!.removeAllRanges();
  await end("D:/work/a.md");
  expect(open).toHaveBeenCalledTimes(3);
});

it("キーでも開く。ダブルクリックの2回目・文字を選んでいる間は開かない", async () => {
  await draw(reply("`a.md`"));
  const [link] = links();
  expect(link.tabIndex).toBe(0);
  const key = (init: KeyboardEventInit) => act(async () => {
    link.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...init }));
    await new Promise((r) => setTimeout(r));
  });
  await key({ repeat: true });
  await key({ isComposing: true });
  await act(async () => { link.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })); });
  document.getSelection()!.selectAllChildren(link);
  await press(link);
  document.getSelection()!.removeAllRanges();
  expect(invoke).not.toHaveBeenCalled();
  await key({});
  expect(open.mock.calls).toEqual([["D:/work/a.md"]]);
});

it("外の場所・見つからない物・調べられないときは、開かずに知らせる", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await draw(reply("`../secret.md` `E:/work/a.md` `D:/work2/a.md` `gone.md` `broken.md`"));
  const [up, drive, next, gone, broken] = links();
  for (const link of [up, drive, next]) await press(link);
  expect(invoke).not.toHaveBeenCalled();
  invoke.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("x"));
  await press(gone);
  await press(broken);
  expect(open).not.toHaveBeenCalled();
  expect(toast.mock.calls.map(([message]) => message)).toEqual([
    ...["../secret.md", "E:/work/a.md", "D:/work2/a.md", "gone.md"].map((p) => "この作業フォルダの中に見つかりません：" + p),
    "プレビューを開けませんでした。ファイルの場所を確認してください。",
  ]);
});

it("作業フォルダが無い会話・指定していない所ではただの文字。行内の数式の記号も変えない", async () => {
  await draw(reply("`a.md` [表](out/a.csv)", null));
  expect(links()).toHaveLength(0);
  expect(host.textContent).toBe("a.md 表");
  await draw(<FileLinks.Provider value={{ workspace: "D:/work", open }}><Markdown format={{}}>{"`a.md`"}</Markdown></FileLinks.Provider>);
  expect(links()).toHaveLength(0);
});

it("別の窓に出した会話でも開く", async () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  try {
    await draw(<FileLinks.Provider value={{ workspace: "D:/work", open }}>
      {createPortal(<Markdown openFiles format={{}} components={chatLinks}>{"`docs/a.md`"}</Markdown>, frame.contentDocument!.body)}
    </FileLinks.Provider>);
    await press(frame.contentDocument!.querySelector<HTMLElement>("[data-file-link]")!);
    expect(open).toHaveBeenCalledWith("D:/work/docs/a.md");
  } finally {
    await draw(null);
    frame.remove();
  }
});
