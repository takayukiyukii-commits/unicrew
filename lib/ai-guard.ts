"use client";

/**
 * AIの守り（AI 専用の部屋と、通信の記録）の画面側の入口。
 * 中身は Rust（src-tauri/src/egress.rs・vm.rs）。ここは呼び出しと、利用者の選択の保存だけ。
 */

const ROOM_KEY = "unicrew.aiRoom.enabled.v1";

/** 部屋で動かせる AI（いまは Claude Code と Codex） */
export const ROOM_PROGRAMS = ["claude", "codex"] as const;

export function loadRoomEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(ROOM_KEY) === "1";
  } catch {
    return false;
  }
}

/** 保存できたら true。保存できなかったのに画面だけオンにすると、次の AI が PC の上で動く */
export function saveRoomEnabled(on: boolean): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (on) localStorage.setItem(ROOM_KEY, "1");
    else localStorage.removeItem(ROOM_KEY);
    return loadRoomEnabled() === on;
  } catch {
    return false;
  }
}

/** 起動するプログラムの名前から、部屋で動かす対象かを決める（パス・拡張子つきでも読む）。 */
export function roomProgramOf(program: string): (typeof ROOM_PROGRAMS)[number] | null {
  const base = program.split(/[\\/]/).pop()?.toLowerCase().replace(/\.(exe|cmd|ps1|bat)$/, "") ?? "";
  return (ROOM_PROGRAMS as readonly string[]).includes(base) ? (base as (typeof ROOM_PROGRAMS)[number]) : null;
}

/** 部屋に入れるかの判断（純粋な関数・試験あり）。 */
/**
 * 部屋で動かす対象か。作業フォルダの有無は見ない（無いときは起動を断る＝PC の上で黙って動かさない）。
 */
export function shouldUseRoom(opts: { enabled: boolean; isWindows: boolean; program: string; cwd?: string | null }): boolean {
  return opts.enabled && opts.isWindows && roomProgramOf(opts.program) !== null;
}

export type EgressMode = "record" | "allowlist" | "off";

export interface HostStat {
  tag: string;
  host: string;
  count: number;
  blocked: number;
  /** 決め方に関係なく止めた回数（PC の中など）。「通す」を押しても通らない */
  fixed?: number;
  /** 社内の番号なので止めた回数（「社内の行き先」に足すと通る） */
  lan?: number;
  /** この行き先を通している「社内の行き先」（あれば「止める」ではなく「社内の行き先から外す」を出す） */
  lan_via?: string[];
  sent: number;
  received: number;
  last_ts: number;
}

export interface EgressEvent {
  ts: number;
  tag: string;
  host: string;
  port: number;
  allowed: boolean;
  sent: number;
  received: number;
  duration_ms: number;
  note?: string;
}

export interface EgressOverview {
  running: boolean;
  disabled_reason: string | null;
  port: number;
  mode: EgressMode;
  allow: string[];
  /** 部屋の AI に使わせる社内の行き先（名前・番号・範囲） */
  lan?: string[];
  hosts: HostStat[];
  recent: EgressEvent[];
  log_dir: string | null;
}

export interface RoomStatus {
  supported: boolean;
  wsl_ok: boolean;
  exists: boolean;
  ready: boolean;
  in_use: boolean;
  name: string;
  location: string | null;
  message: string;
}

export interface LaunchSpec {
  program: string;
  args: string[];
  work_dir: string;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export const egressOverview = () => invoke<EgressOverview>("egress_overview");
export const egressSetMode = (mode: EgressMode) => invoke<void>("egress_set_mode", { mode });
export const egressAllowHost = (host: string) => invoke<void>("egress_allow_host", { host });
export const egressRemoveHost = (host: string) => invoke<void>("egress_remove_host", { host });
export const egressResetAllow = () => invoke<void>("egress_reset_allow");
export const egressLanAdd = (entry: string) => invoke<void>("egress_lan_add", { entry });
export const egressLanRemove = (entry: string) => invoke<void>("egress_lan_remove", { entry });
export const egressClear = () => invoke<void>("egress_clear");
export const roomStatus = () => invoke<RoomStatus>("room_status");
export const roomCreate = () => invoke<RoomStatus>("room_create");
export const roomInstallWsl = () => invoke<void>("room_install_wsl");
export const roomRemove = () => invoke<void>("room_remove");
export const roomPrepare = (workspace: string, program: string, args: string[]) =>
  invoke<LaunchSpec>("room_prepare", { workspace, program, args });

/** 名札を、画面に出す名前にする。 */
export function tagLabel(tag: string, lang: "ja" | "en" = "ja"): string {
  const room = tag.startsWith("room-");
  const base = room ? tag.slice(5) : tag;
  const names: Record<string, string> = {
    claude: "Claude",
    codex: "Codex",
    gemini: "Gemini CLI",
    grok: "Grok CLI",
    pi: "Pi",
    muse: "Muse Code",
    fx: "fx",
    opencode: "OpenCode",
    qwen: "Qwen Code",
    kimi: "Kimi Code CLI",
    goose: "Goose",
    agy: "Antigravity",
    terminal: lang === "ja" ? "ターミナル" : "Terminal",
    selftest: lang === "ja" ? "部屋の確かめ" : "Room check",
    other: lang === "ja" ? "そのほかの道具" : "Other tools",
  };
  const name = names[base] ?? base;
  return room ? (lang === "ja" ? `${name}（部屋の中）` : `${name} (in room)`) : name;
}

/** 量を読みやすくする（1.2 MB など）。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
