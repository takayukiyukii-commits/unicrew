// T3 Code 64fe9a63 packages/shared/src/preview.ts、apps/web/src/browser/browserLinkTarget.ts を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { AppSettings } from "./types";

export const searchEngines = {
  duckduckgo: ["DuckDuckGo", "https://duckduckgo.com/?q=%s"],
  google: ["Google", "https://www.google.com/search?q=%s"],
  bing: ["Bing", "https://www.bing.com/search?q=%s"],
  brave: ["Brave", "https://search.brave.com/search?q=%s"],
  kagi: ["Kagi", "https://kagi.com/search?q=%s"],
  ecosia: ["Ecosia", "https://www.ecosia.org/search?q=%s"],
} as const;
export type SearchEngine = keyof typeof searchEngines | "custom";
export const profiles = ["default", "work", "private"] as const;
export type BrowserProfile = (typeof profiles)[number];
export type BrowserPrefs = Pick<AppSettings, "browserLinkTarget" | "browserPulls" | "browserFloating"
  | "browserSearchEngine" | "browserCustomSearchUrl" | "browserProfile" | "browserShowClicks" | "browserShowKeys">;

export function profileKey(value: unknown): BrowserProfile {
  return profiles.find((p) => value === p) ?? "default";
}

export function engineKey(value: unknown): SearchEngine | undefined {
  if (value === undefined) return "duckduckgo";
  if (value === "custom") return value;
  return (Object.keys(searchEngines) as (keyof typeof searchEngines)[]).find((id) => value === id);
}

const controls = /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u;
const reserved = new Set(["tauri.localhost", "ipc.localhost", "asset.localhost"]);

// リンクと手入力を区別する。会話のリンクを検索語として送らない。
export function webUrl(input: unknown): URL | undefined {
  if (typeof input !== "string" || input.length > 8192 || input.trim() !== input
    || controls.test(input) || input.includes("\\") || !/^https?:\/\/[^/?#\s]+/i.test(input)
    || input.split("://")[1].split(/[/?#]/, 1)[0].includes("@")) return;
  try {
    const url = new URL(input);
    const host = url.hostname.replace(/\.+$/, "");
    if (url.href.length > 8192 || !host || url.username || url.password || reserved.has(host)) return;
    return url;
  } catch {
    return;
  }
}

function fill(template: string, query: string) {
  return template.replaceAll("%s", encodeURIComponent(query));
}

// 検索語で送信先が変わらないことを確認する。書きかけの設定で他社へ送り直さない。
export function validTemplate(template: unknown): template is string {
  if (typeof template !== "string" || template.length > 2048 || /\s/.test(template)
    || !template.split("#", 1)[0].includes("%s") || template.includes("#")) return false;
  const first = webUrl(fill(template, "a"));
  const other = webUrl(fill(template, "b"));
  return !!first && !!other && first.origin === other.origin && first.href !== other.href;
}

export function searchTemplate(settings: BrowserPrefs): string | undefined {
  const key = engineKey(settings.browserSearchEngine);
  if (!key) return;
  if (key !== "custom") return searchEngines[key][1];
  const value = settings.browserCustomSearchUrl;
  return validTemplate(value) ? value : undefined;
}

type Resolution = { kind: "url" | "search"; url: string } | { kind: "invalid" | "template" };
const localName = /^(?:[a-z\d-]+\.)*localhost\.?$/i;
const localIp = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:.]+\])$/i;
const protocol = /^([a-z][a-z\d+.-]*):/i;
const hostPort = /^(?:localhost|[^/?#:@\s]+\.[^/?#:@\s]+):\d+(?:[/?#]|$)/i;

export function resolveAddress(raw: string, settings: BrowserPrefs): Resolution {
  const text = raw.trim();
  const invalid = { kind: "invalid" } as const;
  if (text.length === 0 || text.length > 8192 || controls.test(raw) || text.includes("\\")) return invalid;
  const explicit = /^https?:\/\//i.test(text);
  const relative = text.startsWith("//");
  const address = relative ? text.slice(2) : text;
  const link = (value: string): Resolution => {
    const url = webUrl(value);
    return url ? { kind: "url", url: url.href } : invalid;
  };
  if (explicit) return link(text);
  if (protocol.test(address) && !hostPort.test(address)) return invalid;
  if (/^(?:[./~?#]|[a-z]:\/)/i.test(address) || address.includes("@")) return invalid;
  const host = /^(?:\[[^\]]+\]|[^/?#:\s]+)/.exec(address)?.[0] ?? "";
  const local = localName.test(host) || localIp.test(host);
  if (relative || local || hostPort.test(address) || (host.includes(".") && (!/\s/.test(address) || /^[/?#]/.test(address.slice(host.length))))) {
    return link((local ? "http://" : "https://") + address);
  }
  if (!/\s/.test(address) && /[/?#:]/.test(address)) return invalid;
  const template = searchTemplate(settings);
  if (!template) return { kind: "template" };
  const search = webUrl(fill(template, text));
  return search ? { kind: "search", url: search.href } : invalid;
}

export interface LinkClick {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  button?: number;
}

export function linkTarget(url: URL, click: LinkClick, settings: BrowserPrefs, available: boolean,
  pull = url.hostname === "github.com" && /^\/[^/]+\/[^/]+\/pull\/\d+(?:\/|$)/.test(url.pathname)) {
  if (!available || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey || click.button === 1)
    return "system";
  return (pull ? settings.browserPulls === true : settings.browserLinkTarget === "app") ? "app" : "system";
}
