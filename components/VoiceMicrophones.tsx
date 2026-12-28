"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useEffect, useRef, useState } from "react";
import { useKeyboardOrder } from "./AccessibleOrder";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import {
  audioInputs, micId, micOrder, moveMic, preferredInput, remainingInputs, type AudioInput, type MicChoice,
} from "@/lib/voice/microphones";

export function VoiceMicrophones({ settings, update }: {
  settings: AppSettings; update: (patch: Partial<AppSettings>) => boolean;
}) {
  const { t } = useTranslation();
  const [devices, setDevices] = useState<AudioInput[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const listRef = useRef<HTMLOListElement>(null);
  const order = micOrder(settings.voiceMicrophones);
  const choices = remainingInputs(order, devices);
  const selected = preferredInput(order, devices);
  const save = (list: MicChoice[]) => update({ voiceMicrophones: list.length > 1 ? list : undefined });
  useEffect(() => {
    if (!open) return;
    let live = true;
    const reload = () => setRefresh((n) => n + 1);
    navigator.mediaDevices?.addEventListener?.("devicechange", reload);
    void audioInputs().then((items) => {
      if (live) { setDevices(items); setError(false); }
    }).catch(() => { if (live) { setDevices([]); setError(true); } });
    return () => {
      live = false;
      navigator.mediaDevices?.removeEventListener?.("devicechange", reload);
    };
  }, [open, refresh]);
  const icon = "rounded-md p-2 enabled:hover:bg-[var(--color-surface)] disabled:opacity-40";
  const keyboard = useKeyboardOrder(order, settings.voiceMicrophones, save);
  const reorder = (i: number, delta: number) => {
    if (save(moveMic(order, i, delta))) requestAnimationFrame(() => {
      (listRef.current?.children[i + delta] as HTMLElement | undefined)?.focus();
    });
  };
  return <details onToggle={(e) => setOpen(e.currentTarget.open)} className="space-y-2">
    <summary className="cursor-pointer font-medium" data-testid="setting-voiceMicrophones"><SettingTile item="voiceMicrophones" />{t("settingsItem.voiceMicrophones")}</summary>
    <p className="text-xs leading-relaxed text-[var(--color-secondary-text)]">{t("voice.micOrderHelp")}</p>
    {order.length > 1 && keyboard.hint}
    <ol ref={listRef} className="space-y-1" data-mic-order="">
      {keyboard.preview.map((entry, i) => {
        const device = devices.find((d) => d.deviceId === micId(entry));
        const name = entry.kind === "default" ? t("voice.systemMic") : device?.label || entry.label || t("voice.unavailable");
        return <li tabIndex={-1} key={micId(entry)} className="flex flex-wrap items-center gap-1 rounded-md">
          {order.length > 1 && keyboard.handle(i,name)}
          <span className="min-w-0 flex-[1_1_120px] break-words">{i + 1}. {name}
            {entry.kind === "device" && !device && <span> · {t("voice.unavailable")}</span>}
            {selected === entry && (device || entry.kind === "default") && <strong> · {t("voice.nextMic")}</strong>}
          </span>
          <div className="flex">
            <button type="button" className={icon} aria-label={t("voice.micUp", { name })}
              disabled={keyboard.active || i === 0} onClick={() => reorder(i, -1)}><ArrowUp size={14} aria-hidden /></button>
            <button type="button" className={icon} aria-label={t("voice.micDown", { name })}
              disabled={keyboard.active || i === order.length - 1} onClick={() => reorder(i, 1)}><ArrowDown size={14} aria-hidden /></button>
            {entry.kind === "device" && <button type="button" className={icon} disabled={keyboard.active} aria-label={t("voice.micForget", { name })}
              onClick={() => save(order.filter((item) => item !== entry))}><X size={14} aria-hidden /></button>}
          </div>
        </li>;
      })}
    </ol>
    {choices.map((input) => <button key={input.deviceId} type="button" className="flex items-center gap-1 text-left text-xs underline"
      disabled={keyboard.active || order.length >= 32} onClick={() => save([{ kind: "device", ...input }, ...order])}>
      <Plus aria-hidden size={14} className="shrink-0" />{t("voice.micAdd", { name: input.label })}
    </button>)}
    {error && <p role="alert">{t("voice.error.capture")}</p>}
    <button type="button" className="py-1 text-xs underline" onClick={() => setRefresh((n) => n + 1)}>{t("voice.inspect")}</button>
  </details>;
}
