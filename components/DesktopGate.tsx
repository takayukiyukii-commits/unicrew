"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Image from "next/image";
import { Check, Download, LockKeyhole, Monitor, RefreshCw, ShieldCheck } from "lucide-react";
import type { UnicrewUpdate } from "@/lib/use-unicrew-update";
import mark from "../src-tauri/icons/128x128.png";
import styles from "./DesktopGate.module.css";
import { refreshLoginFrame } from "./WindowButtons";
import { useLocaleInit, useTranslation } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import { desktopStatus, observeDesktop } from "@/lib/office/desktop-replies";
import {
  disconnect, maintainOwner, noVaultKey, onOwnerChange, ownerSignedOut, ownerStatus, prepareLogin,
} from "@/lib/office/owner-link";
import { Pairing } from "./DevicesPanel";

type Access = ({ mode: "existing" | "required" | "kept" | "checking" } | { mode: "active"; remainingMs: number })
  & { signedOut?: boolean; existing?: boolean };
type View = { mode: Access["mode"] | "error"; started: boolean };

// 実際の許可は常にRust側が判定する。番号発行直後の signed や画面の保存値からは復元しない。
export async function readDesktopAccess(): Promise<Access> {
  if (!isTauri()) return { mode: "existing" };
  const { invoke } = await import("@tauri-apps/api/core");
  const access = await invoke<Access>("desktop_access");
  if (access?.mode === "existing" || access?.mode === "required" || access?.mode === "kept" || access?.mode === "checking") return access;
  if (access?.mode === "active" && Number.isSafeInteger(access.remainingMs) &&
      access.remainingMs > 0 && access.remainingMs <= 12 * 60_000) return access;
  throw new Error("DESKTOP_ACCESS_UNAVAILABLE");
}

export function DesktopGate({ children, update }: { children: ReactNode; update: UnicrewUpdate }) {
  const [view, setView] = useState<View>({ mode: "checking", started: false });
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    let sequence = 0, timer: number | undefined;
    let finished = false, restored = false, existing = false;
    let previous = ownerStatus();
    function update(mode: View["mode"]) {
      if (finished) return;
      const open = mode === "active" || mode === "existing" || mode === "kept";
      desktopStatus(open);
      setView(old => old.mode === mode ? old :
        { mode, started: old.started || open });
    }
    async function check() {
      if (finished) return;
      const ticket = ++sequence;
      const sent = performance.now();
      try {
        const result = await readDesktopAccess();
        if (finished || ticket !== sequence) return;
        window.clearTimeout(timer);
        existing = result.mode === "existing" || result.existing === true;
        if (result.signedOut) ownerSignedOut();
        if (result.mode === "checking") timer = window.setTimeout(check, 250);
        if (result.mode === "kept") {
          // ここではPC内の門だけを読む。UNIHUBへの確認は従来の端末画面と共通。
          timer = window.setTimeout(check, 55_000);
          if (!restored && !ownerStatus().profile) void prepareLogin();
          restored = true;
        }
        if (result.mode === "active") {
          const left = result.remainingMs - Math.max(0, performance.now() - sent);
          if (left <= 0) { update("required"); return; }
          timer = window.setTimeout(() => { update("required"); void check(); }, Math.ceil(left));
        }
        update(result.mode);
      } catch {
        if (ticket === sequence) update("error");
      }
    }
    const off = onOwnerChange(() => {
      const next = ownerStatus();
      const changed = next.profile !== previous.profile || next.busy !== previous.busy ||
        next.notice !== previous.notice || next.error !== previous.error;
      previous = next;
      if (!existing && next.busy === "stop" && !next.profile) {
        sequence++;
        update("required");
      } else if (changed) void check();
    });
    const resume = () => { if (document.visibilityState === "visible") void check(); };
    const disconnectGate = observeDesktop(() => { update("required"); void check(); });
    retry.current = check;
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    function finish() {
      finished = true;
      disconnectGate();
      off();
      window.clearTimeout(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    }
    void check();
    return finish;
  }, []);
  // 初回は本体を起動しない。作業中の期限切れでは入力や処理中の状態を破棄せず、再確認まで覆う。
  const locked = view.mode === "required" || view.mode === "error";
  return <>
    {view.mode === "checking" && <Restoring/>}
    {view.started && children}
    {locked && <Login update={update} started={view.started} error={view.mode === "error"} retry={() => retry.current()}/>}
  </>;
}

function Restoring() {
  useLocaleInit();
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShow(true), 1000);
    return () => window.clearTimeout(timer);
  }, []);
  return show ? <div className={styles.screen}>
    <div className={styles.frame}>
      <div className={styles.restoring} role="status">
        <Image unoptimized src={mark} alt="" width={42} height={42}/>
        {t("login.restoring")}
      </div>
    </div>
  </div> : null;
}

function LoginUpdate({ update }: { update: UnicrewUpdate }) {
  const { t } = useTranslation();
  const available = update.info?.available && update.info.version;
  const busy = update.installing || update.checking;
  const error = update.errorMsg ? t("login.updateFailed") : update.checkFailed;
  return <div data-login-update="" className={styles.update} aria-live="polite">
    {available && !update.errorMsg && <button type="button" data-login-install="" disabled={busy}
      onClick={() => void update.onInstall()}>
      <Download size={16} aria-hidden/>{t("settings.selfUpdate.installCta",{version:available})}
    </button>}
    {(!available || update.errorMsg) && <button type="button" data-login-check="" disabled={busy}
      onClick={() => void update.onCheck()}>
      <RefreshCw size={15} aria-hidden/>{t(update.checking?"settings.selfUpdate.checking":"settings.selfUpdate.checkLatest")}
    </button>}
    {error ? <p role="alert">{error}</p> : update.progress && <p role="status">{update.progress}</p>}
  </div>;
}

function Login({ started, error, retry, update }: { started: boolean; error: boolean; retry: () => void; update: UnicrewUpdate }) {
  useLocaleInit();
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const state = useSyncExternalStore(onOwnerChange, ownerStatus, ownerStatus);
  const recheck = state.profile && state.profile.phase !== "new" && state.profile.phase !== "matched";
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    refreshLoginFrame();
    return () => { node.close(); refreshLoginFrame(); };
  }, []);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node?.open || (node.contains(document.activeElement) && document.activeElement !== node &&
      document.activeElement !== node.querySelector("h1"))) return;
    // 接続中のボタンが無効になっても、キーボード操作を背面に渡さない。
    // 本人確認のボタンを自動選択しない。
    const target = node.querySelector<HTMLElement>("[data-device-name], [data-login-retry]:enabled") ?? node.querySelector("h1");
    target?.focus({ preventScroll: true });
  }, [error, state.busy, state.info, state.profile?.phase]);
  useEffect(() => {
    if (error) return;
    void prepareLogin();
    // 本体の端末画面が既にある場合、接続の確認を二重に始めない。
    if (!started) return maintainOwner();
  }, [error, started]);
  const secondary = "rounded-lg border border-[var(--color-border)] px-4 py-2 text-sm hover:bg-[var(--color-surface)]";
  const step = !state.profile ? 0 : state.profile.phase === "new" ? 1 : 2;
  const title = error || recheck ? "login.resume" : step === 1 ? "login.enter" : step === 2
    ? "login.verify" : started ? "login.resume" : "login.title";
  const steps = [t("login.nameStep"), t("login.browserStep"), t("login.confirmStep")];
  return <dialog ref={dialog} data-desktop-login="" aria-labelledby="login-title"
    onCancel={e => e.preventDefault()} onKeyDown={e => e.stopPropagation()}
    className={styles.screen}>
    <div data-window-grab="" className={styles.drag}/>
    <div className={styles.frame}>
      <div className={styles.card}>
        <div className={styles.guide}>
          <div className={styles.brand}>
            <Image unoptimized priority src={mark} alt="" width={39} height={39}/> UNICREW
          </div>
          <ConnectionArt/>
          <ol aria-label={t("login.steps")} className={styles.steps}>
            {steps.map((label, index) => <li key={index} aria-current={step === index ? "step" : undefined}
              data-done={step > index || undefined}>
              <span aria-hidden="true">{step > index ? <Check size={15} strokeWidth={3}/> : index + 1}</span>
              <span>{label}</span>
            </li>)}
          </ol>
        </div>
        <div className={styles.content}>
          <h1 id="login-title" tabIndex={-1} aria-live="polite">{t(title)}</h1>
          {!state.profile && !error && <p className={styles.intro}>{t("login.intro")}</p>}
          {error ? <div className="space-y-3">
            <p role="alert">{t("login.unavailable")}</p>
            <button className={secondary} onClick={retry}>{t("common.retry")}</button>
          </div> : <>
            {(state.error || state.notice || state.removed) && <p role="alert" className="mb-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm text-[var(--color-text)]">
              {state.error || state.notice || t("devices.signedOut")}
            </p>}
            {state.error!==t("devices.vaultFailed") && state.info?.noVault && <p role="status" className={styles.intro}>{t(noVaultKey())}</p>}
            {recheck || !state.info?.available ? <div className="space-y-3 text-sm">
              <p role="status">{t(recheck ? "login.check" : state.busy ? "login.checking" : "login.unavailable")}</p>
              <div className="flex flex-wrap gap-2">
                <button data-login-retry="" className={secondary} disabled={!!state.busy} onClick={() => void prepareLogin()}>{t("common.retry")}</button>
                {state.profile && <button className={secondary} disabled={!!state.busy} onClick={() => void disconnect(true)}>{t("devices.signout")}</button>}
              </div>
            </div> : <Pairing required/>}
          </>}
          <p className={styles.privacy}>
            <LockKeyhole size={15} className="shrink-0" aria-hidden/>{t(state.info?.noVault?"login.temporaryPrivacy":"login.privacy")}
          </p>
          <LoginUpdate update={update} />
        </div>
      </div>
    </div>
  </dialog>;
}

// 操作する場所（PCとブラウザ）を案内する図。入力値や実際の照合番号は描かない。
function ConnectionArt() {
  return <div className={styles.art} aria-hidden="true">
    <svg viewBox="0 0 360 210" fill="none" preserveAspectRatio="xMidYMid slice">
      {Array.from({ length: 12 }, (_, i) => <path key={i} opacity={0.22 + i * 0.026}
        d={`M-10 ${125 + 5*i} C 120 ${235 - 8*i}, 215 ${-70 + 15*i}, 370 ${75 - 4*i}`}
        stroke="currentColor" strokeWidth=".85"/>)}
      <path d="M105 87C183 27 149 185 256 125" stroke="#528ee4" strokeWidth="2"
        strokeDasharray="2 6" strokeLinecap="round"/>
      <circle cx="155" cy="91" r="4" fill="#469add"/>
      <circle cx="186" cy="123" r="4" fill="#4976ef"/>
    </svg>
    <span className={styles.pc}><Monitor size={43} strokeWidth={1.5}/></span>
    <span className={styles.browser}>
      <span><i/><i/><i/></span><ShieldCheck size={42} strokeWidth={1.6}/>
    </span>
  </div>;
}
