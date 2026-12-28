"use client";

import { SettingGroup, SettingTile, type Mark } from "@/components/SettingsLayout";
import { useEffect, useRef, useState } from "react";
import { useKeyboardOrder } from "./AccessibleOrder";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { hiddenSideTabs, reorderSideTabs, moveSideTab, showSideTab, sideTabOrder, type SideTab } from "@/lib/office/side-tabs";

const sideMarks = {
  deliveries: { icon: "PackageCheck", tone: "teal" },
  changes: { icon: "FileDiff", tone: "amber" },
  notices: { icon: "Bell", tone: "purple" },
  inbox: { icon: "Inbox", tone: "indigo" },
  assignments: { icon: "ListChecks", tone: "green" },
  threads: { icon: "MessagesSquare", tone: "blue" },
} satisfies Record<SideTab, Mark>;

/** 仕事の右欄に出す欄と順番（追補644）。 */
export function SideTabsSettings({ settings, change }: {
  settings: Pick<AppSettings, "sideTabs">; change: (patch: Pick<AppSettings, "sideTabs">) => boolean | void;
}) {
  const { t } = useTranslation();
  // 並べ替えると行が動いてフォーカスが外れるので、押したボタンへ戻す。
  const list = useRef<HTMLOListElement>(null);
  const [moved, setMoved] = useState<{ button: string; order: string } | null>(null);
  const order = sideTabOrder(settings.sideTabs);
  const current = order.join();
  useEffect(() => {
    // 保存が画面に届いて並びが変わってから戻す。
    if (!moved || moved.order !== current) return;
    list.current?.querySelector<HTMLButtonElement>(`[data-move="${moved.button}"]`)?.focus();
    setMoved(null);
  }, [moved, current]);
  const move = (id: SideTab, step: -1 | 1) => {
    const next = moveSideTab(settings.sideTabs, id, step);
    setMoved({ button: id + (step < 0 ? ":up" : ":down"), order: sideTabOrder(next).join() });
    change({ sideTabs: next });
  };
  const keyboard = useKeyboardOrder(order, settings.sideTabs, list =>
    change({ sideTabs: reorderSideTabs(settings.sideTabs, list) }));
  const hidden = hiddenSideTabs(settings.sideTabs);
  const lastShown = order.length - hidden.size <= 1;
  // 端に着いたボタンを disabled にすると、押したボタンからフォーカスが外れるので aria-disabled にする。
  const button = "rounded p-1 hover:bg-[var(--color-panel,var(--color-bg))] aria-disabled:opacity-30";
  return <SettingGroup item="sideTabs" heading={<h4 className="font-semibold">{t("settingsItem.sideTabs")}</h4>} className="space-y-2 rounded-xl bg-[var(--color-surface)] p-4 text-[13px] text-[var(--color-text)] [overflow-wrap:anywhere]">
    {keyboard.hint}
    <ol ref={list} className="space-y-1" data-side-tabs="">
      {keyboard.preview.map((id, i) => {
        const name = t(`sideTabs.${id}`);
        const shown = !hidden.has(id);
        return <li key={id} className="flex min-h-10 items-center gap-2">
          {keyboard.handle(i,name)}
          <label className="flex min-w-0 flex-1 items-center gap-2">
            <input type="checkbox" role="switch" data-testid={i === 0 ? "setting-sideTabs" : undefined} checked={shown} disabled={keyboard.active || (shown && lastShown)}
              onChange={(e) => change({ sideTabs: showSideTab(settings.sideTabs, id, e.target.checked) })} />
            <SettingTile item={sideMarks[id]} />
            <span className="min-w-0">{name}</span>
          </label>
          <button type="button" className={button} disabled={keyboard.active} data-move={id + ":up"} aria-disabled={i === 0} aria-label={t("sideTabs.up", { name })}
            onClick={() => { if (i > 0) move(id, -1); }}><ArrowUp size={14} aria-hidden /></button>
          <button type="button" className={button} disabled={keyboard.active} data-move={id + ":down"} aria-disabled={i === order.length - 1} aria-label={t("sideTabs.down", { name })}
            onClick={() => { if (i < order.length - 1) move(id, 1); }}><ArrowDown size={14} aria-hidden /></button>
        </li>;
      })}
    </ol>
    <p className="text-xs leading-relaxed text-[var(--color-secondary-text)]">{t("sideTabs.help")}</p>
  </SettingGroup>;
}
