"use client";

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { FIND_MOVE } from "@/lib/office/thread-find";
import { RequestJumps } from "./RequestJumps";
import { ThreadFind } from "./ThreadFind";
import { ArrowDown } from "lucide-react";
import { useOfficeT } from "@/lib/office/i18n";
import {
  createUpwardScrollDetector, initialTimelineFollow, isTimelineScrollTarget,
  readTimelinePosition, rememberTimelinePosition, restoreTop, snapshotPosition, transitionTimelineFollow,
} from "@/lib/office/timeline";

const FOLLOW = "unicrew:follow-latest";
export function followLatest(node: HTMLElement | null) {
  node?.dispatchEvent(new Event(FOLLOW));
}

/**
 * T3 Code の timelineViewport.ts と同じく、手で戻った時だけ追従を解除する。
 * 本人の文が増えたときは、スマホの RUNner や別の窓から送った物でも追従を再開する。裏で増えた返信・ツール・承認には引っ張られず、印だけを出す。
 * Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
 */
export function ChatTimeline({ threadKey, log, children, className = "", pending, mine, last }: {
  threadKey: string;
  log: RefObject<HTMLDivElement | null>;
  children: ReactNode;
  className?: string;
  pending?: boolean;
  /** いちばん新しい、本人の文の番号 */
  mine?: string;
  /** いちばん新しい発言の番号 */
  last?: string;
}) {
  const { t } = useOfficeT();
  const content = useRef<HTMLDivElement>(null);
  const [detached, setDetached] = useState(false);
  /** 末尾まで見た発言。離れて読んでいる間に増えた分は、まだ見ていない */
  const [read, setRead] = useState({ threadKey, last });
  if (read.threadKey !== threadKey || (!detached && read.last !== last)) setRead({ threadKey, last });
  const news = detached && read.last !== last;
  useLayoutEffect(() => {
    const node = log.current;
    const body = content.current;
    if (!node || !body) return;
    const view = node.ownerDocument.defaultView ?? window;
    const locationKey = view === window ? threadKey : JSON.stringify([view.name, threadKey]);
    let position = readTimelinePosition(locationKey);
    let follow = initialTimelineFollow(position?.atEnd ?? true);
    let width = 0;
    let frame = 0;
    let initialized = false;
    const upward = createUpwardScrollDetector({ top: node.scrollTop, height: node.scrollHeight });
    const measure = (programmatic = false) =>
      upward({ top: node.scrollTop, height: node.scrollHeight, programmatic });
    const atEnd = () => node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
    const apply = (type: "navigated" | "followEnd" | "reachedEnd" | "leftEnd") => {
      const next = transitionTimelineFollow(follow, { type });
      if (next.mode !== follow.mode) setDetached(next.mode === "released");
      follow = next;
    };
    const remember = () => {
      if (!initialized || !node.clientHeight) return;
      position = snapshotPosition(node, body, follow.mode === "following");
      rememberTimelinePosition(locationKey, position);
    };
    const schedule = () => {
      if (!frame) frame = view.requestAnimationFrame(() => { frame = 0; remember(); });
    };
    const release = () => {
      if (node.scrollHeight > node.clientHeight + 2) apply("navigated");
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && event.deltaY < 0 && isTimelineScrollTarget(event.target, node, event.deltaY, event)) release();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey ||
          !(event.target instanceof Element) || event.target.closest("textarea,input,select,[contenteditable=true]")) return;
      // 履歴自体にフォーカスがあるときだけ即時移動する。標準のアニメーションが残ると、
      // PageUp の直後に End を押しても、後から上へ動いて再び追従が外れてしまう。
      if (event.target === node && !event.shiftKey) {
        const page = Math.max(1, node.clientHeight - 32);
        let top: number;
        switch (event.key) {
          case "End": event.preventDefault(); end(); return;
          case "Home": top = 0; break;
          case "PageUp": top = node.scrollTop - page; break;
          case "PageDown": top = node.scrollTop + page; break;
          case "ArrowUp": top = node.scrollTop - 40; break;
          case "ArrowDown": top = node.scrollTop + 40; break;
          default: return;
        }
        event.preventDefault();
        if (top < node.scrollTop) release();
        node.scrollTop = Math.max(0, top);
        measure(true);
        apply(atEnd() ? "reachedEnd" : "leftEnd");
        remember();
        return;
      }
      if ((!event.shiftKey && ["ArrowUp", "PageUp", "Home"].includes(event.key)) ||
          (event.key === " " && event.shiftKey && !event.target.closest("button,summary,a"))) {
        if (isTimelineScrollTarget(event.target, node, -1)) release();
      }
    };
    const onScroll = () => {
      if (!node.clientHeight) return;
      // スクロールバー、タッチ、選択範囲のドラッグ、支援機能による移動も拾う。
      if (measure() && !atEnd()) release();
      apply(atEnd() ? "reachedEnd" : "leftEnd");
      schedule();
    };
    const end = () => {
      apply("followEnd");
      node.scrollTop = node.scrollHeight;
      measure(true);
      remember();
    };
    const layout = () => {
      if (!node.clientHeight) return;
      const newWidth = body.clientWidth;
      const reflowed = width !== newWidth;
      width = newWidth;
      if (follow.mode === "following") {
        // 返答と手動操作が同一フレームで重なっても、先に動いた読み手を優先。
        if (initialized && measure() && !atEnd()) release();
        else node.scrollTop = node.scrollHeight;
      } else if ((!initialized || reflowed) && position) {
        node.scrollTop = restoreTop(node, body, position);
      }
      initialized = true;
      measure(true);
      if (!atEnd()) apply("leftEnd");
      setDetached(follow.mode === "released");
      remember();
    };
    layout();
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(layout) : null;
    resize?.observe(node);
    resize?.observe(body);
    node.addEventListener("scroll", onScroll, { passive: true });
    node.addEventListener("wheel", onWheel, { passive: true });
    node.addEventListener("keydown", onKey);
    node.addEventListener(FOLLOW, end);
    node.addEventListener(FIND_MOVE, release);
    return () => {
      remember();
      resize?.disconnect();
      view.cancelAnimationFrame(frame);
      node.removeEventListener("scroll", onScroll);
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("keydown", onKey);
      node.removeEventListener(FOLLOW, end);
      node.removeEventListener(FIND_MOVE, release);
    };
  }, [threadKey, log]);
  const sent = useRef({ threadKey, mine });
  useLayoutEffect(() => {
    const before = sent.current;
    sent.current = { threadKey, mine };
    if (mine && before.threadKey === threadKey && before.mine !== mine) followLatest(log.current);
  }, [threadKey, mine, log]);
  const label = pending ? "timeline.confirm" : news ? "timeline.news" : "timeline.latest";

  return <>
    <ThreadFind key={threadKey} log={log} />
    <RequestJumps key={"jump"+threadKey} log={log} />
    {/* 上限で古い発言が消えても、追従中はブラウザーの位置補正を手動スクロールと取り違えない。 */}
    <div ref={log} data-chat-log="" tabIndex={0} role="region" aria-label={t("timeline.history")}
      style={{ overflowAnchor: detached ? "auto" : "none", scrollBehavior: "auto" }}
      className={"unipilot-scroll min-h-0 flex-1 overflow-y-auto " + className}>
      <div data-timeline-content="" ref={content}>{children}</div>
    </div>
    {detached && <div className="relative z-10 h-0 shrink-0 self-center">
      <button type="button" data-latest="" className="crew-jump-latest" aria-label={t(label)} title={t(label)}
        onClick={() => { followLatest(log.current); log.current?.focus({ preventScroll: true }); }}>
        <ArrowDown size={17} aria-hidden />
        {(pending || news) && <span>{t(label)}</span>}
      </button>
    </div>}
  </>;
}
