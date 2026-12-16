"use client";

// T3 Code 64fe9a63 apps/web/src/hooks/useLiveRegion.ts と
// apps/web/src/components/chat/ThreadActivityAnnouncer.tsx を現在の会話に合わせて変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { setWorkTitle } from "@/lib/attention";
import { t, type Locale } from "@/lib/i18n";
import { announcementLevel, nextReading, titleText, workStatus, type ReadingPosition } from "@/lib/office/chat-announcements";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { showToast } from "@/lib/toast";
import type { AppSettings } from "@/lib/types";

function liveRegion() {
  let region: HTMLDivElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(timer);
    if (region) region.textContent = "";
  };
  return {
    attach(node: HTMLDivElement | null) {
      if (!node) clear();
      region = node;
    },
    clear,
    say(text: string) {
      if (!region || !text || document.hidden) return;
      clearTimeout(timer);
      region.textContent = region.textContent === text ? text + "\u00a0" : text;
      timer = setTimeout(clear, 7000);
    },
  };
}

function makeAnnouncer() {
  const state = liveRegion();
  const body = liveRegion();
  let position: ReadingPosition | null = null;
  let after = 0;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(waiting);
    after = 0;
    position = null;
    state.clear();
    body.clear();
  };
  return {
    state, body, clear,
    update(view: Parameters<typeof nextReading>[0]) {
      if (document.hidden) { clear(); return; }
      const { current, reset, status, message, activity } = nextReading(view, position);
      if (reset) clear();
      if (position?.step !== current.step || message) clearTimeout(waiting);
      position = current;
      // 承認や質問の知らせが、直前の返事を上書きしないよう欄を分ける。
      state.say(status);
      if (message) {
        body.say(message);
        after = Date.now() + Math.min(15000, Math.max(2000, message.length * 50));
      }
      if (activity) {
        const speak = () => {
          body.say(activity);
          after = Date.now() + 2000;
        };
        const wait = after - Date.now();
        if (wait > 0) waiting = setTimeout(speak, wait);
        else speak();
      }
    },
  };
}

interface Props {
  active: boolean;
  blocked: boolean;
  office: Office | null;
  run: OfficeRun | null;
  direct: Staff | null;
  locale: Locale;
  settings: AppSettings;
}

export function ChatAnnouncements({ active, blocked, office, run, direct, locale, settings }: Props) {
  const [announcer] = useState(makeAnnouncer);
  const level = announcementLevel(settings.readerLevel);
  const current = active && office && run && run.officeId === office.id;
  const title = current && settings.readerTitle === true ? workStatus(run).kind : null;
  const failed = useRef(false);

  useEffect(() => {
    document.title = titleText(title, locale);
    let disposed = false;
    void setWorkTitle(title, locale === "en").then(() => {
      if (!disposed) failed.current = false;
    }, () => {
      if (disposed || failed.current) return;
      failed.current = true;
      showToast(t("reader.titleError", locale), "error");
    });
    return () => { disposed = true; };
  }, [title, locale]);
  useEffect(() => () => {
    document.title = "UNICREW Beta";
    void setWorkTitle(null, false).catch(() => { /* setWorkTitle が記録する */ });
  }, []);

  useLayoutEffect(() => {
    if (!current || blocked) { announcer.clear(); return; }
    // 表示に戻った時点の末尾を覚えて、次の返事から知らせる。
    const sync = () => announcer.update({ office, run, direct, locale, level });
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [announcer, current, blocked, office, run, direct, locale, level]);
  useLayoutEffect(() => announcer.clear, [announcer]);

  return <>
    <div className="sr-only" ref={announcer.state.attach} data-chat-status="" aria-live="polite" aria-atomic="true" />
    <div className="sr-only" ref={announcer.body.attach} data-chat-detail="" aria-live="polite" aria-atomic="true" />
  </>;
}
