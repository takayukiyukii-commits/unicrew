"use client";

import { useSyncExternalStore } from "react";

// 広い画面で会話の右に並べるカードを、本人が閉じたか。会話を移っても、次に起動しても同じにする。
// 狭い画面で押して出す分は会話に重なるので、開いたことを残さない。
export const DETAILS_CARD_KEY = "unicrew.detailsCard.v1";
const CHANGED = "unicrew:details-card";
/** 保存できない端末でも、起動している間は選んだとおりにする */
let unsaved: boolean | null = null;

export function detailsCardClosed() {
  if (unsaved !== null) return unsaved;
  try { return localStorage.getItem(DETAILS_CARD_KEY) === "closed"; } catch { return false; }
}

export function keepDetailsCard(open: boolean) {
  try {
    if (open) localStorage.removeItem(DETAILS_CARD_KEY);
    else localStorage.setItem(DETAILS_CARD_KEY, "closed");
    unsaved = null;
  } catch { unsaved = !open; }
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(update: () => void) {
  const storage = (e: StorageEvent) => { if (e.key === DETAILS_CARD_KEY || e.key === null) update(); };
  window.addEventListener("storage", storage);
  window.addEventListener(CHANGED, update);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(CHANGED, update);
  };
}

export const useDetailsCardClosed = () => useSyncExternalStore(subscribe, detailsCardClosed, () => false);
