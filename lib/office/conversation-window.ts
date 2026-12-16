/**
 * T3 Code 64fe9a63 apps/web/src/threadPopoutStore.ts の窓の再利用、スタイル同期、
 * 描画先と後始末を移植。Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
 * UNICREW では接続・許可・未送信の原稿をメイン窓だけが管理する。
 */
import { isTauri } from "../tauri";
import { agentAddress } from "./agents";
import type { Office, Staff } from "./types";

export function conversationWindowKey(office: Office, staff: Staff): string | null {
  const address = agentAddress(staff);
  if (!office.id || !Number.isFinite(office.createdAt) || !address ||
      office.staff.filter((s) => s.id === staff.id).length !== 1 ||
      !office.staff.includes(staff) || (staff.lead && office.staff.filter((s) => s.lead).length !== 1)) return null;
  return JSON.stringify([office.id, office.createdAt, office.workspace, office.folderVisit,
    office.worktree?.branch ?? office.localBranch?.current, staff.lead, address]);
}

export function resolveConversationWindow(key: string, offices: Office[]) {
  let match: { office: Office; member: Staff } | undefined;
  for (const office of offices) {
    for (const member of office.staff) {
      if (conversationWindowKey(office, member) !== key) continue;
      if (match || offices.some((other) => other !== office && other.id === office.id)) return;
      match = { office, member };
    }
  }
  return match;
}

export interface ConversationWindow {
  key: string;
  id: string;
  view: Window;
  chat: HTMLDivElement;
}

// 元の文書で作った節点を移す。別窓に描いたボタンやフォームでも、React とブラウザーの型判定をそろえる。
function prepareParentNodes(child: Document) {
  for (const key of ["createElement", "createElementNS", "createTextNode", "createComment", "createDocumentFragment"] as const) {
    Object.defineProperty(child, key, { configurable: true, value: document[key].bind(document) });
  }
}

// about:blank では、読み込み済みの link を複製しても load が届かないことがある。
// 同梱の CSS は元の画面が読んだ内容を使い、別窓用に同じファイルを取り直さない。
function copyStyles(child: Document, source: Element) {
  if (source instanceof HTMLLinkElement && source.sheet && new URL(source.href).origin === location.origin) {
    try {
      const style = child.createElement("style");
      if (source.media) style.media = source.media;
      style.textContent = Array.from(source.sheet.cssRules, (rule) => rule.cssText).join("\n");
      return style;
    } catch (error) {
      console.warn("スタイルを直接読めなかったため元のリンクを使います", error);
    }
  }
  return child.importNode(source, true);
}

export function mirrorConversationStyles(child: Document) {
  const copies = new Map<Element, { node: Element; original: Node }>();
  const syncHead = () => {
    const sources = document.head.querySelectorAll('style, link[rel="stylesheet"]');
    const live = new Set(sources);
    for (const [source, copy] of copies) {
      if (live.has(source)) continue;
      copy.node.remove();
      copies.delete(source);
    }
    let anchor: ChildNode | null = null;
    for (const source of Array.from(sources).reverse()) {
      let copy = copies.get(source);
      if (!copy || !source.isEqualNode(copy.original)) {
        copy?.node.remove();
        copy = { node: copyStyles(child, source), original: source.cloneNode(true) };
        copies.set(source, copy);
      }
      if (copy.node.parentElement !== child.head || copy.node.nextSibling !== anchor) child.head.insertBefore(copy.node, anchor);
      anchor = copy.node;
    }
  };
  const syncRoot = () => {
    const source = document.documentElement;
    const target = child.documentElement;
    for (const name of target.getAttributeNames()) {
      if (!source.hasAttribute(name)) target.removeAttribute(name);
    }
    for (const name of source.getAttributeNames()) {
      if (name === "class" || name === "style" || name === "lang" || name === "dir" || name.startsWith("data-"))
        target.setAttribute(name, source.getAttribute(name) ?? "");
    }
  };
  syncHead();
  syncRoot();
  const headObserver = new MutationObserver(syncHead);
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true });
  const rootObserver = new MutationObserver(syncRoot);
  rootObserver.observe(document.documentElement, { attributes: true });
  return () => { headObserver.disconnect(); rootObserver.disconnect(); };
}

let serial = 0;

export type ViewAction = (action: "reserve" | "close" | "focus" | "return", id?: string) => Promise<string>;
const nativeView: ViewAction = async (action, id) => {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("conversation_view", { action, id });
};

interface PendingWindow {
  id: string;
  view: Window;
  release: () => void;
  ready: boolean;
  chat?: HTMLDivElement;
}

// スタイルが読み込まれる前に本文幅や履歴位置を測らない。起動に失敗したときは元の会話を残す。
export class ConversationWindows {
  constructor(private readonly native: ViewAction | null = isTauri() ? nativeView : null) {}
  private generation = 0;
  private windows = new Map<string, PendingWindow>();
  private opening = new Set<string>();
  private entries: ConversationWindow[] = [];
  private listeners = new Set<() => void>();
  snapshot = () => this.entries;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private update() {
    this.entries = Array.from(this.windows, ([key, item]) =>
      item.ready && item.chat ? [{ key, id: item.id, view: item.view, chat: item.chat }] : []).flat();
    for (const notify of this.listeners) notify();
  }
  close(key: string, view?: Window) {
    const saved = this.windows.get(key);
    if (!saved || (view && view !== saved.view)) return;
    this.windows.delete(key);
    saved.release();
    this.update();
    const fallback = () => { if (!saved.view.closed) saved.view.close(); };
    if (!this.native) fallback();
    else void this.native("close", saved.id).catch((error) => {
      console.warn("会話用の窓を閉じられませんでした", error);
      fallback();
    });
  }
  async bringBack(item: ConversationWindow, close: boolean) {
    if (this.windows.get(item.key)?.view !== item.view) return;
    if (this.native) await this.native("return", item.id);
    else window.focus();
    if (close) this.close(item.key, item.view);
  }
  closeAll = () => {
    this.generation++;
    for (const key of this.windows.keys()) this.close(key);
  };
  async open(key: string): Promise<boolean> {
    const existing = this.windows.get(key);
    if (existing && !existing.view.closed) {
      try {
        if (this.native) await this.native("focus", existing.id);
        else existing.view.focus();
        return true;
      } catch (error) {
        // WebView2 では窓を閉じたあとも、元の窓が一時的に closed=false を返す。
        if (error !== "CONVERSATION_MISSING") throw error;
        if (this.windows.get(key) !== existing) return false;
      }
    }
    if (existing) this.close(key);
    if (this.opening.has(key)) return true;
    this.opening.add(key);
    let pending: PendingWindow | undefined;
    const generation = this.generation;
    let unused: string | undefined;
    try {
      const id = this.native ? await this.native("reserve") : String(++serial);
      if (!/^[1-9][0-9]*$/.test(id)) return false;
      unused = id;
      if (generation !== this.generation) return false;
      const view = window.open("about:blank", "unicrew-conversation-" + id, "popup");
      if (!view) return false;
      const stop = () => this.close(key, view);
      let cleanup = () => {};
      const closed = new Promise<false>((resolve) => { cleanup = () => resolve(false); });
      const clock = window.setInterval(() => { if (view.closed) stop(); }, 750);
      const deadline = window.setTimeout(stop, 10_000);
      const release = () => {
        window.clearInterval(clock);
        window.clearTimeout(deadline);
        view.removeEventListener("pagehide", stop);
        cleanup();
      };
      const item: PendingWindow = { id, view, release, ready: false };
      unused = undefined;
      this.windows.set(key, item);
      pending = item;
      view.addEventListener("pagehide", stop, { once: true });
      const child = view.document;
      if (!child.body || child.URL !== "about:blank") return false;
      child.title = "UNICREW Beta";
      child.body.className = "h-screen overflow-hidden";
      prepareParentNodes(child);
      const disconnect = mirrorConversationStyles(child);
      const resolveClose = cleanup;
      cleanup = () => { disconnect(); resolveClose(); };
      const chat = document.createElement("div");
      chat.className = "flex h-full min-h-0 flex-col";
      child.body.appendChild(chat);
      const links = Array.from(child.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'));
      const loaded = links.filter((link) => !link.sheet).map((link) => new Promise<boolean>((resolve) => {
        link.addEventListener("load", () => resolve(true), { once: true });
        link.addEventListener("error", () => resolve(false), { once: true });
      }));
      const ready = await Promise.race([closed, Promise.all(loaded).then((values) => values.every(Boolean))]);
      if (!ready || view.closed || view.document !== child || this.windows.get(key) !== item) return false;
      window.clearTimeout(deadline);
      item.chat = chat;
      item.ready = true;
      pending = undefined;
      this.update();
      return true;
    } finally {
      if (pending) this.close(key, pending.view);
      this.opening.delete(key);
      if (unused && this.native) await this.native("close", unused);
    }
  }
}
