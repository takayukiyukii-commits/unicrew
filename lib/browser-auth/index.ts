// AI と共有してよい要求はこの4項目だけ。結果に生の IPC 応答やエラーを付け足さない。
export type LoginRequest = { site: string; profile: string; job: string; connectionID: string };
export type LoginResult = { status: "success" | "waiting" | "failed" | "stopped" };
export type LoginPhase = "idle" | "restarted" | "approval" | "opening" | "manual" | "reading"
  | "lockedOrDenied" | "setupRequired" | "unavailable" | "unsupportedForm" | "verify" | "ready"
  | "cancelled" | "moved" | "expired" | "revoked" | "failed";

export function loginState(phase: LoginPhase): LoginResult["status"] {
  switch (phase) {
    case "ready": return "success";
    case "approval": case "opening": case "manual": case "reading": case "lockedOrDenied":
    case "setupRequired": case "unavailable": case "unsupportedForm": case "verify": return "waiting";
    case "restarted": case "idle": case "cancelled": case "moved": case "expired": case "revoked": return "stopped";
    default: return "failed";
  }
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function validSite(site: string) {
  try {
    const parsed = new URL(site);
    return site.length <= 300 && parsed.protocol === "https:" && site === parsed.origin
      && !/(?:^|\.)localhost$|\.$/.test(parsed.hostname);
  } catch { return false; }
}

function scoped(request: LoginRequest): LoginRequest {
  const { site, profile, job, connectionID } = request;
  if (!validSite(site) || !uuid.test(job) || !uuid.test(connectionID) ||
      !(profile === "work" || profile === "default" || (profile.startsWith("p-") && uuid.test(profile.slice(2))))) {
    throw new Error("BROWSER_AUTH_INVALID");
  }
  return { site, profile, job, connectionID };
}

async function result(command: "request_login" | "browser_auth_status", request: LoginRequest): Promise<LoginResult> {
  try {
    const input = scoped(request);
    const { invoke } = await import("@tauri-apps/api/core");
    const { status } = await invoke<LoginResult>(command, { request: input });
    if (status === "success" || status === "waiting" || status === "stopped") return { status };
  } catch {
    // 任意の例外メッセージを AI 側へ渡さない。
    return { status: "failed" };
  }
  return { status: "failed" };
}

export function requestLogin(request: LoginRequest) {
  return result("request_login", request);
}

export function loginStatus(request: LoginRequest) {
  return result("browser_auth_status", request);
}

export async function stopLogin(job: string) {
  if (!uuid.test(job)) throw new Error("BROWSER_AUTH_INVALID");
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke<void>("browser_auth_stop", { job });
}

export async function onLoginChange(receive: () => void): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen("browser-auth://change", () => receive());
}

// ここからは本人用の画面だけで使う。保管庫・項目の一覧を検索する入口は設けない。
export type LoginAccount = {
  request: LoginRequest;
  label: string;
  loginPath: string;
  onePassword: boolean;
  phase: LoginPhase;
  attempt: string | null;
  expiresAt: number | null;
};

export type LoginRegistration = Omit<LoginRequest, "connectionID"> & {
  label: string;
  loginPath: string;
  item: { account: string; vault: string; item: string } | null;
};

export type OwnerAction =
  | { action: "approve"; attempt: string; jobLabel: string; profileLabel: string }
  | { action: "focus" | "fill" | "finish" | "cancel"; attempt: string }
  | { action: "reassign"; request: LoginRequest; job: string }
  | { action: "revoke" | "erase"; request: LoginRequest };

export async function accounts() {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<LoginAccount[]>("browser_auth_accounts");
}

export async function loginConnections(site: string, job: string): Promise<LoginRequest[]> {
  if (!validSite(site) || !uuid.test(job)) return [];
  return (await accounts()).filter(a => a.phase !== "revoked" && a.request.site === site && a.request.job === job).map(a => scoped(a.request));
}

export async function registerConnection(registration: LoginRegistration): Promise<LoginRequest> {
  const { invoke } = await import("@tauri-apps/api/core");
  return scoped(await invoke<LoginRequest>("browser_auth_register", { registration }));
}

export async function ownerAction(operation: OwnerAction) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke<void>("browser_auth_action", { operation });
}

export async function checkCli(choose: boolean) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string | null>("browser_auth_cli", { choose });
}
