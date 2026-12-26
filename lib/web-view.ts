"use client";

import { useEffect, useState } from "react";
import type { PreviewKey } from "./preview-keys";
import type { PreviewAction } from "./shortcuts";
import type { PageTheme } from "./preview-display";
import { isTauri } from "./tauri";
import { type BrowserProfile, webUrl } from "./web-address";

export function useBrowserSupport() {
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    let current = true;
    if (!isTauri()) { setReady(false); return; }
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke<boolean>("browser_available"))
      .then((ok) => { if (current) setReady(ok === true); })
      .catch(() => { if (current) setReady(false); });
    return () => { current = false; };
  }, []);
  return ready;
}

export type WebState = { url: string | null; back: boolean; forward: boolean };
export type WebEvent = { id: string; state: "loading" | "ready" | "blocked" | "history" | "findFailed" | PreviewAction };
export type WebDisplay = {
  bounds: { x: number; y: number; width: number; height: number };
  zoom: number; theme: PageTheme; pageWidth: number; scrollX: number;
};
export type Operation =
  | { action: "open"; profile: BrowserProfile; url: string }
  | { action: "workspace"; url: string; lease: import("./browser-auth").LoginRequest }
  | { action: "place"; display: WebDisplay }
  | { action: "navigate"; url: string }
  | { action: "shortcuts"; bindings: PreviewKey[] }
  | { action: "find" | "address" | "back" | "forward" | "reload" | "state" | "hide" | "focus" | "close" };

export async function operate(id: string, request: Operation) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<WebState>("browser_surface", { id, request });
}

export async function onPageUpdate(receive: (event: WebEvent) => void) {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<WebEvent>("web-view://change", ({ payload }) => receive(payload));
}

export async function openFloatingPage(url?: string, profile?: BrowserProfile, newOnly = false) {
  if (url !== undefined && !webUrl(url)) throw new Error("WEB_URL");
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("browser_window", { url: url ?? null, profile: profile ?? null, ...(newOnly ? {newOnly} : {}) });
}

/** いつものブラウザやメールで開く。この製品だけが使う通信の中継を、開いた先に引き継がせない。 */
export async function openOutsidePage(url: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_web_page", { url });
}

export const mailLink = (href: string | undefined) => !!href && /^mailto:[^\s?@]+@[^\s?@]+$/i.test(href);
/** 別の窓に出した会話には、外のアプリを開く許可が無い。元の窓の側から開く。 */
export async function openMail(href: string) {
  if (!mailLink(href)) throw new Error("WEB_URL");
  await openOutsidePage(href);
}

export async function openSystemPage(input: string) {
  const url = webUrl(input);
  if (!url) throw new Error("WEB_URL");
  if (!isTauri()) {
    window.open(url.href, "_blank", "noopener,noreferrer");
    return;
  }
  await openOutsidePage(url.href);
}
