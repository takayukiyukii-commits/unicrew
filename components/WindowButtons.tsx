"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "@/lib/i18n";
import { ownsWindowButtons, watchWindowGrab, watchWindowRows } from "@/lib/window-frame";

const still = () => () => {};
const loginFrame = "unicrew:login-frame";
export function refreshLoginFrame() { window.dispatchEvent(new Event(loginFrame)); }
function onLoginFrame(changed: () => void) {
  window.addEventListener(loginFrame, changed);
  return () => window.removeEventListener(loginFrame, changed);
}
const loginTarget = () => document.querySelector<HTMLDialogElement>("[data-desktop-login][open]");
const frame = () => import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow());
const failed = (error: unknown) =>
  console.warn("[unicrew/window] 窓のボタンが効きませんでした", error instanceof Error ? error.name : "window");

/**
 * 窓の3つのボタン（最小化・最大化／元に戻す・閉じる）。
 * OS の題名の行を出さない窓（Windows のメイン窓）でだけ、画面の右上に出す。ほかの窓では何も出さない。
 * 閉じるは OS の × と同じ道を通る（本体が「閉じても常駐」や途中の仕事の確認を挟む）。
 */
export function WindowButtons() {
  const { t } = useTranslation();
  const shown = useSyncExternalStore(still, ownsWindowButtons, () => false);
  // 全画面のサインイン中も、通常と同じ3ボタンを最前面に1組だけ置く。
  const login = useSyncExternalStore(shown ? onLoginFrame : still, loginTarget, () => null);
  const [full, setFull] = useState(false);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!shown || !bar.current) return;
    let ended = false;
    let unlisten: (() => void) | undefined;
    const stopRows = login ? () => {} : watchWindowRows(bar.current);
    // ボタンの入れ物も渡す＝確認の小窓が開いていても、外側の地ごしにボタンと窓の移動が効く
    const stopGrab = watchWindowGrab(frame, bar.current);
    // 大きさが変わるたびに、最大化しているかを読み直す（スナップやキー操作で変わった分も拾う）
    void frame().then(async (w) => {
      const read = () => w.isMaximized().then((value) => { if (!ended) setFull(value); });
      await read();
      const stop = await w.onResized(() => { void read().catch(failed); });
      if (ended) stop(); else unlisten = stop;
    }).catch(failed);
    return () => {
      ended = true;
      unlisten?.();
      stopGrab();
      stopRows();
    };
  }, [shown, login]);

  if (!shown) return null;
  const press = (name: "minimize" | "toggleMaximize" | "close") => () => {
    void frame().then((w) => w[name]()).catch(failed);
  };
  const size = full ? t("window.restore") : t("window.maximize");
  const buttons = <div ref={bar} className="window-buttons" data-window-buttons="" role="group" aria-label={t("window.buttons")}>
    <button type="button" tabIndex={-1} data-window-minimize="" aria-label={t("window.minimize")} title={t("window.minimize")}
      onClick={press("minimize")}>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5.5h10v-1H0z" fill="currentColor" /></svg>
    </button>
    <button type="button" tabIndex={-1} data-window-size={full ? "restore" : "maximize"} aria-label={size} title={size}
      onClick={press("toggleMaximize")}>
      {full
        ? <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none" stroke="currentColor">
            <path d="M2.5 2.5v-2h7v7h-2" /><path d="M.5 2.5h7v7h-7z" />
          </svg>
        : <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none" stroke="currentColor">
            <path d="M.5.5h9v9h-9z" />
          </svg>}
    </button>
    <button type="button" tabIndex={-1} data-window-close="" aria-label={t("window.close")} title={t("window.close")}
      onClick={press("close")}>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none" stroke="currentColor">
        <path d="M.5.5l9 9M9.5.5l-9 9" />
      </svg>
    </button>
  </div>;
  return login ? createPortal(buttons, login) : buttons;
}
