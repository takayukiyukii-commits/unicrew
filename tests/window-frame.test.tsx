import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

// OS の題名の行を出さない窓（Windows のメイン窓）のための部品。
// 印のある窓でだけ3つのボタンが出て本体の命令を呼ぶか、上の行をつかんだときだけ窓が動くか、
// 右上のボタンと重なる行にだけ余白の印が付くか、本体の側の印と許可がそろっているかを確かめる。
const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");
type Owner = { __UNICREW_WINDOW_BUTTONS__?: boolean };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock("@tauri-apps/api/window");
  delete (window as Owner).__UNICREW_WINDOW_BUTTONS__;
  document.body.replaceChildren();
});

function row() {
  const box = document.body.appendChild(document.createElement("div"));
  box.innerHTML = `
    <div id="outside"><p id="plain">本文</p></div>
    <header data-window-grab="" id="row">
      <span id="text">UNICREW</span>
      <div><h1 id="title"><bdi id="deep">会話の題</bdi></h1></div>
      <button id="button"><svg id="icon"></svg></button>
      <a id="link" href="#x">リンク</a>
      <label id="label">欄<input id="input" /></label>
      <span id="tab" tabindex="0">押せる</span>
      <span id="still" tabindex="-1">押せない</span>
      <span id="edit" contenteditable="true">書ける</span>
      <span id="role" role="tab">タブ</span>
      <dialog id="dialog" open><p id="in-dialog">小窓の中</p></dialog>
      <div role="menu" id="menu"><div id="in-menu">余白</div></div>
      <div role="region" tabindex="-1" data-thread-details-card="" id="card"><div id="in-card">余白</div></div>
    </header>`;
  return (id: string) => box.querySelector<HTMLElement>("#" + id)!;
}

it("印は本体が置いた窓でだけ真になる", async () => {
  const { ownsWindowButtons } = await import("@/lib/window-frame");
  expect(ownsWindowButtons()).toBe(false);
  (window as Owner).__UNICREW_WINDOW_BUTTONS__ = true;
  expect(ownsWindowButtons()).toBe(true);
});

it("上の行の、押せる物でない所だけが窓をつかむ。ボタン・入力欄・行の中に開く小窓やメニューはつかまない", async () => {
  const { grabsWindow } = await import("@/lib/window-frame");
  const get = row();
  const path = (id: string) => {
    const out: EventTarget[] = [];
    for (let el: Node | null = get(id); el; el = el.parentNode) out.push(el);
    return out;
  };
  for (const id of ["row", "text", "title", "deep", "still"]) expect(grabsWindow(path(id)), id).toBe(true);
  for (const id of ["button", "icon", "link", "label", "input", "tab", "edit", "role", "dialog", "in-dialog", "menu", "in-menu", "card", "in-card", "plain", "outside"]) {
    expect(grabsWindow(path(id)), id).toBe(false);
  }
});

it("1回押すと窓を動かし、2回続けて押すと大きさを切り替える。右ボタンやボタンの上では何もせず、ほかの聞き手も止めない", async () => {
  const { watchWindowGrab } = await import("@/lib/window-frame");
  const get = row();
  const frame = { startDragging: vi.fn(async () => {}), toggleMaximize: vi.fn(async () => {}) };
  const other = vi.fn();
  const stop = watchWindowGrab(async () => frame);
  document.addEventListener("mousedown", other);
  const press = (id: string, init: MouseEventInit) => {
    const event = new MouseEvent("mousedown", { bubbles: true, composed: true, cancelable: true, button: 0, detail: 1, ...init });
    get(id).dispatchEvent(event);
    return event;
  };
  try {
    expect(press("text", {}).defaultPrevented).toBe(true);
    await Promise.resolve();
    expect([frame.startDragging.mock.calls.length, frame.toggleMaximize.mock.calls.length]).toEqual([1, 0]);
    press("deep", { detail: 2 });
    await Promise.resolve();
    expect([frame.startDragging.mock.calls.length, frame.toggleMaximize.mock.calls.length]).toEqual([1, 1]);
    // 右ボタン・3回目・ボタンの上・行の外では動かさない
    expect(press("text", { button: 2 }).defaultPrevented).toBe(false);
    press("text", { detail: 3 });
    expect(press("button", {}).defaultPrevented).toBe(false);
    press("plain", {});
    await Promise.resolve();
    expect([frame.startDragging.mock.calls.length, frame.toggleMaximize.mock.calls.length]).toEqual([1, 1]);
    // 外側を押したら閉じるメニューなどの聞き手には、どの押し方も届く
    expect(other).toHaveBeenCalledTimes(6);
    stop();
    expect(press("text", {}).defaultPrevented).toBe(false);
    await Promise.resolve();
    expect(frame.startDragging).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    document.removeEventListener("mousedown", other);
  }
});

type Entry = { target: Element; isIntersecting: boolean };
type Made = { margin: string; seen: Set<Element>; fire: (entries: Entry[]) => void; closed: boolean };
const box = (left: number, top: number, right: number, bottom: number) =>
  ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) });

/** 重なりの見張り（IntersectionObserver）の代役と、窓の大きさ 1400×900・幅 138 のボタンの入れ物を用意する */
async function rowsStage() {
  const made: Made[] = [];
  class Watcher {
    private self: Made;
    constructor(fire: (entries: Entry[]) => void, options: { rootMargin: string }) {
      this.self = { margin: options.rootMargin, seen: new Set<Element>(), fire, closed: false };
      made.push(this.self);
    }
    observe(el: Element) { this.self.seen.add(el); }
    unobserve(el: Element) { this.self.seen.delete(el); }
    disconnect() { this.self.closed = true; this.self.seen.clear(); }
  }
  vi.stubGlobal("IntersectionObserver", Watcher);
  vi.resetModules();
  const frame = await import("@/lib/window-frame");
  const page = document.documentElement;
  Object.defineProperty(page, "clientWidth", { configurable: true, value: 1400 });
  Object.defineProperty(page, "clientHeight", { configurable: true, value: 900 });
  const buttons = document.body.appendChild(document.createElement("div"));
  Object.defineProperty(buttons, "offsetWidth", { configurable: true, value: 138 });
  const place = (top: number, bottom: number) => {
    const el = document.body.appendChild(document.createElement("div"));
    el.getBoundingClientRect = () => box(0, top, 1400, bottom);
    return el;
  };
  const size = () => [buttons.style.getPropertyValue("--window-buttons-height"), buttons.style.getPropertyValue("--window-buttons-top")];
  const restore = () => { for (const key of ["clientWidth", "clientHeight"]) Reflect.deleteProperty(page, key); };
  return { ...frame, made, page, buttons, place, size, restore };
}

it("右上のボタンと重なった行にだけ余白の印が付き、いちばん上の行の高さにボタンの高さを合わせる。離れたら外す", async () => {
  const { windowRow, watchWindowRows, UNDER_BUTTONS, made, page, buttons, place, size, restore } = await rowsStage();
  const header = place(0, 44);
  const below = place(44, 80);
  // 見張りが始まる前に付いた行も、始まってから付いた行も見張る
  const dropHeader = windowRow(header)!;
  const stop = watchWindowRows(buttons);
  try {
    const dropBelow = windowRow(below)!;
    expect(windowRow(null)).toBeUndefined();
    const first = made.at(-1)!;
    // 窓 1400×900・ボタンの幅 138・上から 28 の帯。端が接するだけの行を数えないよう 1px 内側
    expect(first.margin).toBe("0px 0px -873px -1263px");
    expect([...first.seen]).toEqual([header, below]);
    first.fire([{ target: header, isIntersecting: true }, { target: below, isIntersecting: false }]);
    expect([header.hasAttribute(UNDER_BUTTONS), below.hasAttribute(UNDER_BUTTONS)]).toEqual([true, false]);
    expect(size()).toEqual(["44px", "0px"]);
    // 上に帯が出て見出しが下がったら、見出しの余白を外し、ボタンは元の高さに戻す
    first.fire([{ target: header, isIntersecting: false }]);
    expect(header.hasAttribute(UNDER_BUTTONS)).toBe(false);
    expect(size()).toEqual(["", ""]);
    // 窓の大きさが変わったら、箱を取り直して見張り直す
    Object.defineProperty(page, "clientWidth", { configurable: true, value: 900 });
    Object.defineProperty(page, "clientHeight", { configurable: true, value: 600 });
    window.dispatchEvent(new Event("resize"));
    const second = made.at(-1)!;
    expect([first.closed, second.margin, [...second.seen]]).toEqual([true, "0px 0px -573px -763px", [header, below]]);
    second.fire([{ target: header, isIntersecting: true }]);
    // 行が消えるときは見張りから外し、印も消す
    dropHeader();
    expect([header.hasAttribute(UNDER_BUTTONS), [...second.seen]]).toEqual([false, [below]]);
    dropBelow();
    second.fire([{ target: below, isIntersecting: true }]);
    stop();
    expect([second.closed, below.hasAttribute(UNDER_BUTTONS)]).toEqual([true, true]);
  } finally {
    stop();
    restore();
  }
});

it("ボタンの上下の位置は下にある行に合わせる。上から少し離れた行は中央をそろえ、2段に折り返した高い行・離れた行ではもとの高さのまま", async () => {
  const { windowRow, watchWindowRows, made, buttons, place, size, restore } = await rowsStage();
  const tool = place(6, 38);      // ページを見る欄の道具の行（上に 6px の余白）
  const wrapped = place(0, 67);   // 2段に折り返した端末の道具の行
  const card = place(20, 46);     // 上から離れた行（高さは合う範囲でも、上の端が遠いので合わせない）
  const band = place(0, 36);      // 上に出る知らせの帯
  const drops = [tool, wrapped, card, band].map((el) => windowRow(el)!);
  const stop = watchWindowRows(buttons);
  try {
    const watch = made.at(-1)!;
    const only = (...on: HTMLElement[]) => watch.fire([tool, wrapped, card, band].map((target) => ({ target, isIntersecting: on.includes(target) })));
    only(tool);
    expect(size()).toEqual(["38px", "6px"]);
    only(wrapped);
    expect(size()).toEqual(["", ""]);
    only(card);
    expect(size()).toEqual(["", ""]);
    // 上の端に近い行が2つあるときは、いちばん上の行（同じなら低いほう）に合わせる
    only(tool, band);
    expect(size()).toEqual(["36px", "0px"]);
    only(tool, wrapped);
    expect(size()).toEqual(["", ""]);
    stop();
    expect(size()).toEqual(["", ""]);
  } finally {
    stop();
    drops.forEach((drop) => drop());
    restore();
  }
});

it("別の窓へ出した会話（別の文書）の行は見張らない。OS の題名の行がある窓に余白を足さない", async () => {
  const { windowRow, watchWindowRows, made, buttons, place, restore } = await rowsStage();
  const here = place(0, 44);
  const other = document.implementation.createHTMLDocument("別の窓");
  const there = other.body.appendChild(other.createElement("header"));
  const drop = windowRow(here)!;
  expect(windowRow(there)).toBeUndefined();
  const stop = watchWindowRows(buttons);
  try {
    expect([...made.at(-1)!.seen]).toEqual([here]);
  } finally {
    stop();
    drop();
    restore();
  }
});

/** 窓 1400×900、右上に 46×44 のボタン3つ、窓いっぱいの地（fixed）とその中の小窓、中央の <dialog> を置く */
function coverStage() {
  const page = document.documentElement;
  Object.defineProperty(page, "clientWidth", { configurable: true, value: 1400 });
  Object.defineProperty(page, "clientHeight", { configurable: true, value: 900 });
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, rect: ReturnType<typeof box>, style = "") => {
    const el = parent.appendChild(document.createElement(tag));
    el.getBoundingClientRect = () => rect;
    if (style) el.setAttribute("style", style);
    return el;
  };
  const buttons = make("div", document.body, box(1262, 0, 1400, 44));
  const keys = ["minimize", "size", "close"].map((name, index) => {
    const key = make("button", buttons, box(1262 + 46 * index, 0, 1308 + 46 * index, 44));
    key.dataset.name = name;
    return key;
  });
  const cover = make("div", document.body, box(0, 0, 1400, 900), "position: fixed");
  const card = make("div", cover, box(300, 150, 1100, 750));
  const inner = make("button", card, box(1040, 160, 1090, 190));
  // 角まで広がった小窓の「閉じる」が、窓のボタンの場所に重なっているとき
  const corner = make("button", cover, box(1320, 10, 1390, 40));
  const dialog = make("dialog", document.body, box(400, 200, 1000, 700));
  const plain = make("div", document.body, box(0, 0, 1400, 900));
  const small = make("div", document.body, box(100, 0, 700, 400), "position: fixed");
  const restore = () => { for (const key of ["clientWidth", "clientHeight"]) Reflect.deleteProperty(page, key); };
  return { buttons, keys, cover, card, inner, corner, dialog, plain, small, restore };
}

it("外側の地（窓いっぱいの暗い所・dialog の外側）だけを地と見る。小窓の中身・窓いっぱいでない物・固定でない物は地ではない", async () => {
  const { onCover } = await import("@/lib/window-frame");
  const { cover, card, inner, dialog, plain, small, restore } = coverStage();
  try {
    expect(onCover(cover, 1377, 20)).toBe(true);
    expect([onCover(card, 600, 300), onCover(inner, 1060, 170)]).toEqual([false, false]);
    // dialog は、箱の外（::backdrop）を押したときだけ
    expect([onCover(dialog, 1377, 20), onCover(dialog, 399, 300), onCover(dialog, 600, 300), onCover(dialog, 999, 699)]).toEqual([true, true, false, false]);
    expect([onCover(plain, 600, 20), onCover(small, 600, 20), onCover(null, 0, 0), onCover(document, 0, 0)]).toEqual([false, false, false, false]);
  } finally { restore(); }
});

it("確認の小窓が開いていても、外側の地ごしに窓のボタンを押せる。地の「押したら閉じる」は動かさず、小窓の中身が重なる所は中身が勝つ", async () => {
  const { watchWindowGrab } = await import("@/lib/window-frame");
  const { buttons, keys, cover, corner, dialog, restore } = coverStage();
  const frame = { startDragging: vi.fn(async () => {}), toggleMaximize: vi.fn(async () => {}) };
  const pressed: string[] = [];
  for (const key of keys) key.addEventListener("click", () => pressed.push(key.dataset.name!));
  const dismissed = vi.fn();
  cover.addEventListener("click", dismissed);
  dialog.addEventListener("click", dismissed);
  const cornerHit = vi.fn();
  corner.addEventListener("click", cornerHit);
  const fire = (el: HTMLElement, type: string, x: number, y: number, init: MouseEventInit = {}) => {
    const event = new MouseEvent(type, { bubbles: type !== "mouseleave", composed: true, cancelable: true, button: 0, detail: 1, clientX: x, clientY: y, ...init });
    el.dispatchEvent(event);
    return event;
  };
  const tap = (el: HTMLElement, x: number, y: number) => { fire(el, "mousedown", x, y); return fire(el, "click", x, y); };
  const stop = watchWindowGrab(async () => frame, buttons);
  try {
    // 地ごしに「閉じる」「最大化」「最小化」。地の聞き手には届かない。押したら、指している印は消す
    fire(cover, "mousemove", 1377, 20);
    expect(keys.map((key) => key.hasAttribute("data-hover"))).toEqual([false, false, true]);
    expect(tap(cover, 1377, 20).defaultPrevented).toBe(true);
    expect(keys.some((key) => key.hasAttribute("data-hover"))).toBe(false);
    tap(cover, 1331, 20);
    tap(dialog, 1285, 20);
    expect(pressed).toEqual(["close", "size", "minimize"]);
    expect(dismissed).not.toHaveBeenCalled();
    // ボタンの上では窓をつかまない
    expect(frame.startDragging).not.toHaveBeenCalled();
    // ボタンの外の地は、いつもどおり地の聞き手に届く（小窓が閉じる）
    expect(tap(cover, 600, 300).defaultPrevented).toBe(false);
    expect(dismissed).toHaveBeenCalledTimes(1);
    // よそで押し始めて、ボタンの上で離しただけでは働かない（OS のボタンと同じ）
    fire(cover, "mousedown", 600, 300);
    fire(cover, "click", 1377, 20);
    // 押し始めと離した所が別のボタンでも働かない
    fire(cover, "mousedown", 1285, 20);
    fire(cover, "click", 1377, 20);
    expect(pressed).toEqual(["close", "size", "minimize"]);
    // 小窓の中身（角まで広がった小窓の「閉じる」）が重なっている所は、中身が受ける
    tap(corner, 1377, 20);
    expect([cornerHit.mock.calls.length, pressed.length]).toEqual([1, 3]);
    // dialog の中（箱の内側）を押したときも、窓のボタンは働かない
    tap(dialog, 600, 300);
    expect(pressed.length).toBe(3);
    // 指している間だけ印が付き、離れたら・窓の外へ出たら消える
    fire(cover, "mousemove", 1285, 20);
    expect(keys.map((key) => key.hasAttribute("data-hover"))).toEqual([true, false, false]);
    fire(cover, "mousemove", 1377, 20);
    expect(keys.map((key) => key.hasAttribute("data-hover"))).toEqual([false, false, true]);
    fire(corner, "mousemove", 1377, 20);
    expect(keys.some((key) => key.hasAttribute("data-hover"))).toBe(false);
    fire(dialog, "mousemove", 1331, 20);
    expect(keys.map((key) => key.hasAttribute("data-hover"))).toEqual([false, true, false]);
    fire(document.documentElement, "mouseleave", 1331, -1);
    expect(keys.some((key) => key.hasAttribute("data-hover"))).toBe(false);
    // 見張りを止めたら、何もしない。印も残さない
    fire(cover, "mousemove", 1377, 20);
    stop();
    expect(keys.some((key) => key.hasAttribute("data-hover"))).toBe(false);
    expect(tap(cover, 1377, 20).defaultPrevented).toBe(false);
    expect(pressed.length).toBe(3);
  } finally {
    stop();
    restore();
  }
});

it("確認の小窓が開いていても、外側の地のいちばん上の帯をつかむと窓が動く。帯の下・小窓の中・ボタンの入れ物を渡さないときは動かさない", async () => {
  const { watchWindowGrab } = await import("@/lib/window-frame");
  const { buttons, cover, card, dialog, restore } = coverStage();
  const frame = { startDragging: vi.fn(async () => {}), toggleMaximize: vi.fn(async () => {}) };
  const counts = () => [frame.startDragging.mock.calls.length, frame.toggleMaximize.mock.calls.length];
  const down = (el: HTMLElement, x: number, y: number, detail = 1) => {
    const event = new MouseEvent("mousedown", { bubbles: true, composed: true, cancelable: true, button: 0, detail, clientX: x, clientY: y });
    el.dispatchEvent(event);
    return event;
  };
  // ボタンの入れ物を渡さない見張り（これまでの形）は、地では動かさない
  const plain = watchWindowGrab(async () => frame);
  expect(down(cover, 600, 20).defaultPrevented).toBe(false);
  plain();
  const stop = watchWindowGrab(async () => frame, buttons);
  try {
    expect(down(cover, 600, 20).defaultPrevented).toBe(true);
    await Promise.resolve();
    expect(counts()).toEqual([1, 0]);
    down(dialog, 600, 43, 2);
    await Promise.resolve();
    expect(counts()).toEqual([1, 1]);
    // 帯（上から 44px）の下、小窓の中身、dialog の箱の中では動かさない
    expect(down(cover, 600, 44).defaultPrevented).toBe(false);
    expect(down(card, 600, 20).defaultPrevented).toBe(false);
    expect(down(dialog, 600, 300).defaultPrevented).toBe(false);
    await Promise.resolve();
    expect(counts()).toEqual([1, 1]);
  } finally {
    stop();
    restore();
  }
});

async function mount(flag: boolean, maximized: boolean) {
  const calls: string[] = [];
  let resized: (() => void) | undefined;
  const current = {
    minimize: async () => { calls.push("minimize"); },
    toggleMaximize: async () => { calls.push("toggleMaximize"); },
    close: async () => { calls.push("close"); },
    startDragging: async () => { calls.push("startDragging"); },
    isMaximized: async () => maximized,
    onResized: async (handler: () => void) => { resized = handler; return () => { calls.push("unlisten"); }; },
  };
  vi.doMock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => current }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetModules();
  if (flag) (window as Owner).__UNICREW_WINDOW_BUTTONS__ = true;
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { setLocale } = await import("@/lib/i18n");
  const { WindowButtons } = await import("@/components/WindowButtons");
  setLocale("ja");
  const box = document.body.appendChild(document.createElement("div"));
  const view = createRoot(box);
  await React.act(async () => view.render(React.createElement(WindowButtons)));
  await React.act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return { box, calls, React, resize: (value: boolean) => { maximized = value; resized?.(); },
    close: () => React.act(async () => view.unmount()) };
}

it("印のない窓では、窓のボタンを出さず、本体の命令も呼ばない", async () => {
  const { box, calls, close } = await mount(false, false);
  try {
    expect(box.innerHTML).toBe("");
    expect(calls).toEqual([]);
  } finally { await close(); }
});

it("印のある窓では3つのボタンが出て、押すと最小化・大きさの切り替え・閉じるを本体に頼む。最大化の間は「元に戻す」になる", async () => {
  const { box, calls, React, resize, close } = await mount(true, false);
  try {
    const buttons = [...box.querySelectorAll<HTMLButtonElement>("[data-window-buttons] button")];
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["最小化", "最大化", "閉じる"]);
    // キーボードの順番には入れない（OS の題名の行のボタンと同じ）
    expect(buttons.every((b) => b.tabIndex === -1 && b.type === "button")).toBe(true);
    for (const button of buttons) await React.act(async () => { button.click(); await new Promise((done) => setTimeout(done, 0)); });
    expect(calls).toEqual(["minimize", "toggleMaximize", "close"]);
    // スナップやキー操作で最大化されたときも、大きさが変わった知らせで読み直す
    await React.act(async () => { resize(true); await new Promise((done) => setTimeout(done, 0)); });
    const size = box.querySelector<HTMLButtonElement>("[data-window-size]")!;
    expect([size.dataset.windowSize, size.getAttribute("aria-label")]).toEqual(["restore", "元に戻す（縮小）"]);
    // ボタンの上を押しても、窓をつかまない
    const press = new MouseEvent("mousedown", { bubbles: true, composed: true, cancelable: true, button: 0, detail: 1 });
    size.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(false);
  } finally { await close(); }
  expect(calls.at(-1)).toBe("unlisten");
  expect(calls).not.toContain("startDragging");
});

it("起動のとき最大化されていれば、最初から「元に戻す」を出す", async () => {
  const { box, close } = await mount(true, true);
  try {
    expect(box.querySelector("[data-window-size]")?.getAttribute("data-window-size")).toBe("restore");
  } finally { await close(); }
});

it("製品名の横の印は、絵が渡されたときだけ「UNICREW」の文字の前に出る（メニューの名前の欄・メニューの行の両方）", async () => {
  const picture = "data:image/png;base64,iVBORw0KGgo=";
  const show = async (mark: string | undefined) => {
    if (mark) vi.stubEnv("NEXT_PUBLIC_UNICREW_MARK", mark);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.resetModules();
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { ChatMenu } = await import("@/components/office/ChatMenu");
    const { AppMenuBar } = await import("@/components/AppMenuBar");
    const box = document.body.appendChild(document.createElement("div"));
    const view = createRoot(box);
    await React.act(async () => view.render(React.createElement("div", null,
      React.createElement(ChatMenu, { menus: [] }), React.createElement(AppMenuBar, { menus: [] }))));
    const brand = box.querySelector<HTMLElement>("[data-app-menu]")!;
    const bar = box.querySelector<HTMLElement>("[data-window-grab]")!;
    const result = { brand: brand.innerHTML, bar: bar.firstElementChild!.innerHTML, grab: bar.getAttribute("data-window-grab"),
      marks: [...box.querySelectorAll<HTMLImageElement>("img[data-brand-mark]")].map((img) => [img.getAttribute("src"), img.width, img.height, img.alt]) };
    await React.act(async () => view.unmount());
    box.remove();
    return result;
  };
  const without = await show(undefined);
  expect(without.marks).toEqual([]);
  expect(without.brand.startsWith("UNICREW")).toBe(true);
  const withMark = await show(picture);
  expect(withMark.marks).toEqual([[picture, 16, 16, ""], [picture, 16, 16, ""]]);
  // 絵は文字の前。文字「UNICREW」はどちらにも残す
  expect(withMark.brand).toMatch(/^<img[^>]*data-brand-mark[^>]*>UNICREW/);
  expect(withMark.bar).toMatch(/^<img[^>]*data-brand-mark[^>]*>UNICREW/);
  expect(withMark.grab).toBe("");
});

it("本体と画面で、印の名前・外す窓・許可がそろっている", () => {
  const rust = read("src-tauri/src/conversation_window.rs");
  const flag = /__UNICREW_[A-Z_]+__/.exec(read("lib/window-frame.ts"))![0];
  // 題名の行を外すのは Windows のメイン窓を作るときだけ。同じ所で画面に印を置く
  expect(rust).toMatch(/#\[cfg\(windows\)\]\r?\n\s*let main = main\.decorations\(false\)\.initialization_script\(OWN_BUTTONS\);/);
  expect(rust).toContain(`const OWN_BUTTONS: &str = "window.${flag}=true;";`);
  expect(rust.match(/decorations\(/g)).toHaveLength(1);
  // 設定のファイルは、どの OS でも同じ（題名の行あり）のまま
  const config = JSON.parse(read("src-tauri/tauri.conf.json"));
  expect(config.app.windows.map((w: { decorations?: boolean }) => w.decorations)).toEqual([true]);
  expect(config.app.security.capabilities).toContain("window-frame");
  const allowed = JSON.parse(read("src-tauri/capabilities/window-frame.json"));
  expect([allowed.identifier, allowed.windows, allowed.platforms]).toEqual(["window-frame", ["main"], ["windows"]]);
  expect(allowed.permissions).toEqual([
    "core:window:allow-start-dragging", "core:window:allow-minimize", "core:window:allow-toggle-maximize", "core:window:allow-close",
  ]);
  // ほかの窓にも付く決まりには、窓を動かす・閉じる許可を足していない
  const shared = JSON.parse(read("src-tauri/capabilities/default.json")).permissions as string[];
  for (const permission of allowed.permissions) expect(shared).not.toContain(permission);
  // 最大化しているかを読む許可は、もとの決まり（core:window:default）に入っている
  expect(shared).toContain("core:window:default");
  // 窓のボタンは body のすぐ下に置く（上に重ねる欄を下げる決まりが、この並びで当たる）
  expect(read("app/layout.tsx")).toMatch(/<body[^>]*>[\s\S]*<WindowButtons \/>[\s\S]*\{children\}/);
  const css = read("app/globals.css");
  expect(css).toContain("body:has(> .window-buttons) .crew-shell .unicrew-side[data-overlay=true]:not(:has(.unicrew-review))");
  expect(css).toContain("body:has(> .window-buttons) .settings-overlay { padding-top: 3rem; }");
  // 会話と AI の設定の板（z-index 40）は窓のボタンより下にある。角が重なると、板の「閉じる」を押したつもりで窓が閉じる
  expect(css).toContain("body:has(> .window-buttons) .crew-shell [data-office-panel] { top: 50px; }");
  const panels = read("components/office/OfficeDialogs.tsx").match(/<aside [^>]*\bright-3 top-3 z-40\b[^>]*>/g) ?? [];
  expect(panels).toHaveLength(2);
  for (const panel of panels) expect(panel).toContain('data-office-panel=""');
  expect(css).toContain(".window-buttons button:is(:hover, [data-hover])");
  expect(css).toContain("padding-top: var(--window-buttons-top, 0px);");
  expect(read("components/WindowButtons.tsx")).toContain("watchWindowGrab(frame, bar.current)");
  for (const locale of ["ja", "en"]) {
    const text = JSON.parse(read(`lib/messages/${locale}/common.json`));
    for (const key of ["window.buttons", "window.minimize", "window.maximize", "window.restore", "window.close"]) {
      expect(typeof text[key], `${locale} ${key}`).toBe("string");
    }
  }
});
