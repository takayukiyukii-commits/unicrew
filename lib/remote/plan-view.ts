/**
 * 端末接続の台数の表示（設計 10 章）。本人の部屋から届く「いまの台数と区分」を、画面に出す文に直す。
 * - RUNner を有料で使っている：分母を出さず、「20台まで」（1人がサインインしたままにできる台数。決めているのは UNIHUB の unichat_unicrew_connect）と書く
 * - 無料の扱い：「n/上限 台」。いっぱいのときは、外す案内を主に出す（RUNner の 1 行は添えるだけ）
 * - 有料の利用が終わって上限を超えているとき：「使う PC を選んでください」と選ぶ場所（登録は消えない・作業は止まらない）
 * 値は UNIHUB を通して中継から届く。開発用の門では模擬の値。
 */
export type RelayPlan = { pcs: number; limit: number | null; runner: boolean; choose: boolean };
export type PlanLine = { key: string; args?: Record<string, string | number> };
export type PlanView = { runner: boolean; state: "open" | "ok" | "full" | "choose"; lines: PlanLine[] };

const whole = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** 形の合う値だけを受け取る（合わなければ undefined＝何も出さない） */
export function planOf(raw: unknown): RelayPlan | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (!whole(r.pcs, 0, 1000) || typeof r.runner !== "boolean" || typeof r.choose !== "boolean") return undefined;
  if (r.limit !== null && !whole(r.limit, 1, 100)) return undefined;
  // RUNner 利用中は上限なし。無料の扱いには上限がある。食い違う値は出さない
  if (r.runner ? r.limit !== null || r.choose : r.limit === null) return undefined;
  return { pcs: r.pcs, limit: r.limit, runner: r.runner, choose: r.choose };
}

export function planView(plan: RelayPlan): PlanView {
  if (plan.runner || plan.limit === null) {
    return { runner: true, state: "open", lines: [{ key: "devices.planRunner" }, { key: "devices.planCountOpen", args: { count: plan.pcs } }] };
  }
  const count: PlanLine = { key: "devices.planCount", args: { count: plan.pcs, limit: plan.limit } };
  if (plan.choose || plan.pcs > plan.limit) {
    return { runner: false, state: "choose", lines: [count, { key: "devices.planChoose", args: { limit: plan.limit } }, { key: "devices.planChooseNote", args: { limit: plan.limit } }] };
  }
  if (plan.pcs === plan.limit) {
    return { runner: false, state: "full", lines: [count, { key: "devices.planFull", args: { next: plan.limit + 1 } }, { key: "devices.planFullNote" }] };
  }
  return { runner: false, state: "ok", lines: [count] };
}
