"use client";

import { BetaBadge } from "@/components/BetaBadge";
import { BrandMark } from "@/components/BrandMark";
import { useAvailableUpdate } from "@/components/UpdateNotice";
import { useTranslation } from "@/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Download } from "lucide-react";
import clsx from "clsx";
import { windowRow } from "@/lib/window-frame";

export interface MenuAction {
  label: string;
  onSelect: () => void;
  shortcut?: string;
  divider?: false;
}

export interface MenuDivider {
  divider: true;
}

export type MenuEntry = MenuAction | MenuDivider;

export interface MenuDef {
  id: string;
  label: string;
  items: MenuEntry[];
}

interface Props {
  menus: MenuDef[];
}

export function AppMenuBar({ menus }: Props) {
  const { t } = useTranslation();
  const update = useAvailableUpdate();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // この行は窓のいちばん上に来る。右上の窓のボタンと重なる間は、右に余白を足してもらう
  const wrap = useCallback((el: HTMLDivElement | null) => {
    wrapRef.current = el;
    const stop = windowRow(el);
    return () => { wrapRef.current = null; stop?.(); };
  }, []);

  // 外側クリックで閉じる
  useEffect(() => {
    if (!openMenu) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [openMenu]);

  // Esc で閉じる
  useEffect(() => {
    if (!openMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        setOpenMenu(null);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openMenu]);

  return (
    <div
      ref={wrap}
      data-window-grab=""
      className="shrink-0 flex items-stretch bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] text-[12.5px] select-none"
      style={{ height: 32 }}
    >
      <div className="px-3 flex items-center font-bold tracking-tight text-[13px] text-[var(--color-text)]">
        <BrandMark className="mr-1.5" />
        UNICREW
        <BetaBadge />
      </div>
      <div className="flex min-w-0 items-stretch">
        {menus.map((menu) => {
          const isOpen = openMenu === menu.id;
          return (
            <div key={menu.id} className="relative min-w-0">
              <button
                type="button"
                title={menu.label}
                aria-haspopup="menu"
                aria-expanded={isOpen}
                onClick={() => setOpenMenu(isOpen ? null : menu.id)}
                onMouseEnter={() => {
                  if (openMenu) setOpenMenu(menu.id);
                }}
                className={clsx(
                  "h-full max-w-[min(12vw,9rem)] px-2 hover:bg-[var(--color-surface)] transition flex items-center gap-1",
                  isOpen && "bg-[var(--color-surface)]",
                )}
              >
                <span className="truncate">{menu.label}</span>
                <ChevronDown size={11} className="opacity-60" />
              </button>
              {isOpen && (
                <div
                  className="absolute left-0 top-full min-w-[220px] rounded-md border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] shadow-lg z-50 py-1"
                  role="menu"
                >
                  {menu.items.map((item, i) =>
                    "divider" in item ? (
                      <div
                        key={`d-${i}`}
                        className="my-1 border-t border-[var(--color-border)]"
                      />
                    ) : (
                      <button
                        key={`i-${i}`}
                        onClick={() => {
                          setOpenMenu(null);
                          item.onSelect();
                        }}
                        className="w-full px-3 py-1.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--color-surface)]"
                        role="menuitem"
                      >
                        <span className="min-w-0 [overflow-wrap:anywhere]">{item.label}</span>
                        {item.shortcut && (
                          <span className="font-mono text-[10.5px] text-[var(--color-muted)] shrink-0">
                            {item.shortcut}
                          </span>
                        )}
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {update && <button type="button" data-update-button="" onClick={update.open}
        title={t("appmenu.newVersion", { version: update.version })}
        className="my-auto ml-auto mr-2 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-[var(--color-accent)] px-2 text-[11.5px] text-white hover:opacity-90">
        <Download size={12} aria-hidden />{t("appmenu.updateAvailable")}
      </button>}
    </div>
  );
}

