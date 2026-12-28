"use client";

import { SettingRow } from "@/components/SettingsLayout";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "@/lib/i18n";
import { makeClock, systemClock, timeFormat, timeFormats, type TimeFormat } from "@/lib/time-format";

const Clock = createContext(makeClock("en"));

export function TimeProvider({ value, children }: { value?: TimeFormat; children: ReactNode }) {
  const { locale } = useTranslation();
  const [system, setSystem] = useState(systemClock);
  const [day, setDay] = useState(() => new Date().toDateString());
  useEffect(() => {
    let timer: number;
    const refresh = () => {
      const now = new Date();
      setDay(now.toDateString());
      setSystem(systemClock());
      // 夏時間やPCのスリープをまたいでも、現地の翌日を基準に付け直す。
      window.clearTimeout(timer);
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(refresh, Math.max(100, next.getTime() - Date.now() + 50));
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", refresh); };
  }, []);
  const clock = useMemo(() => ({ ...makeClock(locale, value, system), day }), [locale, value, system, day]);
  return <Clock.Provider value={clock}>{children}</Clock.Provider>;
}

export function useClock() {
  return useContext(Clock);
}

export function TimeFormatSetting({ value, change }: { value?: TimeFormat; change: (v?: TimeFormat) => void }) {
  const { t, locale } = useTranslation();
  const { system } = useClock();
  const samples = useMemo(() => timeFormats.map((id) => makeClock(locale, id, system).scheduled(16, 30)), [locale, system]);
  return <SettingRow item="timeFormat">
    <span className="font-semibold">{t("settingsItem.timeFormat")}</span>
    <select className="max-w-full rounded-lg bg-[var(--color-bg)] px-2 py-2" data-testid="setting-timeFormat"
      value={timeFormat(value)} onChange={(e) => {
        const next = timeFormat(e.target.value);
        change(next === "locale" ? undefined : next);
      }}>
      {timeFormats.map((id, i) => <option key={id} value={id}>{t("clock." + id)} · {
        samples[i]
      }</option>)}
    </select>
  </SettingRow>;
}
