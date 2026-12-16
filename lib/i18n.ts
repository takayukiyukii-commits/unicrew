/** 同梱の日英辞書。初回は英語、既存の選択と旧設定は引き継ぐ。 */
"use client";

import { useEffect, useState, useCallback, useSyncExternalStore } from "react";
import { createInstance } from "i18next";
import { initReactI18next, useTranslation as useI18next } from "react-i18next";
import ja from "./messages/ja/common.json";
import en from "./messages/en/common.json";
import chatJa from "./messages/ja/chat.json";
import chatEn from "./messages/en/chat.json";
import { displayText, format, type TextValues } from "./display-names/bindings";
import { currentNames, useDisplayNames } from "./display-names/store";
import { detectExistingUser, resolveInitialLocale } from "./locales";

export type Locale = "ja" | "en";

const STORAGE_KEY = "unicrew.locale";
const LEGACY_ADDONS_KEY = "unicrew.addons.locale";

/** 値が変わったとき購読者に通知するための軽量 pub/sub。 */
const listeners = new Set<() => void>();
let currentLocale: Locale | null = null;

function readStored(): Locale | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "ja" || raw === "en") return raw;
    // 旧キー（AddonsSectionで使われていた）にフォールバック
    const legacy = window.localStorage.getItem(LEGACY_ADDONS_KEY);
    if (legacy === "ja" || legacy === "en") return legacy;
  } catch {
    /* noop */
  }
  return null;
}

/** 現在のロケール（ストア → OS推測 の順で解決）。SSRでは "en"。 */
export function getLocale(): Locale {
  if (currentLocale) return currentLocale;
  const stored = readStored();
  if (stored) {
    currentLocale = stored;
    return currentLocale;
  }
  if (typeof window === "undefined") return "en";
  // 2026-12-13 段1：新しく使う人は英語。今まで使っている人は今までどおり OS から推す（lib/locales.ts・R3）
  let existing = false;
  try {
    existing = detectExistingUser((k) => window.localStorage.getItem(k) !== null);
  } catch {
    existing = false;
  }
  currentLocale = resolveInitialLocale({
    stored: null,
    legacy: null,
    isExistingUser: existing,
    osLang: typeof navigator === "undefined" ? null : navigator.language,
  });
  return currentLocale;
}

/** 初回起動判定: 言語選択がまだ保存されていない。 */
export function isLocaleUnset(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === null;
  } catch {
    return false;
  }
}

/** ロケールを保存して全コンポーネントに通知。 */
export function setLocale(locale: Locale): void {
  currentLocale = locale;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, locale);
      // 旧キーも同期しておく（AddonsSection 側の互換）
      window.localStorage.setItem(LEGACY_ADDONS_KEY, locale);
    } catch {
      /* noop */
    }
    try {
      document.documentElement.lang = locale;
    } catch {
      /* noop */
    }
  }
  listeners.forEach((cb) => {
    try { cb(); } catch { /* noop */ }
  });
  void syncRustLocale(locale);
}

/**
 * Rust 側（エラーや部屋の進み具合の文）にも言語を伝える（2026-12-05 引継ぎの残り3）。
 * デスクトップアプリの中でだけ送る。届かなくても画面は動く（Rust の文が日本語のままになるだけ）。
 */
export function syncRustLocale(locale: Locale): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (!("__TAURI_INTERNALS__" in window)) return Promise.resolve();
  return import("@tauri-apps/api/core")
    .then(({ invoke }) => invoke("set_ui_locale", { locale }))
    .then(() => undefined)
    .catch(() => { /* 古い版の Rust には無い命令。日本語のまま */ });
}

/** React 外から購読したい場合用。 */
export function subscribeLocale(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

// 翻訳は端末内で完結する。ドットはキーの一部。AI の返事など差し込み値を再解釈しない。
const instance = createInstance();
void instance.use(initReactI18next).init({
  resources: { en: { common: en, chat: chatEn }, ja: { common: ja, chat: chatJa } },
  lng: "en", fallbackLng: "en", defaultNS: "common", ns: ["common", "chat"],
  keySeparator: false, nsSeparator: false, initAsync: false,
  react: { useSuspense: false },
});

type Vars = TextValues;

// 元の訳は、指示文・保存記録・既定名での検索にも使う。画面の名称は React 側だけに適用する。
export function translateMessage(ns: "common" | "chat", key: string, locale: Locale, vars?: Vars) {
  return format(instance.t(key, { ns, lng: locale, skipInterpolation: true }), vars);
}

/** 翻訳ルックアップ。未知キーはキー自身を返す。 `{var}` プレースホルダは vars で置換。 */
export function t(
  key: string,
  varsOrLocale?: Record<string, string | number> | Locale,
  maybeLocale?: Locale,
): string {
  let vars: Record<string, string | number> | undefined;
  let locale: Locale | undefined;
  if (typeof varsOrLocale === "string") {
    locale = varsOrLocale;
  } else {
    vars = varsOrLocale;
    locale = maybeLocale;
  }
  return translateMessage("common", key, locale ?? getLocale(), vars);
}

/**
 * React hook: 現在のロケールと t() を返す。setLocale で全体が再描画される。
 */
export function useTranslation() {
  const locale = useSyncExternalStore(
    (cb) => subscribeLocale(cb),
    () => getLocale(),
    () => "en" as Locale,
  );
  const names = useDisplayNames();
  const { t: lookup } = useI18next("common", { i18n: instance, lng: locale });
  const translate = useCallback(
    (key: string, vars?: Record<string, string | number>) =>
      displayText(key, lookup(key, { skipInterpolation: true }), locale, currentNames(locale), vars),
    [lookup, locale],
  );
  return { locale, t: translate, setLocale, names: names[locale], nameSets: names };
}

/** クライアント側でマウント直後にロケールを反映するための helper。 */
export function useLocaleInit(followStorage = false) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const loc = getLocale();
    try { document.documentElement.lang = loc; } catch { /* noop */ }
    void syncRustLocale(loc);
    setReady(true);
    if (!followStorage) return;
    // 別窓では本体の設定を読むだけにする。遅れて届いた通知を保存し直さない。
    const refresh = (event: StorageEvent) => {
      if (event.key !== null && event.key !== STORAGE_KEY && event.key !== LEGACY_ADDONS_KEY) return;
      const before = currentLocale;
      currentLocale = null;
      const next = getLocale();
      if (next === before) return;
      document.documentElement.lang = next;
      listeners.forEach((cb) => cb());
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [followStorage]);
  return ready;
}
