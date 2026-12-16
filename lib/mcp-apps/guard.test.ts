// 道具の画面の守り（枠の中で動く台本）を、部品を差し替えた環境で実際に動かして確かめる。
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { frameDocument } from "./frame-doc";

const source = readFileSync("src-tauri/src/mcp_app_guard.js", "utf8");
type Handler = (event: object) => void;

function run(place: { ancestors?: string[]; protocol?: string } = {}) {
  const sent: unknown[][] = [], told: unknown[] = [];
  const handlers = new Map<string, Handler>();
  class Port { postMessage(value: unknown) { told.push([this, value]); } }
  class Channel {
    private a = new Port(); private b = new Port();
    get port1() { return this.a; }
    get port2() { return this.b; }
  }
  class Doc { get currentScript() { return null; } open() {} write() {} writeln() {} }
  class Mouse {
    constructor(private keys: Record<string, boolean> = {}) {}
    get ctrlKey() { return !!this.keys.ctrlKey; }
    get shiftKey() { return !!this.keys.shiftKey; }
    get metaKey() { return !!this.keys.metaKey; }
    get altKey() { return !!this.keys.altKey; }
    stopped = false;
  }
  class Base { preventDefault(this: { stopped: boolean }) { this.stopped = true; } }
  class El { insertAdjacentHTML() {} }
  const view: Record<string, unknown> = { origin: "null", top: { postMessage: (...all: unknown[]) => sent.push(all) }, RTCPeerConnection: class {}, WebTransport: class {} };
  const where = { ancestorOrigins: place.ancestors ?? ["null", "http://tauri.localhost"], protocol: place.protocol ?? "about:" };
  new Function("window", "location", "document", "Document", "MouseEvent", "Event", "Element", "MessagePort", "MessageChannel", "addEventListener", source)(
    view, where, new Doc(), Doc, Mouse, Base, El, Port, Channel, (name: string, fn: Handler) => handlers.set(name, fn));
  return { view, sent, told, handlers, Port, Channel, Mouse };
}

it("道具の画面の中だけで、外への口を消して押した知らせの線を渡す", () => {
  const { view, sent } = run();
  expect("RTCPeerConnection" in view || "WebTransport" in view).toBe(false);
  expect(sent).toHaveLength(1);
  expect(sent[0].slice(0, 2)).toEqual(["unicrew-press", "*"]);
  for (const other of [{ ancestors: ["http://tauri.localhost"] }, { ancestors: ["null", "https://example.com"] }, { protocol: "https:" }]) {
    const page = run(other);
    expect("RTCPeerConnection" in page.view).toBe(true);
    expect(page.sent).toEqual([]);
    expect(page.handlers.size).toBe(0);
  }
});

it("画面の台本が後から部品を差し替えても、線は渡らず、本物の押下だけが届く", () => {
  const { told, handlers, Port, Channel } = run();
  let stolen: unknown;
  Object.defineProperty(Channel.prototype, "port1", { configurable: true, get() { return stolen = this; } });
  Port.prototype.postMessage = function (this: unknown) { stolen = this; };
  handlers.get("pointerdown")!({ isTrusted: false });
  expect(told).toHaveLength(0);
  handlers.get("pointerdown")!({ isTrusted: true });
  expect(told).toHaveLength(1);
  expect(stolen).toBeUndefined();
});

it("新しい窓を開く押し方と、落として移動する動きだけを止める", () => {
  const { handlers, Mouse } = run();
  const stopped = (name: string, keys: Record<string, boolean> = {}) => { const e = new Mouse(keys); handlers.get(name)!(e); return e.stopped; };
  expect(stopped("click")).toBe(false);
  for (const key of ["ctrlKey", "shiftKey", "metaKey", "altKey"]) expect(stopped("click", { [key]: true }), key).toBe(true);
  for (const name of ["auxclick", "contextmenu", "dragover", "drop"]) expect(stopped(name), name).toBe(true);
});

const scripts = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

it("外側の紙は、UNICREW と中の画面の言葉だけを渡す", () => {
  const relay = scripts(frameDocument("<p>a</p>", null, false).split("<iframe")[0])[0];
  const parent = { postMessage: vi.fn() }, inner = { postMessage: vi.fn() };
  let hear!: (event: object) => void;
  new Function("addEventListener", "document", "parent", relay)((_: string, fn: typeof hear) => { hear = fn; },
    { querySelector: () => ({ contentWindow: inner }) }, parent);
  hear({ source: {}, data: "偽物" });
  expect(parent.postMessage).not.toHaveBeenCalled();
  expect(inner.postMessage).not.toHaveBeenCalled();
  hear({ source: parent, data: "a" });
  hear({ source: inner, data: "b" });
  expect(inner.postMessage.mock.calls).toEqual([["a", "*"]]);
  expect(parent.postMessage.mock.calls).toEqual([["b", "*"]]);
});

it("画面の中のリンクは移動させず、外の住所だけを確認に回す", () => {
  const doc = new DOMParser().parseFromString(frameDocument("<p>a</p>", null, false), "text/html");
  const links = scripts(doc.querySelector("iframe")!.getAttribute("srcdoc")!).find((code) => code.includes("ui/open-link"))!;
  const up = { postMessage: vi.fn() };
  const hears: { name: string; fn: Handler; early: boolean }[] = [];
  new Function("addEventListener", "document", "parent", "window", "scrollTo", links)(
    (name: string, fn: Handler, early?: boolean) => hears.push({ name, fn, early: !!early }),
    { currentScript: { remove() {} }, getElementById: () => null }, up, {}, () => {});
  const click = (attrs: Record<string, string>, trusted = true, used = false) => {
    const link = { matches: (by: string) => by.includes("target") ? "target" in attrs : true,
      getAttribute: (name: string) => attrs[name] ?? null, removeAttribute: (name: string) => { delete attrs[name]; } };
    const event = { isTrusted: trusted, defaultPrevented: used, composedPath: () => [link], preventDefault() { event.defaultPrevented = true; } };
    for (const hear of hears.filter((h) => h.name === "click").sort((a, b) => Number(b.early) - Number(a.early))) hear.fn(event);
    return event.defaultPrevented;
  };
  const blank: Record<string, string> = { href: "https://example.com/a", target: "_blank" };
  expect(click(blank)).toBe(true);
  expect(blank.target).toBeUndefined();
  expect(click({ "xlink:href": "//example.com/b" })).toBe(true);
  expect(up.postMessage.mock.calls.map(([m]) => [m.method, m.params.url])).toEqual([
    ["ui/open-link", "https://example.com/a"], ["ui/open-link", "https://example.com/b"]]);
  up.postMessage.mockClear();
  // 台本が作った偽の押下・画面の側が使ったクリック・外の住所でない物は、確認に回さない。
  click({ href: "https://example.com/c" }, false);
  click({ href: "https://example.com/d" }, true, true);
  click({ href: "file:///C:/a" });
  expect(up.postMessage).not.toHaveBeenCalled();
});
