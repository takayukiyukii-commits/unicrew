import { terminalCliById } from "../terminal-clis";
import { HIDDEN_PROVIDERS, PROVIDER_LABELS, type Provider } from "../types";
import type { Office, Staff } from "./types";

export function knownAgent(value: unknown): value is Provider {
  return typeof value === "string" && Object.hasOwn(PROVIDER_LABELS, value) && !HIDDEN_PROVIDERS.has(value as Provider);
}

export function agentTitle(value: unknown, unknown = "—"): string {
  return knownAgent(value) ? terminalCliById(value)?.label ?? PROVIDER_LABELS[value] : unknown;
}

// 表示のための番号。削除した番号を別の相手に渡さず、割り当てを戻した時も別の宛先にする。
export function numberAgents(office: Office): Office {
  const counters = { ...office.agentNumbers };
  const used = new Set<string>();
  const staff = office.staff.map((s) => {
    const provider = knownAgent(s.provider) ? s.provider : "unknown";
    const assigned = s.assignment;
    const previous = counters[provider];
    const last = Number.isSafeInteger(previous) && previous! > 0 ? previous! : 0;
    const reuse = assigned?.provider === provider && Number.isSafeInteger(assigned.number) &&
      assigned.number > 0 && !used.has(provider + ":" + assigned.number);
    const number = reuse ? assigned.number : last + 1;
    counters[provider] = Math.max(last, number);
    used.add(provider + ":" + number);
    return reuse ? s : { ...s, assignment: { provider, number } };
  });
  if (staff.every((s, i) => s === office.staff[i]) &&
      Object.keys(counters).every((key) => counters[key] === office.agentNumbers?.[key])) return office;
  return { ...office, staff, agentNumbers: counters };
}

/** lead＝その時の取りまとめ役（名前の出し方だけに使う。照合は provider と number で行う） */
export type AgentStamp = { provider: Provider; number?: number; lead?: true };

export function agentStamp(office: Office, s: Staff): AgentStamp {
  const duplicate = office.staff.some((other) => other.id !== s.id && other.provider === s.provider);
  const number = duplicate ? s.assignment?.number ?? office.staff.filter((p) => p.provider === s.provider)
    .findIndex((p) => p.id === s.id) + 1 : undefined;
  return { provider: s.provider, ...(number ? { number } : {}), ...(s.lead ? { lead: true as const } : {}) };
}

/** 取りまとめ役の表示名。AI の正式な名前を括弧に入れる（例：Orchestrator(Claude)）。番号は付けない（1人だけ）。 */
export function leadTitle(provider: unknown, unknown = "—"): string {
  return knownAgent(provider) ? `Orchestrator(${agentTitle(provider)})` : unknown;
}

export function stampedName(stamp: AgentStamp | undefined, unknown = "—") {
  if (!stamp || !knownAgent(stamp.provider)) return unknown;
  if (stamp.lead === true) return leadTitle(stamp.provider, unknown);
  const n = stamp.number;
  return agentTitle(stamp.provider) + (n && Number.isSafeInteger(n) && n > 0 ? " " + n : "");
}

export function agentName(office: Office, s: Staff | undefined | null, unknown = "—") {
  return s ? stampedName(agentStamp(office, s), unknown) : unknown;
}

// 表示名・並び順とは別の固定宛先。古い会話にもともとある内部 ID は変えない。
export function agentAddress(s: Staff): string {
  if (!knownAgent(s.provider) || !s.id) return "";
  return encodeURIComponent(s.id) + "@" + s.provider + "." +
    (s.assignment?.provider === s.provider ? s.assignment.number : 0);
}

export function rosterKey(office: Office): string {
  return JSON.stringify(office.staff.map((s) => [agentAddress(s), s.lead, ...(s.cliProfile !== undefined ? [s.cliProfile] : [])]));
}

// 旧版の接続は人格指示や廃止した宛先を含み得る。履歴と接続番号は別に扱う。
export function agentSessionKey(office: Office, s: Staff): string {
  return JSON.stringify(["agents-v1", office.workspace, agentAddress(s), rosterKey(office), ...(s.cliProfile !== undefined ? [s.cliProfile] : [])]);
}

/**
 * 前の会話の続きから始めてよいか（同じ AI・同じ作業フォルダの印か）。
 * AI を足した・外した、別の AI に変えて何も渡さずに戻した（宛先の番号だけが変わる）なら続ける。
 * 名簿の変化は、次の依頼に決まりを付けて伝える（runner.ts の planSend）。
 */
export function sameSession(saved: string | undefined, key: string): boolean {
  if (saved === key) return true;
  const place = (text: string | undefined) => {
    try {
      const parts: unknown = JSON.parse(text ?? "");
      return Array.isArray(parts) && parts[0] === "agents-v1" && typeof parts[2] === "string"
        && (parts.length === 4 || (parts.length === 5 && typeof parts[4] === "string" && /^[0-9a-f]{64}$/.test(parts[4])))
        ? JSON.stringify([parts[1], parts[2].replace(/\.\d+$/, ""), parts[4]]) : null;
    } catch { return null; }
  };
  const now = place(key);
  return now !== null && now === place(saved);
}

// 依頼先を選ぶための定型の業務区分だけを共有する。個別に書いた手順や旧設定は載せない。
const TASKS = ["制作全般", "設計", "実装", "監査", "発信", "ページ制作", "調査と検索対策",
  "商品と教材", "使い心地の確認", "提案と顧客対応", "経理と書類", "動作確認", "説明書き", "調査",
  "構成", "執筆", "校閲", "デザイン設計", "組み立て"] as const;
export type TaskKind = typeof TASKS[number];

export const taskNames: Record<TaskKind, string> = {
  制作全般: "Production", 設計: "Planning and design", 実装: "Development", 監査: "Review",
  発信: "Publishing", ページ制作: "Web pages", 調査と検索対策: "Research and SEO", 商品と教材: "Products and courses",
  使い心地の確認: "Usability testing", 提案と顧客対応: "Proposals and support", 経理と書類: "Accounting and paperwork",
  動作確認: "Testing", 説明書き: "Documentation", 調査: "Research", 構成: "Outlining", 執筆: "Writing",
  校閲: "Editing", デザイン設計: "Design", 組み立て: "Page assembly",
};

export function taskLabel(s: Staff, locale: string): string {
  const kind = taskKind(s);
  return kind && locale === "en" ? taskNames[kind] : kind;
}

export function taskKind(s: Staff) {
  return s.taskKind && TASKS.includes(s.taskKind) ? s.taskKind : "";
}
