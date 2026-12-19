"use client";

import { useEffect, useRef } from "react";
import { activityPolicy, backgroundPower, pauseReason } from "@/lib/background-activity";
import { availableUpdates, claimVersionCheck, PressureHistory, takeVersionWarnings } from "@/lib/device-notices";
import { notify, notifyOnce } from "@/lib/notices";
import { PROVIDER_CATEGORY, type ProviderCategory } from "@/lib/providerCategories";
import { cliVersions, isTauri } from "@/lib/tauri";
import { loadSettings } from "@/lib/storage";
import { t } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";

export function useDeviceNotices(settings: AppSettings, visible: boolean, open: (category: ProviderCategory) => void) {
  const next = useRef({ settings, visible, open });
  next.current = { settings, visible, open };
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window) || !isTauri()) return;
    let ended = false;
    let timer: ReturnType<typeof setTimeout>;
    const history = new PressureHistory();
    const allowed = () => !ended && next.current.visible && document.visibilityState === "visible" && document.hasFocus();
    const measuring = () => allowed() && next.current.settings.resourceWarnings !== false;
    const check = async () => {
      let delay = 120000;
      try {
        if (!allowed()) { delay = 30000; return; }
        const policy = activityPolicy(next.current.settings);
        if (pauseReason(policy, await backgroundPower()) || !allowed()) return;
        const settings = next.current.settings;
        if (settings.resourceWarnings !== false) {
          const { invoke } = await import("@tauri-apps/api/core");
          if (!measuring()) return;
          const data: unknown = await invoke("resource_warning").catch((error) => {
            console.warn("メモリと空き容量を確認できませんでした。",error);
            return null;
          });
          if (!measuring()) return;
          const { warnings, pending } = history.measure(data,Date.now());
          if (pending) delay = 15000;
          for (const kind of warnings) notify({
            kind:"warning",key:"resources:"+kind, body:t("resources."+kind),timeoutMs:20000,
          });
        }
        const show = (row: ReturnType<typeof availableUpdates>[number]) => {
          const { id, name, current, latest } = row;
          notifyOnce("cli:"+[id,current,latest ?? "compatibility"].join(":"), {
            kind:latest ? "info" : "warning", key:"cli:"+id, timeoutMs:30000,
            body:t(latest ? "resources.update" : "resources.compatibility",{name,current,latest:latest ?? ""}),
            actions:[{label:t("resources.open"),run:()=>next.current.open(PROVIDER_CATEGORY[id])}],
          },window.localStorage);
        };
        if (!allowed()) return;
        const warnings = takeVersionWarnings();
        warnings.forEach(show);
        if (policy.minutes && settings.cliUpdateNotices === true && loadSettings().cliUpdateNotices === true &&
            claimVersionCheck(window.localStorage, Date.now())) {
          const versions = await cliVersions();
          if (!allowed() || next.current.settings.cliUpdateNotices !== true) return;
          availableUpdates(versions).filter((row)=>!warnings.some((item)=>item.id===row.id)).forEach(show);
        }
      } catch (error) {
        if (!ended) console.warn("PCの状態と更新の確認を完了できませんでした。", error);
      } finally {
        if (!ended) timer = setTimeout(check,delay);
      }
    };
    void import("@tauri-apps/api/window").then(({getCurrentWindow}) => {
      if (!ended && getCurrentWindow().label === "main") timer = setTimeout(check, 8000);
    }).catch((e) => { if (!ended) console.warn("PCの状態を確かめる窓を確認できませんでした。",e); });
    return () => { ended = true; clearTimeout(timer); };
  }, []);
}
