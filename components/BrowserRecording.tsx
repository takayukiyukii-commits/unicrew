"use client";

import { useEffect, useRef, useState } from "react";
import { Square, Video, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { recording, usePageRecording } from "@/lib/page-recording";
import type { BrowserPrefs } from "@/lib/web-address";
import { ChatButton } from "./office/ChatHint";

const button = "max-w-full rounded-lg px-2 py-2 font-medium hover:underline focus-visible:underline disabled:opacity-60";
const primary = button + " bg-[var(--color-text)] text-[var(--color-surface)]";
const line = "flex w-full min-w-0 shrink-0 flex-wrap items-center gap-1 px-1 text-xs text-[var(--color-text)] [overflow-wrap:anywhere]";
const time = (seconds: number) => Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");

export function PendingRecording() {
  const { t, locale } = useTranslation();
  const state = usePageRecording();
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirm) cancel.current?.focus(); }, [confirm]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 2600);
    return () => clearTimeout(timer);
  }, [saved]);
  if (state.phase === "idle") return saved ? <span role="status" className={line}>{t("record.saved")}</span> : null;
  if (state.phase === "error") return <div role="alert" className={line}>
    <span className="min-w-0 flex-1">{t("record." + state.notice)}</span>
    <ChatButton label={t("web.hide")} onClick={() => recording.discard()}><X size={14} aria-hidden /></ChatButton>
  </div>;
  if (state.phase !== "ready" && state.phase !== "saving") return null;
  const saving = state.phase === "saving";
  return <div className={line + " py-1"} data-record-pending="" onKeyDown={(e) => {
    if (confirm && e.key === "Escape") { e.stopPropagation(); setConfirm(false); }
  }}>
    {state.notice && <span role="alert" className="basis-full">{t("record." + state.notice)}</span>}
    <span role="status" className="min-w-0 flex-1 basis-28 px-1">
      {t(confirm ? "record.confirm" : "record.pending")}
      <span className="block text-[var(--color-secondary-text)] tabular-nums">
        {time(state.seconds)} · {state.format} · {(state.bytes / 1024 / 1024).toFixed(2)} MB
      </span>
    </span>
    {confirm ? <>
      <button className={button} type="button" ref={cancel} onClick={() => setConfirm(false)}>{t("record.keep")}</button>
      <button className={primary} type="button" onClick={() => { setConfirm(false); recording.discard(); }}>{t("record.discard")}</button>
    </> : <>
      <button className={button} type="button" disabled={saving} onClick={() => setConfirm(true)}>{t("record.discard")}</button>
      <button className={primary} type="button" disabled={saving} onClick={async () => {
        if (await recording.save(locale)) setSaved(true);
      }}>{t(saving ? "record.saving" : "record.save")}</button>
    </>}
  </div>;
}

function Setup({ settings, begin, cancel }: {
  settings: BrowserPrefs; begin: (clicks: boolean, keys: boolean) => void; cancel: () => void;
}) {
  const { t } = useTranslation();
  const [clicks, setClicks] = useState(settings.browserShowClicks === true);
  const [keys, setKeys] = useState(settings.browserShowKeys === true);
  return <div className="min-w-0 basis-full space-y-1 rounded-xl bg-[var(--color-bg)] p-2"
    role="group" aria-label={t("web.record")} onKeyDown={(e) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); cancel(); }
    }}>
    <p className="font-semibold">{t("web.record")}</p>
    <p>{t("record.scope")} {t("record.until")}</p>
    <p>{t("record.privacy")}</p>
    <div className="flex flex-wrap gap-x-3 gap-y-1 py-1">
      <label className="flex min-w-0 items-center gap-1.5">
        <input type="checkbox" checked={clicks} onChange={(e) => setClicks(e.target.checked)} />
        {t("settingsItem.browserShowClicks")}
      </label>
      <label className="flex min-w-0 items-center gap-1.5">
        <input type="checkbox" checked={keys} onChange={(e) => setKeys(e.target.checked)} />
        {t("settingsItem.browserShowKeys")}
      </label>
    </div>
    {keys && <p>{t("record.inputs")}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={button} onClick={cancel}>{t("record.cancel")}</button>
      <button type="button" className={primary} data-start-record="" onClick={() => begin(clicks, keys)}>{t("record.start")}</button>
    </div>
  </div>;
}

export function BrowserRecording({ owner, settings, label }: {
  owner?: string; settings: BrowserPrefs; label: "main" | "browser";
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string>();
  const state = usePageRecording();
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!owner) return;
    return () => recording.stop(owner);
  }, [owner]);
  const expanded = !!owner && owner === open;
  const recordingNow = state.phase === "recording";
  return <>
    {state.phase === "idle" && <ChatButton label={t("web.record")} disabled={!owner}
      data-record-page="" hint={!owner ? t("record.openFirst") : undefined} ref={trigger} aria-expanded={expanded}
      onClick={() => setOpen(expanded ? undefined : owner)}><Video size={16} aria-hidden /></ChatButton>}
    {expanded && state.phase === "idle" && <Setup settings={settings} cancel={() => {
      setOpen(undefined); trigger.current?.focus();
    }} begin={(clicks, keys) => {
      const viewport = trigger.current?.closest("[data-web-pane]")?.querySelector<HTMLElement>("[data-web-area]");
      if (!viewport) return;
      setOpen(undefined);
      void recording.start(label, owner, { clicks, keys, viewport });
    }} />}
    {(recordingNow || state.phase === "starting" || state.phase === "stopping") && <div className={line}>
      <span className="inline-block size-2 rounded-full bg-red-600" aria-hidden />
      <strong role="status">{t("record." + (recordingNow ? "active" : state.phase))}</strong>
      <span className="flex-1 tabular-nums">{time(state.seconds)}</span>
      {state.phase !== "stopping" && <button type="button" data-stop-record=""
        className={button + " inline-flex items-center gap-1"} onClick={() => recording.stop()}>
        <Square size={10} fill="currentColor" aria-hidden />{t("record.stop")}
      </button>}
    </div>}
    <PendingRecording />
  </>;
}
