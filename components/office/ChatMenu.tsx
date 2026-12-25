"use client";

import { useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import type { MenuDef } from "../AppMenuBar";
import { BetaBadge } from "../BetaBadge";
import { BrandMark } from "../BrandMark";

/** 左上の製品名から従来のメニューを開く。可変の表示名と元の操作は同じ定義を使う。 */
export function ChatMenu({ menus }: { menus: MenuDef[] }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const restore = useRef<HTMLElement | null>(null);
  const remember = () => {
    if (document.activeElement instanceof HTMLElement) restore.current = document.activeElement;
  };
  return <>
    <button type="button" data-app-menu="" className="crew-brand" aria-expanded={open}
      aria-label={"UNICREW · " + t("app.beta") + " · " + t("chatMenu.title")} aria-haspopup="dialog"
      onPointerDown={remember}
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const el = dialog.current;
        if (!el) return;
        setOpen(true);
        el.showModal();
        el.style.left = Math.max(6, Math.min(rect.left, innerWidth - el.offsetWidth - 6)) + "px";
        el.style.top = Math.max(6, Math.min(rect.bottom + 5, innerHeight - el.offsetHeight - 6)) + "px";
      }}><BrandMark className="mr-0.5" />UNICREW <BetaBadge /><ChevronDown size={12} aria-hidden /></button>
    <dialog ref={dialog} data-chat-menu="" aria-label={t("chatMenu.title")} onClose={() => setOpen(false)}
      className="crew-app-menu" onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const el = event.currentTarget;
        const r = el.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) el.close();
      }}>
      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <strong>UNICREW <BetaBadge /></strong>
        <button type="button" className="crew-icon-button" aria-label={t("common.close")} onClick={() => dialog.current?.close()}>
          <X size={16} aria-hidden />
        </button>
      </div>
      {menus.map((menu) => <details key={menu.id} name="crew-app-menu" open={menu.id === "file"}>
        <summary className="cursor-pointer rounded-md px-2 py-1.5 font-semibold">{menu.label}</summary>
        {menu.items.map((item, index) => item.divider
          ? <hr key={index} className="my-1 border-[var(--crew-border)]" />
          : <button key={index} type="button" onClick={() => {
              dialog.current?.close();
              if (menu.id === "edit") restore.current?.focus({ preventScroll: true });
              item.onSelect();
            }}>
              <span className="min-w-0 [overflow-wrap:anywhere]">{item.label}</span>
              {item.shortcut && <kbd>{item.shortcut}</kbd>}
            </button>)}
      </details>)}
    </dialog>
  </>;
}
