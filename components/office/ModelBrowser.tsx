"use client";

import Image from "next/image";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Bot, Braces, Check, EyeOff, Feather, Flower2, Gem, Ghost, Layers, Moon, MousePointer2, Music, Orbit, Pi, Search, Sparkles, SquareFunction, Star, WandSparkles, X, Zap } from "lucide-react";
import { colorOf } from "@/lib/providerCategories";
import { PROVIDER_MARK } from "@/lib/provider-registry";
import { agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import type { ModelChoice, ModelRow } from "@/lib/office/model-options";
import type { CliEntry } from "@/lib/tauri";
import type { Provider } from "@/lib/types";
import { AgentIcon } from "./AgentIcon";
import type { useModelCatalog } from "./useModelCatalog";

export type Connection = {
  key: string;
  provider: Provider;
  entry?: CliEntry;
  label: string;
  current: boolean;
  disabled: boolean;
  returning?: boolean;
  normal: ModelChoice | null;
};

export type PickerItem = {
  key: string;
  connection: Connection;
  row: ModelRow;
  title: string;
  subtitle?: string;
  catalog?: Pick<ReturnType<typeof useModelCatalog>, "prefs" | "raw">;
};

const marks = { Bot, Braces, Feather, Flower2, Gem, Ghost, Layers, Moon, MousePointer2, Music, Orbit, Pi, Sparkles, SquareFunction, WandSparkles, Zap };

export function ProviderMark({ provider, size = 16 }: { provider: Provider; size?: number }) {
  const Icon = marks[PROVIDER_MARK[provider]] ?? Bot;
  return <AgentIcon provider={provider} size={size}
    fallback={<Icon size={size} className="shrink-0" color={colorOf(provider)} aria-hidden />} />;
}

// モデル選択の左の一覧だけ、他社の製品の印を、配布元の原本のまま出す（出典・利用条件・許可の状態は brand-marks/sources.json）。
// 印は 36×36px の欄の真ん中に、控えた大きさ（box）で置く。名前は欄の外（下）に出すので、印の周りには
// 少なくとも 8px（OpenAI の印はファイルに含まれる余白）が空く。色・形・縦横比は変えない。
// 暗い背景用の原本がある印は、背景の明暗（data-canvas-side）で入れ替える。
// 控えの無い会社は、これまでどおり代わりの印（lucide）で示す。ほかの画面には出さない。
type OfficialMark = { light: string; dark?: string; box: [number, number] };
const official: Record<string, OfficialMark> = JSON.parse(process.env.NEXT_PUBLIC_UNICREW_OFFICIAL_MARKS ?? "{}");
const original = /^data:image\/(?:svg\+xml|png);base64,/;

function RailMark({ provider }: { provider: Provider }) {
  const mark = Object.hasOwn(official, provider) ? official[provider] : undefined;
  if (!mark || !original.test(mark.light) || (mark.dark !== undefined && !original.test(mark.dark))) {
    return <span className="grid size-9 shrink-0 place-items-center"><ProviderMark provider={provider} size={20} /></span>;
  }
  const [width, height] = mark.box;
  const image = (src: string, side: "light" | "dark" | "both") => <Image unoptimized src={src} width={width} height={height} alt="" aria-hidden="true"
    data-mark-side={side} style={{ width, height }}
    className={side === "light" ? "[[data-canvas-side=dark]_&]:hidden" : side === "dark" ? "hidden [[data-canvas-side=dark]_&]:block" : undefined} />;
  return <span data-official-mark={provider} className="grid size-9 shrink-0 place-items-center">
    {image(mark.light, mark.dark ? "light" : "both")}
    {mark.dark && image(mark.dark, "dark")}
  </span>;
}

// T3 Code 64fe9a63 apps/web/src/components/chat/ModelPickerSidebar.tsx と ui/tooltip.tsx。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
function Sidebar({ connections, selected, search, choose }: {
  connections: Connection[]; selected: string; search: RefObject<HTMLInputElement | null>; choose: (key: string) => void;
}) {
  const { t } = useOfficeT();
  const rail = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ label: string; top: number; left: number; before: boolean }>();
  const keys = ["favorites", ...connections.map(c => c.key)];
  const index = keys.indexOf(selected);
  useLayoutEffect(() => {
    rail.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index]);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const keys = ["ArrowUp", "ArrowDown", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    if (event.key === "ArrowRight") return search.current?.focus();
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    const i = rows.findIndex(row => row === event.target);
    const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 :
      (i + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
    rows[next]?.focus();
  }

  function button(c?: Connection) {
    const key = c?.key ?? "favorites";
    const label = c?.label ?? t("model.favorite");
    function show(el: HTMLElement) {
      const box = el.getBoundingClientRect();
      const view = el.ownerDocument.defaultView ?? window;
      const before = box.left >= 336;
      setTip({ label, top: Math.max(4, Math.min(view.innerHeight - 50, box.top + 5)), before, left: before ? box.left - 8 : box.right + 8 });
    }
    return <div key={key} className="relative w-full" onPointerEnter={e => show(e.currentTarget)} onPointerLeave={() => setTip(undefined)}>
      <button type="button" aria-label={label} aria-pressed={key === selected} disabled={c?.disabled}
        data-provider-id={c && !c.entry ? c.provider : undefined} data-cli-entry={c?.entry?.provider}
        tabIndex={key === selected ? 0 : -1}
        className={"relative flex w-full flex-col items-center rounded-md transition-colors enabled:hover:bg-[var(--picker-hover)] focus-visible:bg-[var(--picker-hover)] " +
          (c ? "h-12" : "aspect-square justify-center")}
        onFocus={e => show(e.currentTarget)} onBlur={() => setTip(undefined)} onClick={e => {
          choose(key);
          setTip(undefined);
          if (!e.currentTarget.ownerDocument.defaultView?.matchMedia?.("(pointer: coarse)").matches) search.current?.focus();
        }}>
        {c ? <><RailMark provider={c.provider} />
          <span aria-hidden className="max-w-full truncate text-[10px] leading-3">
            {c.entry?.name ?? agentTitle(c.provider)}
          </span></> : <Star size={20} fill="currentColor" aria-hidden />}
      </button>
    </div>;
  }
  return <>
    <div ref={rail} data-model-picker-sidebar="" role="toolbar" aria-orientation="vertical" aria-label={t("model.provider")}
      className="w-11 shrink-0 overflow-y-auto overscroll-contain bg-[var(--picker-rail)] [scrollbar-width:none]"
      onKeyDown={move} onScroll={() => setTip(undefined)}>
      <div className="relative flex min-h-full flex-col gap-1 p-1">
        {index >= 0 && <span aria-hidden data-model-picker-selected-indicator=""
          className="pointer-events-none absolute right-1 z-10 h-5 w-0.75 rounded-full bg-[var(--crew-focus,var(--color-accent))] transition-[top] duration-200 ease-out motion-reduce:transition-none forced-colors:bg-[Highlight]"
          style={{ top: index ? `calc(${index * 3.25}rem + 5px)` : "0.75rem" }} />}
        {button()}
        <div className="border-b border-[var(--picker-border)]" />
        {connections.map(c => button(c))}
      </div>
    </div>
    {tip && <span role="tooltip" className="pointer-events-none fixed z-20 w-max max-w-[min(20rem,70vw)] rounded-md border border-[var(--picker-border)] bg-[var(--color-surface)] px-2 py-1 text-xs leading-snug shadow-md [overflow-wrap:anywhere]"
      style={{ top: tip.top, left: tip.left, transform: tip.before ? "translateX(-100%)" : undefined }}>{tip.label}</span>}
  </>;
}

// T3 Code 64fe9a63 apps/web/src/components/chat/ModelPickerContent.tsx、ModelListRow.tsx と ui/combobox.tsx、button.tsx。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function ModelBrowser({ connections, selected, heading, choose, search, query, filter, items, checked, draftKey, edited, pick, star, close, busy, children }: {
  connections: Connection[]; selected: string; heading: string; choose: (key: string) => void;
  search: RefObject<HTMLInputElement | null>; query: string; filter: (text: string) => void;
  items: PickerItem[]; checked?: string; draftKey?: string; edited: boolean; pick: (item: PickerItem, confirm: boolean) => void; star: (item: PickerItem) => void;
  close: () => void; busy: boolean; children: React.ReactNode;
}) {
  const { t } = useOfficeT();
  const list = useId();
  const [highlight, setHighlight] = useState<string>();
  const searching = !!query.trim();
  // 手入力などで下書きの行がないときも、使用中の行に勝手に戻さない。
  const first = searching && (!edited || items[0]?.key !== checked) ? 0 : -1;
  const at = [highlight, draftKey, edited ? undefined : checked].map(key => items.findIndex(item => item.key === key))
    .find(i => i >= 0) ?? first;
  const active = items[at];
  const activeKey = active?.key;
  const rowId = list + "-" + at;
  useLayoutEffect(() => {
    if (activeKey) search.current?.ownerDocument.getElementById(rowId)?.scrollIntoView({ block: "nearest" });
  }, [search, activeKey, rowId]);

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey || busy) return;
    const input = event.currentTarget;
    if (!searching && ((event.key === "ArrowLeft" && !event.shiftKey && !query) || (event.key === "Tab" && event.shiftKey))) {
      const rail = input.closest("dialog")?.querySelector("[data-model-picker-sidebar]");
      const button = rail?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:enabled') ??
        rail?.querySelector<HTMLButtonElement>("button:enabled");
      if (button) { event.preventDefault(); button.focus(); }
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      if (!items.length) return;
      const next = event.key === "ArrowUp" ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1) % items.length;
      setHighlight(items[next].key);
    } else if (event.key === "Enter" || (event.key === "ArrowRight" && !event.shiftKey && input.selectionStart === query.length)) {
      event.preventDefault();
      if (event.key === "ArrowRight") {
        const panel = input.closest("dialog")?.querySelector<HTMLElement>("[data-model-picker-effort]");
        (panel?.querySelector<HTMLElement>('[data-effort][aria-checked="true"], [data-named-levels]:enabled') ?? panel)?.focus();
      } else if (active && !event.repeat) {
        pick(active, true);
      }
    }
  }

  return <div data-model-picker-content="" className="flex min-h-0 min-w-0 flex-1 overflow-hidden max-sm:h-56 max-sm:flex-auto">
    {!searching && <Sidebar connections={connections} selected={selected} search={search}
      choose={key => { setHighlight(undefined); choose(key); }} />}
    <div className="flex min-h-0 min-w-0 flex-1 flex-col border-[var(--picker-border)] bg-[var(--picker-pane)] not-first:border-l">
      <div className="shrink-0 px-3 pt-2.5">
        <div className="relative flex h-8.25 -translate-y-px items-center border-b border-[var(--picker-border)] pb-1.5 focus-within:border-[var(--crew-focus,var(--color-accent))]">
          <Search size={16} aria-hidden className="pointer-events-none absolute top-1.5 left-0 opacity-55" />
          <input ref={search} role="combobox" aria-label={t("picker.search")} aria-expanded aria-controls={list}
            aria-autocomplete="list" aria-activedescendant={active ? rowId : undefined} autoComplete="off" spellCheck={false}
            className="h-6.5 min-w-0 flex-1 bg-transparent ps-5 text-sm leading-6.5 outline-none!"
            placeholder={t("picker.search")} value={query} onChange={e => { filter(e.target.value); setHighlight(undefined); }}
            onKeyDown={navigate} />
          <button type="button" data-model-cancel="" aria-label={t("model.cancel")} title={t("model.cancel")} onClick={close}
            className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-[var(--picker-hover)]"><X size={14} /></button>
        </div>
        {!searching && selected !== "favorites" &&
          <p data-picker-heading="" role="status" className="pt-1.5 text-xs font-semibold [overflow-wrap:anywhere]">{heading}</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        <div id={list} role="listbox" aria-label={t("staff.model")} className="flex flex-col gap-0.5 py-2.5 pr-px pl-2">
          {items.map((item, index) => {
            const { key, connection, title, row, catalog } = item;
            const favorite = !!catalog?.prefs?.favorites.includes(row.id);
            const marked = key === checked;
            const starLabel = t(favorite ? "picker.unstar" : "picker.star", { model: title });
            return <div key={key} className="group flex min-w-0 items-center rounded-sm px-2 py-1 hover:bg-[var(--picker-hover)] data-highlighted:bg-[var(--picker-hover)] forced-colors:data-highlighted:outline"
              data-highlighted={index === at ? "" : undefined} onPointerMove={() => setHighlight(key)}>
              <button type="button" role="option" aria-selected={marked} id={list + "-" + index}
                data-model-id={row.id} tabIndex={-1} className="flex min-h-6 min-w-0 flex-1 items-center gap-2 text-left text-sm leading-snug"
                onClick={() => { setHighlight(key); pick(item, false); }}>
                <ProviderMark provider={connection.provider} />
                <span className="truncate" title={item.subtitle ? `${title} · ${item.subtitle}` : title}>{title}
                  {item.subtitle && <span className="block truncate text-xs">{item.subtitle}</span>}
                </span>
                <span className={searching || selected === "favorites" ? "ml-auto truncate text-xs" : "sr-only"}>{connection.label}</span>
                {marked && <Check size={14} aria-hidden className="shrink-0" />}
                {catalog?.prefs?.hidden.includes(row.id) && <EyeOff size={13} aria-label={t("model.hidden")} />}
              </button>
              {catalog?.prefs && <button type="button" aria-label={starLabel} title={starLabel} aria-pressed={favorite}
                tabIndex={index === at ? 0 : -1} data-model-star={row.id}
                className="grid size-7 shrink-0 place-items-center rounded-md hover:bg-[var(--picker-hover)] sm:size-6"
                onClick={() => { star(item); search.current?.focus(); }}>
                <Star aria-hidden className={`size-3.5 sm:size-3 ${favorite ? "fill-current text-amber-600" : ""}
                  ${favorite && (selected !== "favorites" || searching) ? "" : "opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100"}`} />
              </button>}
            </div>;
          })}
        </div>
        {!items.length && !busy && searching && <p role="status" className="px-3 py-2 text-xs">
          {t(/[0-9０-９]|番号|版|バージョン|version/i.test(query) ? "picker.noCatalog" : "picker.empty")}
        </p>}
        {!items.length && !busy && !searching && selected === "favorites" && <p role="status" className="px-3 py-2 text-xs">{t("picker.noStars")}</p>}
        {children}
      </div>
    </div>
  </div>;
}
