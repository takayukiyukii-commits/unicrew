"use client";

import { useEffect, useRef, useState } from "react";
import { initialAgent, startDefaults, type StartAgent, type StartSnapshot } from "@/lib/office/new-chat";
import { probeForChat } from "@/lib/provider-probe";
import { isSetUp, PROVIDERS, type ProviderState } from "@/lib/provider-registry";
import { isTauri } from "@/lib/tauri";
import type { Provider } from "@/lib/types";

type States = Partial<Record<Provider, ProviderState>>;
// 調べられなかった AI は、使えないと決めつけない。
const unusable = (state?: ProviderState) => !!state && state !== "unknown" && !isSetUp(state);
const setUpOnly = (states: States): States => Object.fromEntries(Object.entries(states).filter(([, state]) => isSetUp(state)));

/**
 * 新しい会話で最初に選ぶ AI。まず選ばれている AI だけを調べ、使えないと分かったときだけ残りも調べる。
 * 自動で替える相手は、使えると確かめられた AI だけ。入っているだけの AI には替えない。
 * 本人が選んだ AI と、設定で決めた AI は変えない。調べ終わるまでと、調べられないときは今の選び方のまま。
 */
export function useStartAgent(snapshot: StartSnapshot, picked: StartAgent | undefined, covered: boolean) {
  const [states, setStates] = useState<States>({});
  const known = useRef<States>({});
  const [visit, setVisit] = useState(0);
  const chosen = picked ?? startDefaults(snapshot.project)?.agent ?? startDefaults(snapshot.shared)?.agent;
  const base = chosen?.provider ?? "claude";
  useEffect(() => {
    if (!isTauri()) return;
    if (covered) {
      // 設定などで入れたりログインしたりして戻ったら、使えなかった AI を調べ直す。
      known.current = setUpOnly(known.current);
      return;
    }
    let alive = true;
    const check = async (ids: Provider[]) => {
      const found = Object.fromEntries(await Promise.all(ids.filter((id) => !known.current[id]).map(async (id) => [id, await probeForChat(id)] as const)));
      if (!alive) return;
      known.current = { ...known.current, ...found };
      setStates((previous) => ({ ...previous, ...found }));
    };
    void (async () => {
      await check([base]);
      if (alive && unusable(known.current[base]) && !Object.values(known.current).includes("ready")) await check(PROVIDERS.map((p) => p.id));
    })();
    return () => { alive = false; };
  }, [base, covered, visit]);

  const all = PROVIDERS.map((p) => states[p.id]);
  const usable = PROVIDERS.find((p) => states[p.id] === "ready");
  const once = picked ?? (!chosen && usable && unusable(states[base]) ? initialAgent(usable.id) : undefined);
  const state = states[once?.provider ?? base];
  const trouble = unusable(state) ? state : undefined;
  const waiting = !!trouble && !covered;
  // ブラウザやターミナルでログインを済ませて戻ったときも、使えないままの表示を残さない。
  useEffect(() => {
    if (!waiting) return;
    const back = () => {
      if (document.hidden) return;
      known.current = setUpOnly(known.current);
      setVisit((n) => n + 1);
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [waiting]);
  return { once, trouble, none: all.every(unusable) };
}
