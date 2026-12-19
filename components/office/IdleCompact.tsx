"use client";

import { useEffect, useRef, useState } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import { COMPACT_WARNING_MS, idleReply } from "@/lib/office/idle-compact";
import type { Office, OfficeRun } from "@/lib/office/types";
import type { AppSettings } from "@/lib/types";

type Props = {
  office: Office; run: OfficeRun; settings: AppSettings; ready: boolean;
  start?: (expiresAt?: number) => boolean;
};

/** 別窓を含め、最新の設定と相手は Runner でも再確認。返事ごとに一度だけ試す。 */
export function IdleCompact({office,run,settings,ready,start}:Props) {
  const { t } = useOfficeT();
  const mode = settings.authMode === "subscription" ? settings.idleCompaction : undefined;
  const candidate = mode && ready && start ? idleReply(office,run) : undefined;
  const key = candidate && JSON.stringify([office.id,candidate.id,mode]);
  const {start:from,end,received} = candidate?.window ?? {};
  const [skipped, skip] = useState<string>();
  const [notice, show] = useState<string>();
  const [failed, fail] = useState<string>();
  const current = useRef({key,start});
  current.current = {key,start};

  useEffect(() => {
    if (!key || skipped === key) return;
    let handle: number | undefined;
    let away = document.hidden;
    const reset = () => { window.clearTimeout(handle); show(undefined); };
    const warn = () => {
      reset();
      if (document.hidden || current.current.key !== key || mode !== "beforeCacheExpires" ||
          from === undefined || end === undefined || received === undefined) return;
      const now = Date.now();
      if (now < received || now + COMPACT_WARNING_MS >= end) return;
      if (now < from) {
        handle = window.setTimeout(warn,from-now);
        return;
      }
      show(key);
      handle = window.setTimeout(() => {
        if (document.hidden || document.querySelector('[role="dialog"]') ||
            current.current.key !== key || Date.now() >= end) return reset();
        skip(key);
        if (!current.current.start?.(end)) fail(key);
      },COMPACT_WARNING_MS);
    };
    const leave = () => { away = true; if (document.hidden) reset(); };
    const back = () => {
      if (document.hidden) return leave();
      if (mode === "onReturn" && away) show(key);
      if (mode === "beforeCacheExpires") warn();
      away = false;
    };
    if (mode === "beforeCacheExpires") warn();
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus",back);
    window.addEventListener("blur",leave);
    return () => {
      window.clearTimeout(handle);
      document.removeEventListener("visibilitychange",back);
      window.removeEventListener("focus",back);
      window.removeEventListener("blur",leave);
    };
  },[key,mode,from,end,received,skipped]);

  if (!key) return null;
  if (failed === key) return <p role="status" className="mb-2 text-xs">{t("compact.notReady")}</p>;
  if (notice !== key || skipped === key) return null;
  return <div className="mb-1 flex flex-wrap items-center gap-2 rounded border px-2 py-1 text-xs" data-idle-compact={mode}>
    <p role="status" className="min-w-36 flex-1">{t(mode==="onReturn" ? "compact.confirm" : "compact.warning")}</p>
    <button type="button" className="underline" onClick={()=>skip(key)}>{t("compact.skip")}</button>
    {mode==="onReturn" && <button type="button" className="font-bold" data-compact-now="" onClick={()=>{
      skip(key);
      if (!start?.()) fail(key);
    }}>{t("compact.now")}</button>}
  </div>;
}
