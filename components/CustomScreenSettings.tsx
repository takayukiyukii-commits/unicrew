"use client";

import { SettingGroup } from "@/components/SettingsLayout";
import { useCallback, useEffect, useRef, useState } from "react";
import { chooseScreen, removeScreen, screenError, screenStatus, type ScreenStatus } from "@/lib/custom-screen";
import { useTranslation } from "@/lib/i18n";
import { UNICREW_VERSION } from "@/lib/whatsnew";

/** 進んでいる作業。設定を閉じて開き直しても、同じ作業の続きを見せる。 */
let going: { result: Promise<ScreenStatus>; removing: boolean } | null = null;

/** 自分で作った画面を選ぶ・やめる（追補655）。ここでは開き直さない（AI とターミナルを止めないため）。 */
export function CustomScreenSettings() {
  const { t: tr, locale } = useTranslation();
  const [status, setStatus] = useState<ScreenStatus | null>(null);
  const [unread, setUnread] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState<ReturnType<typeof screenError> | null>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const working = useRef(false);
  const mounted = useRef(true);
  const load = useCallback(() => screenStatus().then(
    (next) => { if (mounted.current && !working.current) setStatus(next); },
    () => { if (mounted.current) setUnread(true); },
  ), []);
  const follow = useCallback(async (work: NonNullable<typeof going>) => {
    const { result, removing } = work;
    working.current = true;
    setBusy(true);
    setError(null);
    setRemoved(false);
    try {
      const next = await result;
      if (!mounted.current) return;
      setStatus(next);
      setRemoved(removing);
      // 「使うのをやめる」は片付くと消える。キーボードの位置を失わないよう、残るボタンへ移す。
      if (removing) choose.current?.focus();
    } catch (e) {
      if (mounted.current) setError(screenError(e));
    } finally {
      working.current = false;
      if (going === work) going = null;
      if (mounted.current) setBusy(false);
    }
  }, []);
  const run = (work: () => Promise<ScreenStatus>, removing: boolean) => {
    if (going) return;
    going = { result: work(), removing };
    void follow(going);
  };
  useEffect(() => {
    mounted.current = true;
    void load().then(() => { if (mounted.current && going && !working.current) void follow(going); });
    return () => { mounted.current = false; };
  }, [load, follow]);
  // Enter を押したままにすると押した扱いが続くので、最初の1回だけ受ける。
  const once = (e: React.KeyboardEvent) => { if (e.key === "Enter" && e.repeat) e.preventDefault(); };
  const kept = !!status && status.saved !== "none";
  return (
    <SettingGroup item="customScreen" heading={<h4 data-testid="setting-customScreen" tabIndex={-1} className="font-semibold text-[13px]">{tr("settingsItem.customScreen")}</h4>} className="border border-[var(--color-border)] rounded-xl p-4 space-y-2 text-[12.5px]">
      <p className="text-[var(--color-muted)]">{tr("customScreen.intro")}</p>
      {!status ? <p>{tr(unread ? "cliCommand.unread" : "cliCommand.checking")}</p> : !status.supported ? <p>{tr("customScreen.unsupported")}</p> : <>
        <p id="customScreen-warn">{tr("customScreen.warn")}</p>
        <div role="status" className="space-y-2">
          {busy ? <p>{tr("customScreen.working")}</p> : <>
            {status.active && <p>{tr("customScreen.active")}</p>}
            {kept && <p>{tr(status.saved === "ready" ? "customScreen.ready" : "customScreen.stale")}</p>}
            {!kept && (removed || status.active) && <p>{tr("customScreen.removed")}</p>}
          </>}
        </div>
        {kept && <>
          <p className="text-[var(--color-muted)] [overflow-wrap:anywhere]">{tr("customScreen.source", { path: status.source })}</p>
          <p className="text-[var(--color-muted)]">{tr("customScreen.copyNote")}</p>
        </>}
        {(status.saved === "ready" || status.active) && <p className="text-[var(--color-muted)]">{tr("customScreen.recover")}</p>}
        {/* 押した後もキーボードの位置を失わないよう、disabled ではなく aria-disabled にする（二重押しは run が止める）。 */}
        <button ref={choose} type="button" aria-describedby="customScreen-warn" aria-disabled={busy} onKeyDown={once}
          className="rounded-lg border border-[var(--color-border)] px-3 py-1 font-semibold aria-disabled:opacity-50"
          onClick={() => run(() => chooseScreen(locale === "en"), false)}>
          {tr(kept ? "customScreen.change" : "customScreen.choose")}
        </button>
        {kept && <button type="button" aria-disabled={busy} onKeyDown={once}
          className="ml-2 rounded-lg border border-[var(--color-border)] px-3 py-1 font-semibold aria-disabled:opacity-50"
          onClick={() => run(removeScreen, true)}>
          {tr("customScreen.remove")}
        </button>}
      </>}
      {error && <p role="alert">{tr(error.key, { theirs: error.theirs ?? "", ours: UNICREW_VERSION })}</p>}
    </SettingGroup>
  );
}
