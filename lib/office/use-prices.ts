"use client";

import { useMemo, useSyncExternalStore } from "react";
import { parsePrices, PRICE_CHANGE, PRICE_KEY } from "./pricing";

function subscribe(update: () => void) {
  const storage = (e: StorageEvent) => { if (e.key === PRICE_KEY || e.key === null) update(); };
  window.addEventListener("storage", storage);
  window.addEventListener(PRICE_CHANGE, update);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(PRICE_CHANGE, update);
  };
}

function read() {
  try { return localStorage.getItem(PRICE_KEY); }
  catch { return "!"; }
}

export function usePrices() {
  const raw = useSyncExternalStore(subscribe, read, () => null);
  return useMemo(() => parsePrices(raw), [raw]);
}
