"use client";

import { useEffect, useState } from "react";
import { BrowserPane, type WebVisit } from "@/components/BrowserPane";
import { applyAppearance } from "@/lib/appearance";
import { useLocaleInit, useTranslation } from "@/lib/i18n";
import { loadSettings, SETTINGS_KEY } from "@/lib/storage";
import { profileKey, webUrl } from "@/lib/web-address";
import { useBrowserSupport } from "@/lib/web-view";

export const dynamic = "force-static";

// この画面は操作欄だけを持つ。閲覧先の文書は別のWebView2で開く。
export default function BrowserPage() {
  const ready = useLocaleInit(true);
  const { t } = useTranslation();
  const supported = useBrowserSupport();
  const [settings, setSettings] = useState(() => loadSettings());
  const [visit, setVisit] = useState<WebVisit>({});
  const [error, setError] = useState(false);
  useEffect(() => {
    document.title = "UNICREW Beta · " + t("web.title");
  }, [t]);
  useEffect(() => {
    const read = (e: StorageEvent) => { if (!e.key || e.key === SETTINGS_KEY) setSettings(loadSettings()); };
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, []);
  useEffect(() => {
    const apply = () => applyAppearance(settings.appearance, settings.colorThemes);
    apply();
    if (settings.appearance?.mode !== "system") return;
    const mode = window.matchMedia("(prefers-color-scheme: dark)");
    mode.addEventListener("change", apply);
    return () => mode.removeEventListener("change", apply);
  }, [settings.appearance, settings.colorThemes]);

  useEffect(() => {
    if (!supported) return;
    let live = true;
    let stop: (() => void) | undefined;
    async function connect() {
      const [{ listen }, { invoke }] = await Promise.all([import("@tauri-apps/api/event"), import("@tauri-apps/api/core")]);
      let waiting = Promise.resolve();
      const receive = () => {
        waiting = waiting.then(async () => {
          if (!live) return;
          const item = await invoke<WebVisit | null>("browser_take");
          if (!live || !item) return;
          const url = webUrl(item.url);
          if (!url) { setError(true); return; }
          setError(false);
          setVisit({ url: url.href, profile: profileKey(item.profile) });
        }).catch(() => { if (live) setError(true); });
      };
      const un = await listen("web-view://visit", receive);
      if (!live) { un(); return; }
      stop = un;
      receive();
    }
    void connect().catch(() => { if (live) setError(true); });
    return () => { live = false; stop?.(); };
  }, [supported]);

  if (!ready || supported === undefined) return null;
  return <main className="flex h-screen min-h-0 flex-col text-sm">
    {error && <div role="alert" className="p-2">{t("web.failed")}</div>}
    {supported ? <BrowserPane visit={visit} active settings={settings} /> : <p className="p-4">{t("web.notAvailable")}</p>}
  </main>;
}
