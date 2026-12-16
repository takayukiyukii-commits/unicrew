"use client";

import { useCallback } from "react";
import { displayText } from "../display-names/bindings";
import { currentNames } from "../display-names/store";
import { translateMessage, useTranslation, type Locale } from "../i18n";
import ja from "../messages/ja/chat.json";
import en from "../messages/en/chat.json";

export type OfficeKey = keyof typeof ja;

export const officeMessages: Record<Locale, Readonly<Record<OfficeKey, string>>> = { ja, en };

export function officeT(key: OfficeKey, locale: Locale, vars?: Record<string, string | number>): string {
  return translateMessage("chat", key, locale, vars);
}

export function useOfficeT() {
  const { locale, names } = useTranslation();
  const t = useCallback((key: OfficeKey, vars?: Record<string, string | number>) =>
    displayText(key, officeT(key, locale), locale, currentNames(locale), vars), [locale]);
  return { t, locale, names };
}

