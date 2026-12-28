"use client";

import { SettingRow } from "@/components/SettingsLayout";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Smartphone, X } from "lucide-react";
import {
  androidContext, androidKeys, androidRequest, deviceError, recentStep, sameTarget,
  type AndroidAction, type AndroidQuestion, type AndroidReply, type AndroidRequest, type AndroidTarget,
} from "@/lib/android-preview";
import { useTranslation } from "@/lib/i18n";
import { agentName, knownAgent } from "@/lib/office/agents";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { isTauri } from "@/lib/tauri";
import { ChatButton } from "./office/ChatHint";

const button = "max-w-full rounded-lg px-2.5 py-2 font-medium enabled:hover:underline disabled:opacity-60";
const solid = button + " bg-[var(--color-text)] text-[var(--color-surface)]";
const line = "flex flex-wrap items-center gap-2";
const group = "space-y-2 rounded-xl bg-[var(--color-panel,var(--color-bg))] p-2.5";
export const androidAvailable = () => isTauri() && /Windows/i.test(navigator.userAgent);

interface Conversation {
  name: string;
  enabled: boolean;
  busy: boolean;
  question?: AndroidQuestion;
  propose: (device: AndroidTarget) => boolean;
  forget: () => void;
  step: () => AndroidAction | undefined;
}

function ActionText({ action }: { action: AndroidAction }) {
  const { t } = useTranslation();
  return <bdi>{t("android." + action.kind)}
    {"x" in action && ` (${action.x}, ${action.y})`}
    {action.kind === "swipe" && ` → (${action.to_x}, ${action.to_y})`}
  </bdi>;
}

interface Selected { action: AndroidAction; target: AndroidTarget; fromAI?: boolean }

function Devices({ chat }: { chat?: Conversation }) {
  const { t } = useTranslation();
  const [devices, setDevices] = useState<string[]>();
  const [chosen, setChosen] = useState("");
  const [opened, setOpened] = useState<AndroidTarget | null>(chat?.question?.target ?? null);
  const [verified, setVerified] = useState(false);
  const [selected, setSelected] = useState<Selected>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [info, setInfo] = useState<string>();
  const pending = useRef(false);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (selected) confirm.current?.focus(); }, [selected]);

  async function request(command: AndroidRequest) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setSelected(undefined);
    setInfo(undefined);
    setVerified(false);
    try {
      const { devices, current }: AndroidReply = await androidRequest(command);
      setOpened(current);
      if (command.op === "list") {
        setDevices(devices);
        setChosen(devices[0] ?? "");
      } else if (command.op === "open") {
        chat?.forget();
        setInfo("android.opening");
      } else {
        setVerified(true);
        if (command.op === "apply") {
          chat?.forget();
          setInfo("android.done");
        }
      }
    } catch (e) {
      if (command.op === "list") { setDevices(undefined); setChosen(""); setOpened(null); }
      if (command.op === "apply") chat?.forget();
      setError(deviceError(e));
    } finally { pending.current = false; setBusy(false); }
  }

  function apply(choice: Selected) {
    if (!verified || !sameTarget(choice.target, opened) || (choice.fromAI && (
      !chat?.enabled || chat.busy || !sameTarget(chat.question?.target, opened) ||
      JSON.stringify(choice.action) !== JSON.stringify(chat.step())))) {
      setSelected(undefined);
      setError("android.changed");
      return;
    }
    void request({ op: "apply", session: choice.target.session, version: choice.target.version, action: choice.action });
  }

  const proposed = chat?.step();
  const stale = chat?.question && opened && !sameTarget(chat.question.target, opened);
  return <div data-android-controls="" className="space-y-2 text-xs leading-relaxed [overflow-wrap:anywhere]">
    {!selected && <>
      <p>{t("android.scan")}</p>
      <div className={line}>
        <button type="button" className={button + " underline"} disabled={busy}
          onClick={() => void request({ op: "list" })}>{t(devices ? "android.refresh" : "android.list")}</button>
        {devices && (devices.length ? <label className={line + " min-w-0"}>
          {t("android.choose")}
          <select value={chosen} onChange={(e) => setChosen(e.target.value)} disabled={busy}
            className="min-w-0 max-w-full rounded-lg bg-[var(--color-surface)] p-1.5 text-[var(--color-text)]">
            {devices.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label> : <span role="status">{t("android.empty")}</span>)}
      </div>
      {chosen && <div className={line}>
        <p className="min-w-0 flex-1 basis-44">{t("android.launchHint")}</p>
        <button type="button" className={button + " underline"} disabled={busy}
          onClick={() => void request({ op: "open", name: chosen })}>{t("android.open")}</button>
      </div>}
    </>}
    {busy && <p role="status">{t("android.wait")}</p>}
    {error && <p role="alert">{t(error)}</p>}
    {info && <p role="status">{t(info)}</p>}
    {opened && <div className={group}>
      <div className={line}>
        <span className="min-w-0 flex-1 basis-32">{t("android.current")} · <strong><bdi>{opened.name}</bdi></strong></span>
        {verified ? <span role="status">{t("android.ready")}</span> : <button type="button" className={solid}
          disabled={busy} onClick={() => void request({ op: "check", session: opened.session })}>{t("android.check")}</button>}
      </div>
      {verified && !selected && <>
        <div role="group" aria-label={t("android.steps")} className="flex flex-wrap gap-1">
          {androidKeys.map((kind) => <button key={kind} type="button" className={button + " bg-[var(--color-surface)]"}
            onClick={() => setSelected({ action: { kind }, target: opened })}>{t("android." + kind)}</button>)}
        </div>
        {chat && (chat.enabled ? <div className="space-y-1.5">
          <p>{t("android.askHint", { name: chat.name })}</p>
          {stale ? <p role="alert">{t("android.changed")}</p> : chat.question && !proposed && <p>{t("android.await")}</p>}
          <div className={line}>
            {!chat.question ? <button type="button" className={solid} disabled={chat.busy} onClick={() => {
              if (!chat.propose(opened)) setError("android.noRoom");
            }}>{t("android.ask")}</button> : <>
              {proposed && !stale && <button type="button" className={solid} disabled={chat.busy}
                onClick={() => setSelected({ action: proposed, target: opened, fromAI: true })}>
                {t("android.review")} · <ActionText action={proposed} />
              </button>}
              <button type="button" className={button} onClick={chat.forget}>{t("android.drop")}</button>
            </>}
          </div>
        </div> : <p>{t("android.off")}</p>)}
      </>}
      {selected && <>
        {selected.fromAI && <p>{t("android.notice", { name: chat?.name ?? "" })}</p>}
        <strong className="block text-sm"><ActionText action={selected.action} /></strong>
        {"x" in selected.action && <p>{t("android.pixels")}</p>}
        <p>{t("android.scopeOnce")}</p>
        <div className={line}>
          <button type="button" ref={confirm} className={button} onClick={() => setSelected(undefined)}>{t("android.cancel")}</button>
          <button type="button" className={solid} disabled={busy || (selected.fromAI && (!proposed || chat?.busy))}
            onClick={() => apply(selected)}>{t("android.apply")}</button>
        </div>
      </>}
    </div>}
  </div>;
}

export function AndroidSettings({ enabled, onEnable, permissions }: {
  enabled: boolean; onEnable: (value: boolean) => void; permissions: () => void;
}) {
  const { t } = useTranslation();
  const here = androidAvailable();
  return <section className="space-y-1.5 text-xs text-[var(--color-text)] [overflow-wrap:anywhere]">
    <SettingRow item="androidPreview" className={line + " font-semibold"}>
      <input data-testid="setting-androidPreview" type="checkbox" role="switch" aria-describedby="android-help"
        disabled={!here && !enabled} checked={enabled} onChange={(e) => onEnable(e.target.checked)} />
      {t("settingsItem.androidPreview")} · {t("android.experimental")}
    </SettingRow>
    <p id="android-help" className="text-[var(--color-secondary-text)]">{t(here ? "android.hint" : "android.windows")}</p>
    {here && enabled && <>
      <Devices />
      <button type="button" className={button + " underline"} onClick={permissions}>{t("settingsItem.androidProposals")}</button>
    </>}
  </section>;
}

export function AndroidButton({ office, staff, run, draft, setDraft, suggestions, focus }: {
  office: Office; staff: Staff; run: OfficeRun; draft: string; setDraft: (value: string) => void;
  suggestions: boolean; focus: () => void;
}) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const [question, setQuestion] = useState<AndroidQuestion>();
  const ref = useRef<HTMLDialogElement>(null);
  const context = androidContext(office, staff);
  const name = agentName(office, staff);
  const busy = !office.workspace || !knownAgent(staff.provider) || run.officeId !== office.id || !!run.approval ||
    !!run.permissions.length || run.busy || !!run.awaiting.length || !!run.pending?.length;
  const step = () => suggestions && question ? recentStep(office, staff, run, question, Date.now()) : undefined;
  const ready = !!step();
  useEffect(() => {
    if (!question) return;
    const timer = setTimeout(() => setQuestion(undefined), Math.max(0, question.issued + 600_000 - Date.now()));
    return () => clearTimeout(timer);
  }, [question]);
  useEffect(() => {
    if (!visible) return;
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [visible]);
  if (!androidAvailable()) return null;
  const close = () => setVisible(false);
  function propose(target: AndroidTarget) {
    if (!suggestions || busy) return false;
    const code = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    const instruction = t("android.request", { code });
    const next = draft ? draft + "\n\n" + instruction : instruction;
    if (next.length > 4000) return false;
    setQuestion({ code, target, instruction, context, issued: Date.now() });
    setDraft(next);
    close();
    requestAnimationFrame(focus);
    return true;
  }

  return <>
    <ChatButton data-android="" aria-haspopup="dialog" label={t(ready ? "android.notice" : "settingsItem.androidPreview", { name })}
      className={ready ? "!bg-[var(--color-text)] !text-[var(--color-surface)]" : ""} onClick={() => setVisible(true)}>
      <Smartphone size={16} aria-hidden />
    </ChatButton>
    {visible && createPortal(<dialog ref={ref} data-android-dialog="" aria-label={t("settingsItem.androidPreview")}
      className="fixed inset-0 m-auto max-h-[88dvh] w-[28rem] max-w-[94vw] space-y-3 overflow-auto rounded-2xl bg-[var(--color-surface)] p-4 text-sm text-[var(--color-text)] shadow-xl backdrop:bg-black/30 [overflow-wrap:anywhere]"
      onCancel={(e) => { e.stopPropagation(); close(); }} onKeyDown={(e) => e.stopPropagation()}>
      <div className={line + " justify-between"}>
        <strong className="min-w-0 flex-1">{t("settingsItem.androidPreview")} · {t("android.experimental")}</strong>
        <ChatButton label={t("common.close")} onClick={close}><X size={16} aria-hidden /></ChatButton>
      </div>
      <Devices chat={{ name, enabled: suggestions, busy, question, step, propose, forget: () => setQuestion(undefined) }} />
    </dialog>, document.body)}
  </>;
}
