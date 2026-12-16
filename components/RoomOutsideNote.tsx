"use client";

import { useSyncExternalStore } from "react";
import { Shield } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { loadRoomEnabled } from "@/lib/ai-guard";

const CHANGED = "unicrew:room-changed";
const OPEN = "unicrew:open-ai-guard";

/** 「部屋で動かす」を変えたことを、開いている画面へ知らせる（保存先の知らせは同じ窓には届かない）。 */
export const announceRoomChange = () => window.dispatchEvent(new Event(CHANGED));

/** 「AIの守り」を開く頼みを受け取る。 */
export function onAskAiGuard(run: () => void): () => void {
  window.addEventListener(OPEN, run);
  return () => window.removeEventListener(OPEN, run);
}

function subscribe(run: () => void): () => void {
  window.addEventListener(CHANGED, run);
  window.addEventListener("storage", run);
  return () => {
    window.removeEventListener(CHANGED, run);
    window.removeEventListener("storage", run);
  };
}

const shown = () => /windows/i.test(navigator.userAgent) && loadRoomEnabled();

/**
 * 部屋で動くのはターミナルの AI だけ。チャットの入力欄のそばで、ここは部屋の外だと伝える。
 * wsl＝この会話の Codex を動かす WSL の名前。通信の記録が残らないので、部屋を使っていない人にも出す。
 */
export function RoomOutsideNote({ wsl }: { wsl?: string } = {}) {
  const { t } = useTranslation();
  const room = useSyncExternalStore(subscribe, shown, () => false);
  if (!room && !wsl) return null;
  return (
    <button
      type="button"
      data-room-outside=""
      className="flex w-full items-start gap-1.5 rounded px-2 py-1 text-left text-xs text-[var(--color-muted)] hover:underline"
      onClick={() => {
        // 別の窓に出した会話から押したときも、「AIの守り」が開く本体の窓を前に出す
        window.focus();
        window.dispatchEvent(new Event(OPEN));
      }}
    >
      <Shield size={13} className="mt-0.5 shrink-0" aria-hidden />
      <span>{wsl ? t("codexPlace.outsideNote", { name: wsl }) : t("aiGuard.outsideNote")}</span>
    </button>
  );
}
