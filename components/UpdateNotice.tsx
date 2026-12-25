"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { Download, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { notify } from "@/lib/notices";
import { windowRow } from "@/lib/window-frame";
import type { UnicrewUpdate } from "@/lib/use-unicrew-update";

const DISMISSED_KEY = "unicrew.update.dismissed";

export interface AvailableUpdate {
  version: string;
  /** 設定の更新の欄を開く */
  open: () => void;
}

/** 新しい版があるときだけ値が入る。左の一覧・上のメニューの印が読む。 */
const UpdateContext = createContext<AvailableUpdate | null>(null);
export const UpdateProvider = UpdateContext.Provider;
export const useAvailableUpdate = () => useContext(UpdateContext);

/** ボタンの右上に重ねる印。親は relative にする。 */
export function UpdateDot() {
  return useAvailableUpdate() && <span aria-hidden data-update-dot=""
    className="pointer-events-none absolute right-1 top-1 h-2 w-2 rounded-full bg-[var(--color-accent)]" />;
}

/** 一覧をたたんでいても見えるよう、製品名のボタンにも印を重ねる。 */
export function UpdateMarked({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const update = useAvailableUpdate();
  return <span className="relative inline-flex min-w-0" title={update ? t("appmenu.newVersion", { version: update.version }) : undefined}>
    {children}<UpdateDot />
  </span>;
}

function dismissedVersion() {
  try { return localStorage.getItem(DISMISSED_KEY); } catch { return null; }
}

/** どの画面でも上に出る帯。閉じたら、同じ版では出し直さない（印は残る）。 */
export function UpdateBand() {
  const { t } = useTranslation();
  const update = useAvailableUpdate();
  const [closed, setClosed] = useState<string | null>(null);
  if (!update || closed === update.version || dismissedVersion() === update.version) return null;
  return <div ref={windowRow} role="status" data-update-band=""
    className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-1.5 text-[12.5px] text-[var(--color-text)]">
    <Download size={14} aria-hidden className="shrink-0" />
    <span className="min-w-0 [overflow-wrap:anywhere]">{t("appmenu.newVersion", { version: update.version })}</span>
    <button type="button" className="font-semibold underline" onClick={update.open}>{t("update.open")}</button>
    <button type="button" aria-label={t("update.dismiss")} title={t("update.dismiss")} className="ml-auto rounded p-1 hover:bg-black/5"
      onClick={() => {
        setClosed(update.version);
        try { localStorage.setItem(DISMISSED_KEY, update.version); } catch { /* この起動の間は閉じたままにする */ }
      }}><X size={14} aria-hidden /></button>
  </div>;
}

/** メニューとコマンドパレットの「アップデートを確認」。結果は設定を開かなくても分かるよう、知らせに出す。 */
export async function checkForUpdate(update: UnicrewUpdate, open: () => void, version: string,
  t: (key: string, vars?: Record<string, string | number>) => string) {
  if (update.installing || update.info?.available) return open();
  const key = "app-update";
  notify({ key, body: t("appmenu.checking"), timeoutMs: null });
  const found = await update.onCheck();
  if (!found) notify({ key, kind: "error", body: t("appmenu.checkFailed") });
  else if (!found.available) notify({ key, kind: "success", body: t("appmenu.upToDate", { version: version || "?" }) });
  else notify({ key, body: t("appmenu.newVersion", { version: found.version }), timeoutMs: null,
    actions: [{ label: t("update.open"), run: open, primary: true }] });
}
