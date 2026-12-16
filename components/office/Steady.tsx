"use client";

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type RefObject } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import { holdHeights, MOVED_MS, screensNear } from "@/lib/mcp-apps/steady";

/**
 * ボタンが同じ場所に MOVED_MS とどまっているか。動いた・早く押されたときは、待つ時間を最初からやり直す。
 * always でなければ、道具の画面が開いているときだけ待たせる。
 */
export function useSettled(target: RefObject<HTMLElement | null>, always: boolean, moved?: () => void) {
  const [settled, setSettled] = useState(() => !always && !screensNear());
  const [early, setEarly] = useState(false);
  const spot = useRef<{ x: number; y: number } | null>(null);
  const born = useRef(0);
  const since = useRef(0);
  const tell = useRef(moved);
  tell.current = moved;
  const free = () => !always && !screensNear();
  const shifted = () => {
    const at = target.current?.getBoundingClientRect();
    return !!at && (!spot.current || Math.abs(at.x - spot.current.x) > 2 || Math.abs(at.y - spot.current.y) > 2) ? at : null;
  };
  useEffect(() => {
    const view = target.current?.ownerDocument.defaultView ?? window;
    let turn = 0;
    born.current = performance.now();
    const look = () => {
      const at = shifted();
      if (at) {
        spot.current = { x: at.x, y: at.y };
        since.current = performance.now();
        tell.current?.();
      }
      // 早く押したときの知らせは、押せるようになっても消さない。消えた行の分だけボタンが動いて、また押せなくなるため。
      setSettled(free() || performance.now() - Math.max(born.current, since.current) >= MOVED_MS);
      turn = view.requestAnimationFrame(look);
    };
    turn = view.requestAnimationFrame(look);
    return () => view.cancelAnimationFrame(turn);
    // target と always は、部品ごとに決まっている。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** 押してよいか。だめなら待ち直す。キーで押したとき（detail が 0）は場所が関係しないので、出てからの時間だけを見る。 */
  const press = (event: { detail: number }) => {
    if (free()) return true;
    const now = performance.now();
    if (now - born.current >= MOVED_MS && (event.detail === 0 || (!shifted() && now - since.current >= MOVED_MS))) return true;
    born.current = now;
    setSettled(false);
    setEarly(true);
    return false;
  };
  return { settled, early, press };
}

/** 会話の中で、押すと先へ進むボタン。道具の画面に動かされた直後は押せない。 */
export function SteadyButton({ onPress, ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "type"> & { onPress(): void }) {
  const { t } = useOfficeT();
  const at = useRef<HTMLButtonElement>(null);
  const { settled, early, press } = useSettled(at, false);
  useEffect(() => holdHeights(), []);
  return <>
    <button {...props} ref={at} type="button" aria-disabled={!settled || undefined} onClick={(e) => { if (press(e)) onPress(); }} />
    {early && <span role="status" className="self-center text-xs">{t("mcpApp.early")}</span>}
  </>;
}
