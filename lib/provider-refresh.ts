import { assessProvider, geminiLogin, parseVersion, PROVIDERS, type ProviderAssessment } from "./provider-registry";
import type { CliVersionInfo, AcpCliProvider, AcpCliStatus, AntigravityStatus, ClaudeStatus, CodexStatus, GeminiStatus } from "./tauri";

export const CHECK_MINUTES = [1, 5, 15, 30, 0] as const;
export type CheckMinutes = typeof CHECK_MINUTES[number];
export function checkMinutes(value: unknown): CheckMinutes {
  return CHECK_MINUTES.find((n) => value === n) ?? 5;
}

// 設定の一覧と各 AI の詳細は同じ確認結果を使う。調べられなかった AI は数に入れない。
export function summarizeStatuses(claude: ClaudeStatus | null, codex: CodexStatus | null, gemini: GeminiStatus | null,
  acp: Record<AcpCliProvider, { status: AcpCliStatus | null }>, antigravity: AntigravityStatus | null = null): ProviderAssessment[] {
  return PROVIDERS.map(({ id }) => {
    const s = id === "claude" ? claude : id === "codex" ? codex : id === "gemini" ? gemini : id === "antigravity" ? antigravity : acp[id].status;
    if (!s || typeof s.installed !== "boolean") return assessProvider(id, null);
    return assessProvider(id, {
      installed: s.installed, version: s.version,
      loggedIn: id === "gemini" ? geminiLogin(s as GeminiStatus) : id === "antigravity" ? (s as AntigravityStatus).logged_in
        : "logged_in" in s ? s.logged_in === true : undefined,
    });
  });
}

// 一度に一組だけ調べる。導入完了や再表示の通知が重なったら、最後にもう一度だけ取り直す。
export function providerChecks(check: (versions: boolean) => Promise<void>) {
  let active: Promise<void> | undefined;
  let requested: "all" | "local" | undefined;
  const request = (versions: boolean, repeat: boolean) => {
    if (active) {
      if (versions) requested = "all";
      else if (repeat) requested ??= "local";
      return active;
    }
    const run = async () => {
      try {
        do {
          requested = undefined;
          await Promise.resolve().then(() => check(versions));
          versions = requested === "all";
        } while (requested);
      } finally {
        active = undefined;
      }
    };
    active = run();
    return active;
  };
  return {
    refresh: () => request(true, true),
    local: () => request(false, false),
    afterLogin: () => request(false, true),
  };
}

// 非表示の間の回数をためない。戻ったとき、間隔を過ぎていれば一度だけ調べる。
export function scheduleProviderCheck(minutes: CheckMinutes, checkedAt: number, check: () => void,
  allow?: () => Promise<boolean>) {
  if (!minutes) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  let checking = false;
  const schedule = () => {
    clearTimeout(timer);
    if (finished || checking || document.hidden) return;
    const interval = minutes * 60_000;
    const delay = Math.max(0, interval - Math.max(0, Date.now() - checkedAt));
    timer = setTimeout(tick, delay);
  };
  const tick = async () => {
    if (document.hidden || finished || checking) return;
    if (allow) {
      checking = true;
      let enabled = false;
      try {
        enabled = await allow();
      } catch (error) {
        console.warn("自動確認を見合わせました", error);
      } finally {
        checking = false;
      }
      if (finished || document.hidden) return;
      if (!enabled) {
        timer = setTimeout(tick, Math.min(minutes * 60_000, 300_000));
        return;
      }
    }
    finished = true;
    check();
  };
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return () => {
    finished = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", schedule);
  };
}

// 最新版の問い合わせが遅れて届いても、手元の版が変わっていたら更新ボタンを出さない。
export function appliesToInstalled(info: CliVersionInfo, status: ClaudeStatus | CodexStatus) {
  const current = parseVersion(info.current);
  return status.installed && info.update_available && !!current && current === parseVersion(status.version);
}

// 本体から返事が届かない場合も、ほかの AI の表示を止めない。
// 同じ確認が残っている間は、再試行で未終了の処理を増やさない。
export function statusReader() {
  const active = new Map<string, Promise<unknown>>();
  return <T>(name: string, read: () => Promise<T>): Promise<T> => {
    const pending = active.get(name);
    if (pending) return pending as Promise<T>;
    const result = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("PROVIDER_STATUS_TIMEOUT")), 20_000);
      const release = () => {
        clearTimeout(timer);
        active.delete(name);
      };
      void Promise.resolve().then(read).then(
        (value) => { release(); resolve(value); },
        (error) => { release(); reject(error); },
      );
    });
    active.set(name, result);
    return result;
  };
}
