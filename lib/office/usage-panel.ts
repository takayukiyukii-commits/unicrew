import type { ProviderState } from "../provider-registry";
import type { CliEntry } from "../tauri";
import type { Provider } from "../types";
import { QUOTA_PROVIDERS, quotaProvider, type Reading } from "./account-usage";
import { agentTitle, knownAgent } from "./agents";
import type { OfficeKey } from "./i18n";
import { readLimits } from "./usage";

/** AI の接続の状態。key＝契約ではなく API キーで使っている。 */
export type Connection = ProviderState | "key";
export type Connections = Partial<Record<Provider, Connection>>;
export type UsageTarget = {
  provider: Provider; profile?: string; name?: string; key: string;
  /** ask＝残りを公式 CLI に聞く、wait＝つながっているかを調べている、login＝まだログインしていない、missing＝この PC に入っていない、
   *  none＝契約の枠が無い使い方、unsupported＝聞く方法が無い、wsl＝WSL の中 */
  method: "ask" | "wait" | "login" | "missing" | "none" | "unsupported" | "wsl";
};
export type UsageRow = Reading & { at: number };
export type Report = { at: number; rows: Reading[] };
/** 最後に聞いた結果。failed＝一時的に聞けなかった、none＝契約の枠が無い、login＝まだログインしていない */
export type Problem = "failed" | "none" | "login";
export type Checked = { busy?: true; report?: Report; problem?: Problem };

/**
 * 使用量を出す接続。残りを聞ける AI は、この PC に入っていれば出し、ほかの AI は、staff（この会話の担当）にいるときだけ出す。
 * 表示名が同じでも、照会先を混ぜない。
 */
export function usageTargets(profiles: CliEntry[], staff: Provider[], wsl: boolean, states: Connections): UsageTarget[] {
  const used = new Set(staff.filter(knownAgent));
  return [...new Set<Provider>([...QUOTA_PROVIDERS, ...used])].flatMap((provider) => {
    const state = states[provider], known = !!state && state !== "unknown";
    const inside = provider === "codex" && wsl;
    // 入っていない・ログインしていないと分かっている AI には聞かない。調べ終わるまで待つ
    const place = !state ? "wait" : state === "not_installed" ? "missing" : "ask";
    const own: UsageTarget = { provider, key: provider + "/default", method: !quotaProvider(provider) ? "unsupported" :
      inside ? "wsl" : state === "key" ? "none" : state === "needs_login" ? "login" : place };
    return [
      // 調べ終わるまでと、入っていない AI は、この会話で使っているときだけ出す
      ...(used.has(provider) || (known && state !== "not_installed") ? [own] : []),
      ...profiles.filter((entry) => entry.provider === provider).map((entry): UsageTarget => ({
        provider, profile: entry.id, name: entry.name, key: provider + "/" + entry.id,
        // 登録した Antigravity の接続は、契約ではなく従量の Google 接続。
        // 実行ファイルを自分で選んでいない接続は、この PC に入っている CLI を使う。ログインは接続ごとなので、聞いて確かめる
        method: provider === "antigravity" ? "unsupported" : inside ? "wsl" : entry.custom ? "ask" : place,
      })),
    ];
  });
}

/** 登録した接続の名前。同じ名前が2つあれば番号を付ける。 */
export function connectionName(target: UsageTarget, all: UsageTarget[]): string | undefined {
  if (!target.profile) return;
  const twins = all.filter((item) => item.name === target.name && item.provider === target.provider);
  return target.name + (twins.length > 1 ? ` (${twins.indexOf(target) + 1})` : "");
}

const order = (a: Reading, b: Reading) => Number(!!a.extra) - Number(!!b.extra) ||
  (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || Number(!!a.name) - Number(!!b.name);

/**
 * 画面に出す枠。聞いた値に、その後の会話の返答で届いた値（limits）を枠ごとに重ねる。
 * 聞いた時刻や、ログインが替わった時刻（since）より前に会話で届いた値は、いまの契約の物とは限らないので使わない。
 * 次の期間に移った枠は、聞き直すまで出さない。
 */
export function panelRows(target: UsageTarget, limits: unknown, checked: Checked | undefined, now: number, since = 0): UsageRow[] {
  const { method } = target, { report, problem } = checked ?? {};
  if ((method !== "ask" && method !== "wait") || problem === "none" || problem === "login") return [];
  const asked = report && report.at <= now ? report : undefined, from = Math.max(since, asked?.at ?? 0);
  const rows: UsageRow[] = asked ? asked.rows.map((row) => ({ ...row, at: asked.at })) : [];
  for (const limit of readLimits(limits)) {
    if ((limit.source ?? "claude") !== target.provider || limit.cliProfile !== target.profile || limit.at > now || limit.at <= from) continue;
    const minutes = limit.window === "five_hour" ? 300 : 10_080;
    const index = rows.findIndex((row) => row.minutes === minutes && !row.name && !row.extra);
    const row = { minutes, resetsAt: limit.resetsAt, remaining: (1 - limit.utilization) * 100, at: limit.at };
    if (index < 0) rows.push(row);
    else rows[index] = row;
  }
  return rows.filter((row) => row.resetsAt === undefined || row.resetsAt > now).sort(order);
}

/** 残りを出せない理由、または出している値が古い理由。problem は、最後に聞いたときの結果。 */
export function usageNote({ method }: UsageTarget, problem: Problem | undefined, shown: boolean): OfficeKey | undefined {
  if (method === "wsl") return "codexPlace.limits";
  if (method === "unsupported") return "usagePanel.unsupported";
  if (method === "missing") return "usagePanel.missing";
  if (method === "login" || problem === "login") return "usagePanel.login";
  if (method === "none" || problem === "none") return "usagePanel.none";
  if (problem) return shown ? "usagePanel.stale" : "quota.error";
  return shown ? undefined : "quota.busy";
}

type Translate = (key: OfficeKey, vars?: Record<string, string | number>) => string;

/** 枠の名前。「5時間の枠」「週間の枠 · Opus」など。 */
export function windowName({ minutes, name, extra }: Reading, t: Translate): string {
  const days = minutes && minutes / 1440, hours = minutes && minutes / 60;
  const base = extra ? t("usagePanel.extra") : !minutes || !days || !hours ? t("usagePanel.limit") :
    days === 7 ? t("usagePanel.week") : days >= 28 && days <= 31 ? t("usagePanel.month") :
    Number.isInteger(days) ? t("usagePanel.days", { n: days }) :
    Number.isInteger(hours) ? t("usagePanel.hours", { n: hours }) : t("usagePanel.minutes", { n: minutes });
  return name ? base + " · " + name : base;
}

/** AI の名前と、登録した接続の名前。 */
export const targetName = (target: UsageTarget, all: UsageTarget[]) =>
  [agentTitle(target.provider), connectionName(target, all)].filter(Boolean).join(" · ");

export function resetIn(ms: number, ja: boolean) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const mins = Math.floor(ms / 60000);
  if (!mins) return ja ? "1分未満" : "<1m";
  const d = Math.floor(mins / 1440), h = Math.floor(mins / 60) % 24, m = mins % 60;
  return [d && d+(ja ? "日" : "d"), h && h+(ja ? "時間" : "h"), !d && m && m+(ja ? "分" : "m")]
    .filter(Boolean).join(ja ? "" : " ");
}
