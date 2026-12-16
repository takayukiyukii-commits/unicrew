"use client";

import { useEffect, useState } from "react";
import { activityPolicy, backgroundPower, granted, sameGrant, type FetchGrant, type Policy } from "./background-activity";
import { scheduleFetch, type FetchResult } from "./background-fetch";
import { loadActiveOfficeId, loadOffices } from "./office/store";
import { loadSettings } from "./storage";
import { isTauri, planWorktreeOrigin } from "./tauri";
import type { AppSettings } from "./types";
import type { RemoteStart } from "./worktree-origin";

export type BackgroundStatus = { target: FetchGrant; result: FetchResult; time: number };

// 一覧の切り替えが先に保存された場合、描画に残っている旧プロジェクトの許可は使わない。
export function activeFolder(id: string, workspace: string, branch?: string) {
  if (loadActiveOfficeId() !== id) return false;
  const matches = loadOffices().filter((office) => office.id === id);
  if (matches.length !== 1 || matches[0].workspace !== workspace) return false;
  const recorded = matches[0].worktree?.branch ?? matches[0].localBranch?.current;
  return !branch || !recorded || branch === recorded;
}

async function download(workspace: string, expected: RemoteStart, policy: Policy, current: () => boolean) {
  const { invoke } = await import("@tauri-apps/api/core");
  if (!current()) throw new Error("BACKGROUND_HIDDEN");
  await invoke("background_git_fetch", {
    workspace, expected, pauseBattery: policy.pauseBattery, pauseSaving: policy.pauseSaving,
  });
}

export function useBackgroundFetch(id: string | null, workspace: string | null, settings: AppSettings) {
  const [status, setStatus] = useState<BackgroundStatus>();
  const { backgroundActivity, backgroundGit } = settings;
  const target = granted(settings, workspace);
  useEffect(() => {
    const policy = activityPolicy({ backgroundActivity });
    const target = granted({ backgroundGit }, workspace);
    if (!id || !workspace || !target || !isTauri() || !policy.seconds) return;
    const current = () => {
      const latest = loadSettings();
      return sameGrant(granted(latest, workspace), target) &&
        JSON.stringify(activityPolicy({ backgroundActivity: latest.backgroundActivity })) === JSON.stringify(policy) &&
        activeFolder(id, workspace, target.local);
    };
    return scheduleFetch({ target, policy, current, power: backgroundPower, plan: planWorktreeOrigin, download },
      (result) => setStatus({ target, result, time: Date.now() }));
  }, [id, workspace, backgroundActivity, backgroundGit]);
  return sameGrant(target, status?.target) ? status : undefined;
}
