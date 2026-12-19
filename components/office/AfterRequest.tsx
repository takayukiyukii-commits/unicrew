"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { showToast } from "@/lib/toast";
import { canSeparate } from "@/lib/office/projects";
import { hasPendingStop } from "@/lib/office/session-stop";
import { isRunCurrent, needsRecoverySave } from "@/lib/office/store";
import type { Office, OfficeRun } from "@/lib/office/types";
import type { AfterRequest } from "@/lib/office/workspace-scope";

type Item = { office: Office; next: AfterRequest; running: boolean };

// 今の返事が終わるまで待つ処理は窓内だけに持つ。停止・場所の変更・終了時は持ち越さない。
export function useAfterRequest(office: Office | null, run: OfficeRun | null, settings: AppSettings, active: boolean) {
  const { t } = useTranslation();
  const [item, setItem] = useState<Item | null>(null);
  const held = useRef<Item | null>(null);
  const visible = useRef(office);
  const state = useRef(run);
  visible.current = office;
  state.current = run;
  const enabled = useRef(false);
  enabled.current = active && settings.workspaceTools === true && settings.conversationTools === true;
  const cancel = useCallback(() => {
    held.current = null;
    setItem(null);
  }, []);
  const offer = useCallback((owner: Office, next: AfterRequest) => {
    if (!enabled.current || visible.current !== owner || held.current || state.current?.pending?.length) return false;
    const entry = { office: owner, next, running: false };
    held.current = entry;
    setItem(entry);
    return true;
  }, []);
  useEffect(() => () => { held.current = null; }, []);
  useEffect(() => {
    if (!item || held.current !== item) return;
    if (!enabled.current || item.office !== office || !run || run.officeId !== office.id || run.pending?.length ||
        needsRecoverySave(run) || hasPendingStop(office.id)) { cancel(); return; }
    if (item.running || !canSeparate(run)) return;
    const current = () => enabled.current && held.current === item && visible.current === office &&
      state.current === run && !hasPendingStop(office.id) && isRunCurrent(office.id);
    item.running = true;
    void Promise.resolve().then(() => current() && item.next.apply(current)).catch(() => {
      console.warn("確認済みの次の操作を開始できませんでした");
      return false;
    }).then((ok) => {
      if (held.current !== item) return;
      cancel();
      showToast(t(ok ? item.next.success : item.next.failure), ok ? "info" : "error");
    });
  }, [item, office, run, settings, active, cancel, t]);
  const view = item && item.office === office && <div className="flex shrink-0 items-center gap-3 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2 text-xs" data-after-request="">
    <span role="status" className="min-w-0 flex-1 break-all">{t("toolReview.afterRequest", { label: item.next.label })}</span>
    <button className="shrink-0 font-bold underline" type="button" onClick={cancel}>{t("common.cancel")}</button>
  </div>;
  return { view, offer, cancel };
}
