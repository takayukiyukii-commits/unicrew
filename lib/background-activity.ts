// T3 Code 64fe9a63 packages/shared/src/backgroundActivitySettings.ts の PRESET_SETTINGS と
// resolveBackgroundActivitySettings。秒・分の保存形式と、PC 一台での動作に合わせた。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { checkMinutes, type CheckMinutes } from "./provider-refresh";
import type { AppSettings } from "./types";
import type { RemoteStart } from "./worktree-origin";

export const profiles = ["balanced", "performance", "battery-saver", "custom"] as const;
export type Profile = typeof profiles[number];
type Preset = Exclude<Profile, "custom">;
export type Activity = { profile: Preset } | {
  profile: "custom";
  base: Preset;
  seconds: number;
  pauseBattery: boolean;
  pauseSaving: boolean;
};

export type Policy = {
  profile: Profile;
  base: Preset;
  seconds: number;
  minutes: CheckMinutes;
  pauseBattery: boolean;
  pauseSaving: boolean;
};

const presets = {
  balanced: { seconds: 30, minutes: 5, pauseBattery: false, pauseSaving: true },
  performance: { seconds: 15, minutes: 1, pauseBattery: false, pauseSaving: false },
  "battery-saver": { seconds: 0, minutes: 15, pauseBattery: true, pauseSaving: true },
} as const;

export function validSeconds(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && (n === 0 || (n >= 5 && n <= 86_400));
}

type Settings = Pick<AppSettings, "backgroundActivity" | "providerCheckMinutes">;
export function activityPolicy(settings: Settings): Policy {
  const item = settings.backgroundActivity;
  const profile: Profile = item && profiles.includes(item.profile) ? item.profile : "balanced";
  const base = item?.profile === "custom" ? item.base : item?.profile;
  const key: Preset = base === "performance" || base === "battery-saver" ? base : "balanced";
  const preset = presets[key];
  const minutes = settings.providerCheckMinutes === undefined ? preset.minutes : checkMinutes(settings.providerCheckMinutes);
  if (item?.profile === "custom") {
    return {
      profile, base: key, minutes,
      seconds: validSeconds(item.seconds) ? item.seconds : 0,
      pauseBattery: item.pauseBattery !== false,
      pauseSaving: item.pauseSaving !== false,
    };
  }
  // 読めない指定で停止中の自動取得を再開しない。
  return { ...preset, profile, base: key, minutes, seconds: item !== undefined && item?.profile !== key ? 0 : preset.seconds };
}

export function activityChoice(current: Policy, next: Profile): Activity | undefined {
  if (next === "balanced") return;
  if (next !== "custom") return { profile: next };
  const { base, seconds, pauseBattery, pauseSaving } = current;
  return { profile: next, base, seconds, pauseBattery, pauseSaving };
}

export type Power = {
  supported: boolean;
  locked: boolean | null;
  saving: boolean | null;
  battery: boolean | null;
};
export type Pause = "locked" | "saving" | "battery" | "unknown";

export function pauseReason(policy: Pick<Policy, "pauseSaving" | "pauseBattery">, power: Power | null): Pause | undefined {
  if (!power || typeof power.supported !== "boolean") return "unknown";
  // 対応していない環境では、窓の表示状態による従来の休止を使う。
  if (!power.supported) return;
  if (power.locked === true) return "locked";
  if (power.locked !== false) return "unknown";
  if (policy.pauseSaving && power.saving !== false) return power.saving === true ? "saving" : "unknown";
  if (policy.pauseBattery && power.battery !== false) return power.battery === true ? "battery" : "unknown";
}

export async function backgroundPower(): Promise<Power | null> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<Power>("background_power");
  } catch (error) {
    console.warn("PCの電源状態を確認できませんでした", error);
    return null;
  }
}

// 許可の単位は作業場所、元の枝、取得先とその枝。場所の照合用の値は Rust 側で作り、URL は渡さない。
export type FetchGrant = { workspace: string; local: string; remote: string; branch: string; location: string };
const readable = (text: unknown): text is string => typeof text === "string" && !!text.trim() &&
  !/[\p{Cc}\p{Cf}\uFFFD]/u.test(text);

function validTarget(value: unknown): value is FetchGrant {
  if (!value || typeof value !== "object") return false;
  const item = value as FetchGrant;
  return readable(item.workspace) && readable(item.local) && readable(item.remote) && readable(item.branch) &&
    typeof item.location === "string" && /^[a-f0-9]{64}$/.test(item.location);
}

export function grantFor(workspace: string, plan?: RemoteStart | null): FetchGrant | undefined {
  if (!plan?.current || !plan.from?.reference?.startsWith("refs/heads/")) return;
  const item = { workspace, local: plan.from.reference.slice("refs/heads/".length), remote: plan.remote,
    branch: plan.branch, location: plan.location };
  return validTarget(item) ? item : undefined;
}

export function grants(settings: Pick<AppSettings, "backgroundGit">): FetchGrant[] {
  if (!Array.isArray(settings.backgroundGit)) return [];
  return settings.backgroundGit.filter(validTarget);
}

export function granted(settings: Pick<AppSettings, "backgroundGit">, workspace: string | null) {
  const found = grants(settings).filter((item) => item.workspace === workspace);
  return found.length === 1 ? found[0] : undefined;
}

export function sameGrant(left: FetchGrant | undefined, right: FetchGrant | undefined) {
  return !!left && !!right && left.workspace === right.workspace && left.local === right.local &&
    left.remote === right.remote && left.branch === right.branch && left.location === right.location;
}

export function replaceGrant(settings: Pick<AppSettings, "backgroundGit">, workspace: string, next?: FetchGrant) {
  const rest = grants(settings).filter((item) => item.workspace !== workspace);
  if (next && next.workspace === workspace && validTarget(next)) rest.push(next);
  return rest.length ? rest : undefined;
}
