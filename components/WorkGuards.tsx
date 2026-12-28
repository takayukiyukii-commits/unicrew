"use client";

/**
 * ターミナルの裏で動く2つの見張り（2026-12-13 段1）。
 * 1. AI の作業中は PC をスリープさせない（lib/keep-awake.ts・Rust の set_keep_awake）
 * 2. 「動いている」印を30秒ごとに書き直し、起動のときに前回が途中で止まったかを見る（lib/crash-resume.ts）
 *
 * 🚨 前回が途中で止まっても、自動で会話を開いたり、続きの指示を送ったりしない（R8）。
 *    帯で知らせて、本人が［前の会話を選ぶ］を押したときだけ、そのペインに /resume を入れる（Claude のペインだけ）
 */

import { useEffect, useRef, useState } from "react";
import { onOwnerChange, ownerStatus, reportShareAwake } from "@/lib/office/owner-link";
import { useTranslation } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import { KeepAwakeController, type KeepAwakeStatus } from "@/lib/keep-awake";
import {
  ALIVE_WINDOW_MS,
  BEAT_INTERVAL_MS,
  collectCrash,
  localStorageKV,
  newLaunchId,
  ownMarkerStopped,
  registerOwnLaunch,
  writeBeat,
  MARKER_PREFIX,
} from "@/lib/crash-resume";
import { CRASH_RESUME_KEY, KEEP_AWAKE_KEY, readOnByDefault, type PaneWorkState } from "@/lib/pane-work-state";

async function invokeSafe<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauri()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke(cmd, args)) as T;
  } catch {
    return null;
  }
}

export interface CrashedPane {
  key: string;
  /** そのペインで /resume を入れられるか（Claude のペインだけ） */
  canPick: boolean;
  label: string;
}

/** keep-awake と「動いている」印。TerminalPanes の中で1回だけ使う。 */
export function useWorkGuards(work: PaneWorkState) {
  const launchId = useRef(newLaunchId(Date.now()));
  const [crashedKeys, setCrashedKeys] = useState<string[]>([]);
  const [awake, setAwake] = useState<KeepAwakeStatus>({ supported: true, active: false });

  // 起動のときに1回：前回が途中で止まったか
  useEffect(() => {
    let alive = true;
    let recheck: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      if (!isTauri()) return; // ブラウザで開いた開発の画面では見ない
      // 自分の起動を Rust に知らせる（ふつうに閉じたとき、この ID が「きちんと閉じた」に残る）。
      // 印は設定がオフでも書くので、知らせるのも設定に関係なく行う（あとでオンにしたとき誤って出さない）
      await invokeSafe("register_launch", { id: launchId.current });
      if (!readOnByDefault(CRASH_RESUME_KEY)) return;
      const readClean = async (): Promise<Set<string> | null> => {
        const ids = await invokeSafe<string[]>("clean_exited_launches");
        return Array.isArray(ids) ? new Set(ids) : null;
      };
      const kv = localStorageKV();
      const found = collectCrash(kv, launchId.current, Date.now(), await readClean());
      if (alive && found.crashed && found.workingPanes.length > 0) setCrashedKeys(found.workingPanes);
      // 90秒以内の印は、他で動いているのか、落ちてすぐ開き直したのかがまだ分からない。少し待って、その印だけ見直す
      // （見直しのときは記録を読み直す：その間に他の起動がふつうに閉じたかもしれない）
      if (found.pendingKeys.length > 0) {
        const only = new Set(found.pendingKeys);
        recheck = setTimeout(() => {
          void (async () => {
            if (!alive) return;
            const again = collectCrash(kv, launchId.current, Date.now(), await readClean(), only);
            if (alive && again.crashed && again.workingPanes.length > 0) {
              setCrashedKeys((prev) => [...new Set([...prev, ...again.workingPanes])]);
            }
          })();
        }, ALIVE_WINDOW_MS + 10_000);
      }
    })();
    return () => {
      alive = false;
      if (recheck) clearTimeout(recheck);
    };
  }, []);

  // 1秒ごと：眠らせないの判断／30秒ごと：印を書き直す
  useEffect(() => {
    const controller = new KeepAwakeController(
      async (on) => (await invokeSafe<KeepAwakeStatus>("set_keep_awake", { on })) ?? { supported: false, active: false },
      status=>{setAwake(status);reportShareAwake(!status.supported||!status.active&&!!ownerStatus().share?.relay&&!!ownerStatus().awake)},
    );
    // 画面を読み直した直後は、前の画面が付けた「眠らせない」が Rust 側に残っていることがある。
    // 新しい見張りは「外れている」から始まるので、最初に1回外してそろえる
    void invokeSafe("set_keep_awake", { on: false });
    const kv = localStorageKV();
    registerOwnLaunch(launchId.current);
    let lastBeat = 0;
    const updateAwake=()=>{
      const owner=ownerStatus();
      controller.update(work.anyWorking(Date.now()),readOnByDefault(KEEP_AWAKE_KEY),!!owner.share?.relay&&!!owner.awake);
    };
    const unsubscribe=onOwnerChange(updateAwake);
    updateAwake();
    const timer = setInterval(() => {
      const now = Date.now();
      updateAwake();
      if (isTauri() && !ownMarkerStopped() && now - lastBeat >= BEAT_INTERVAL_MS) {
        lastBeat = now;
        writeBeat(kv, launchId.current, now, work.workingKeys(now));
      }
    }, 1000);
    const onHide = () => {
      // 窓を閉じる（ページが消える）ときは自分の印を外す。×で隠すだけならここは来ない
      try {
        localStorage.removeItem(MARKER_PREFIX + launchId.current);
      } catch {
        /* noop */
      }
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      clearInterval(timer);
      unsubscribe();
      window.removeEventListener("pagehide", onHide);
      controller.dispose();
    };
  }, [work]);

  return {
    crashedKeys,
    dismissCrash: () => setCrashedKeys([]),
    /** 1つのペインだけ帯から外す（そのペインで選び画面を開けたとき） */
    dismissCrashKey: (key: string) => setCrashedKeys((prev) => prev.filter((k) => k !== key)),
    awake,
  };
}

/** 前回が途中で止まったときの帯。 */
export function CrashBanner({
  panes,
  onPick,
  onDismiss,
}: {
  panes: CrashedPane[];
  onPick: (key: string) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  if (panes.length === 0) return null;
  return (
    <div role="status" className="shrink-0 px-3 py-2 border-b border-amber-300 bg-amber-50 text-[12px] text-amber-900 flex flex-wrap items-center gap-2">
      <span className="font-semibold">{t("crashResume.title")}</span>
      <span>{t("crashResume.body")}</span>
      {panes.map((p) =>
        p.canPick ? (
          <button
            key={p.key}
            type="button"
            onClick={() => onPick(p.key)}
            className="px-2 py-0.5 rounded border border-amber-400 bg-white hover:bg-amber-100"
          >
            {t("crashResume.pick", { pane: p.label })}
          </button>
        ) : (
          <span key={p.key} className="px-2 py-0.5 rounded border border-amber-200 bg-white/70">
            {t("crashResume.manual", { pane: p.label })}
          </span>
        ),
      )}
      <button type="button" onClick={onDismiss} className="ml-auto px-2 py-0.5 rounded hover:bg-amber-100">
        {t("crashResume.dismiss")}
      </button>
    </div>
  );
}
