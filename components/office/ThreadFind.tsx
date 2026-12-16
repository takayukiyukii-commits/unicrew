"use client";

import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "@/lib/i18n";
import { collectThreadFindRanges, FIND_LIMIT, FIND_MOVE, FIND_OPEN, keepMatch, nextMatch,
  type ThreadFindRange } from "@/lib/office/thread-find";
import { ChatButton } from "./ChatHint";

const allMatches = "crew-find";
const activeMatch = "crew-find-current";

function showMatch(log: HTMLElement, range: Range) {
  const start = range.startContainer.parentElement;
  if (!start || !log.contains(start)) return;
  for (let parent: HTMLElement | null = start; parent && parent !== log; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  log.dispatchEvent(new Event(FIND_MOVE));
  // 画面全体や隣の会話を動かさず、履歴と長いコードの内側だけを移動する。
  for (let parent: HTMLElement | null = start; parent && parent !== log; parent = parent.parentElement) {
    if (parent.scrollWidth <= parent.clientWidth || !/^(auto|scroll)$/.test(getComputedStyle(parent).overflowX)) continue;
    const match = range.getBoundingClientRect();
    const box = parent.getBoundingClientRect();
    if (match.left < box.left || match.right > box.right) parent.scrollLeft += match.left - box.left - 20;
  }
  const rect = range.getClientRects()[0];
  if (rect) log.scrollTop += rect.top - log.getBoundingClientRect().top - (log.clientHeight - rect.height) / 2;
}

type Position = { index: number; count: number; more: boolean };
const empty = { index: -1, count: 0, more: false };

export function ThreadFind({ log }: { log: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState<string | null>(null);
  const [position, setPosition] = useState<Position>(empty);
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLElement | null>(null);
  const move = useRef<((step: -1 | 1) => void) | null>(null);
  const search = query?.trim() ?? "";

  useEffect(() => {
    const view = log.current?.ownerDocument.defaultView ?? window;
    const open = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail.log !== log.current) { setPosition(empty); setQuery(null); return; }
      if (!input.current && detail.focus instanceof HTMLElement) back.current = detail.focus;
      setQuery((current) => detail.text || current || "");
      input.current?.focus();
      input.current?.select();
    };
    view.addEventListener(FIND_OPEN, open);
    return () => view.removeEventListener(FIND_OPEN, open);
  }, [log]);

  useLayoutEffect(() => {
    const node = log.current;
    if (!node || !search) return;
    let rows: ThreadFindRange[] = [];
    let index = -1;
    let more = false;
    let timer: number | undefined;
    let fallback: Element | null = null;
    const view = node.ownerDocument.defaultView ?? window;
    const registry = typeof view.Highlight === "function" && view.CSS?.highlights;
    const paint = (reveal: boolean) => {
      const range = rows[index]?.range;
      fallback?.removeAttribute("data-find-current");
      if (registry) {
        registry.delete(activeMatch);
        if (range) {
          const picked = new view.Highlight(range);
          picked.priority = 1;
          registry.set(activeMatch, picked);
        }
      } else if (range) {
        fallback = range.startContainer.parentElement?.closest("[data-timeline-row], [data-live-answer]") ?? null;
        fallback?.setAttribute("data-find-current", "");
      }
      if (reveal && range) showMatch(node, range);
      setPosition({ index, count: rows.length, more });
    };
    const scan = () => {
      view.clearTimeout(timer);
      timer = undefined;
      const previous = rows[index];
      const matches = collectThreadFindRanges(node, search);
      more = matches.length > FIND_LIMIT;
      rows = more ? matches.slice(0, FIND_LIMIT) : matches;
      index = keepMatch(rows, previous, index);
      if (registry) registry.set(allMatches, new view.Highlight(...rows.map((m) => m.range)));
      // 返答が増えても、読んでいる箇所を勝手に移さない。
      paint(!previous);
    };
    move.current = (step) => {
      if (timer !== undefined || rows.some((m) => !node.contains(m.range.startContainer))) scan();
      index = nextMatch(index, rows.length, step);
      paint(true);
    };
    const frame = requestAnimationFrame(scan);
    const observer = new MutationObserver(() => {
      if (timer !== undefined) return;
      timer = view.setTimeout(() => { timer = undefined; scan(); }, 150);
    });
    observer.observe(node, { subtree: true, childList: true, characterData: true });
    return () => {
      cancelAnimationFrame(frame);
      view.clearTimeout(timer);
      observer.disconnect();
      move.current = null;
      fallback?.removeAttribute("data-find-current");
      if (registry) { registry.delete(activeMatch); registry.delete(allMatches); }
    };
  }, [search, log]);

  if (query === null) return null;
  const close = () => {
    setQuery(null);
    setPosition(empty);
    const target = back.current;
    (target?.isConnected && target !== target.ownerDocument.body && target.getClientRects().length ? target : log.current)
      ?.focus({ preventScroll: true });
  };
  const count = search && position.count ? (position.index + 1) + "/" + position.count + (position.more ? "+" : "") : "";
  return <div data-chat-find="" role="search" aria-label={t("find.chat")} className="crew-find-bar"
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      else if (event.key === "Enter" && event.target === input.current) {
        event.preventDefault();
        move.current?.(event.shiftKey ? -1 : 1);
      }
    }}>
    <input ref={input} autoFocus type="text" autoComplete="off" spellCheck={false} maxLength={256}
      aria-label={t("find.chat")} placeholder={t("find.chat")} value={query}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => {
        const value = event.currentTarget.value;
        if (value.trim() !== search) setPosition(empty);
        setQuery(value);
      }} />
    <span role="status" aria-atomic="true">{count || (search ? t("find.none") : "")}</span>
    <ChatButton label={t("find.prev")} hint="Shift+Enter" disabled={!count} onClick={() => move.current?.(-1)}><ChevronUp size={16} /></ChatButton>
    <ChatButton label={t("find.next")} hint="Enter" disabled={!count} onClick={() => move.current?.(1)}><ChevronDown size={16} /></ChatButton>
    <ChatButton label={t("find.close")} hint="Esc" onClick={close}><X size={15} /></ChatButton>
  </div>;
}
