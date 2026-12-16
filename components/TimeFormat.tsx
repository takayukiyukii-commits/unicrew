"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "@/lib/i18n";
import { makeClock, systemClock, timeFormat, timeFormats, type TimeFormat } from "@/lib/time-format";

const Clock = createContext(makeClock("en"));

export function TimeProvider({ value, children }: { value?: TimeFormat; children: ReactNode }) {
  const { locale } = useTranslation();
  const [system, setSystem] = useState(systemClock);
  useEffect(() => {
    const refresh = () => setSystem(systemClock());
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const clock = useMemo(() => makeClock(locale, value, system), [locale, value, system]);
  return <Clock.Provider value={clock}>{children}</Clock.Provider>;
}

export function useClock() {
  return useContext(Clock);
}

export function TimeFormatSetting({ value, change }: { value?: TimeFormat; change: (v?: TimeFormat) => void }) {
  const { t, locale } = useTranslation();
  const { system } = useClock();
  const samples = useMemo(() => timeFormats.map((id) => makeClock(locale, id, system).scheduled(16, 30)), [locale, system]);
  return <label className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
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
  </label>;
}
