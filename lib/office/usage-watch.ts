import { useEffect, useMemo, useSyncExternalStore } from "react";
import { probeForChat } from "../provider-probe";
import { loadSettings } from "../storage";
import { accountUsage, cliProfiles, isTauri, listenCodexInstallProgress, listenInstallProgress, type CliEntry } from "../tauri";
import type { Provider } from "../types";
import { QUOTA_PROVIDERS, quotaProvider, readQuota } from "./account-usage";
import { availableCliEntries } from "./cli-profile";
import { savedCodexPlace } from "./codex-place";
import { usageTargets, type Checked, type Connections, type Problem, type UsageTarget } from "./usage-panel";

/**
 * 契約の残りを、使用量の画面を開いている間だけ自動で聞き直す。
 * どの画面から開いても値は1つで、同じ接続に重ねて聞かない。会話や作業ファイルは渡さない。
 */

/** 聞き直す間隔。枠が次の期間に移ったら、それより早く聞く。 */
const EVERY_MS = 5 * 60_000;
const SOON_MS = 60_000;
const TICK_MS = 15_000;
/** 最後にログインが替わった時刻。会話の記録は残るので、アプリを開き直しても覚えておく。 */
const SINCE = "unicrew.usage.since.v1";

export interface UsageState {
  /** 登録した接続。読み終わるまで undefined */
  profiles?: CliEntry[];
  /** 登録した接続を読めなかった */
  missing?: true;
  states: Connections;
  checked: Record<string, Checked>;
  /** 登録した接続と、どの AI がつながっているかを調べ終わった */
  ready?: true;
  /** これより前に会話で届いた残りは、前のログインの物なので出さない */
  since?: number;
  now: number;
}
interface View { staff: Provider[]; wsl: boolean }

const empty: UsageState = { states: {}, checked: {}, now: 0 };
let state = empty;
const listeners = new Set<() => void>();
const views = new Set<View>();
/** つながっている AI を調べている間の、スマホからの読み取り。この PC の窓が隠れていても聞く。 */
const calls = new Set<View>();
const plans = new Map<string, { next: number; fails: number; at: number; asking?: Promise<void> }>();
/** ログインが替わるたびに進める。前のログインの答えは使わない。 */
let era = 0;
let preparing: Promise<void> | undefined;
let preparedAt = -Infinity;
/** つながりを調べ始めるたびと、前の結果を捨てるたびに進める。古い調べの答えは使わない。 */
let round = 0;
/** つながりの結果が変わる設定。Claude を API キーで使うか、Codex をどこで動かすか。 */
const setup = () => ({ claude: loadSettings().authMode === "apikey", codex: savedCodexPlace() });
let known: ReturnType<typeof setup> | undefined;
let listening = false;
let ticker: ReturnType<typeof setInterval> | undefined;

function change(patch: Partial<UsageState>) {
  state = { ...state, ...patch };
  for (const tell of listeners) tell();
}
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => { listeners.delete(tell); };
};

/** 登録した接続と、どの AI がつながっているかを読む。 */
function prepare(): Promise<void> {
  if (preparing) return preparing;
  const mine = ++round, key = setup().claude;
  const put = (patch: Partial<UsageState>) => { if (mine === round) { change(patch); askViews(); } };
  const work = Promise.all([
    cliProfiles({ action: "list" }).then(availableCliEntries).then(
      (profiles) => put({ profiles, missing: undefined }), () => put({ profiles: state.profiles ?? [], missing: true })),
    ...QUOTA_PROVIDERS.map(async (provider) => {
      const found = provider === "claude" && key ? "key" as const
        : await probeForChat(provider).catch(() => "unknown" as const);
      // 今回だけ調べられなかった AI は、前に分かった結果を残す
      if (found !== "unknown" || !state.states[provider]) put({ states: { ...state.states, [provider]: found } });
    }),
  ]).then(() => {
    if (mine !== round) return;
    preparedAt = Date.now();
    change({ ready: true });
  }).finally(() => {
    if (preparing === work) preparing = undefined;
  });
  return preparing = work;
}

/** ids の AI は、つながりの前の結果を捨てて調べ直す。ログインは替わっていないので、前に聞いた残りは残す。 */
function recheck(ids: readonly Provider[]) {
  round++;
  preparing = undefined;
  for (const [key, plan] of plans) if (!plan.asking && ids.some((id) => key.startsWith(id + "/"))) plans.delete(key);
  change({ ready: undefined, states: { ...state.states, ...Object.fromEntries(ids.map((id) => [id, undefined])) } });
  if (views.size || calls.size) void prepare();
}

/** 使い始めに呼ぶ。設定を替えた AI は調べ直す。CLI を入れ終わったときも、次の時刻を待たない。 */
function follow() {
  const next = setup(), before = known;
  known = next;
  const changed = (["claude", "codex"] as const).filter((id) => before && before[id] !== next[id]);
  if (changed.length) recheck(changed);
  if (listening) return;
  listening = true;
  // 入れた直後は、置き終わるまで少し間を空ける（設定の一覧と同じ）
  const done = (id: Provider) => ({ onDone: (ok: boolean) => { if (ok) setTimeout(recheck, 500, [id]); } });
  void listenInstallProgress(done("claude"));
  void listenCodexInstallProgress(done("codex"));
}

function ask(target: UsageTarget): Promise<void> {
  const { key, provider, profile } = target;
  const plan = plans.get(key) ?? { next: 0, fails: 0, at: 0 };
  if (plan.asking || !quotaProvider(provider)) return plan.asking ?? Promise.resolve();
  plans.set(key, plan);
  const mine = era;
  const put = (value: Checked) => { if (mine === era) change({ now: Date.now(), checked: { ...state.checked, [key]: value } }); };
  put({ ...state.checked[key], busy: true });
  return plan.asking = (async () => {
    try {
      const raw = await accountUsage(provider, profile), at = Date.now(), rows = readQuota(raw, at);
      const reset = Math.min(...rows.map((row) => row.resetsAt ?? Infinity));
      plan.fails = 0;
      plan.next = Math.min(at + EVERY_MS, Math.max(at + SOON_MS, reset + 5_000));
      put({ report: { at, rows } });
    } catch (error) {
      const why = error instanceof Error ? error.message : error;
      const problem: Problem = why === "QUOTA_NONE" ? "none" : why === "QUOTA_LOGIN" ? "login" : "failed";
      // 早めに聞き直すのは、一時的に聞けなかったときだけ
      plan.next = Date.now() + (problem === "failed" ? Math.min(EVERY_MS, SOON_MS * 2 ** plan.fails++) : EVERY_MS);
      put(problem === "failed" ? { report: state.checked[key]?.report, problem } : { problem });
    } finally {
      plan.asking = undefined;
      plan.at = Date.now();
    }
  })();
}

const targetsOf = ({ staff, wsl }: View, { profiles, states } = state) => usageTargets(profiles ?? [], staff, wsl, states);
/** 聞く時刻になった接続に聞く。いま聞いている分も含めて、答えを待てる形で返す。 */
function askDue(list: View[]) {
  const due = new Map(list.flatMap((view) => targetsOf(view)).map((target) => [target.key, target]));
  return [...due.values()].flatMap((target) => {
    const plan = plans.get(target.key);
    return target.method === "ask" && (!plan || plan.asking || plan.next <= Date.now()) ? [ask(target)] : [];
  });
}
/** 画面に見えている間と、スマホが待っている間だけ聞く。 */
function askViews() {
  askDue([...(document.hidden ? [] : views), ...calls]);
}
function tick() {
  if (document.hidden) return;
  change({ now: Date.now() });
  follow();
  if (Date.now() - preparedAt >= EVERY_MS) void prepare();
  askViews();
}
/**
 * 画面を開いた・戻った。つながりの調べ直しと、前に読めなかった所の聞き直しは、次の時刻を待たずに行う。
 * 直前に済んだ分は、画面を行き来するたびには繰り返さない（ログインや設定を替えた・CLI を入れたあとは、前の結果を捨ててあるので、すぐ調べる）。
 */
function reopen() {
  const now = Date.now();
  for (const [key, plan] of plans) if (!plan.asking && state.checked[key]?.problem && now - plan.at >= SOON_MS) { plan.next = 0; plan.fails = 0; }
  if (!state.ready || now - preparedAt >= SOON_MS) void prepare();
}

function watchUsage(view: View) {
  change({ now: Date.now() });
  if (!isTauri()) return () => {};
  follow();
  views.add(view);
  reopen();
  askViews();
  if (!ticker) {
    ticker = setInterval(tick, TICK_MS);
    document.addEventListener("visibilitychange", tick);
  }
  return () => {
    views.delete(view);
    if (views.size) return;
    clearInterval(ticker);
    ticker = undefined;
    document.removeEventListener("visibilitychange", tick);
  };
}

/** 使用量の画面が使う。on の間、staff の AI と、この PC につないである AI の残りを自動で聞き直す。 */
export function useUsage(staff: Provider[], wsl: boolean, on: boolean) {
  const now = useSyncExternalStore(subscribe, () => state, () => empty);
  const names = [...new Set(staff)].sort().join();
  const view = useMemo((): View => ({ staff: names ? names.split(",") as Provider[] : [], wsl }), [names, wsl]);
  useEffect(() => on ? watchUsage(view) : undefined, [on, view]);
  return { ...now, since: signedAt(), targets: useMemo(() => targetsOf(view, now), [view, now]) };
}

/**
 * スマホに返す分。新しい値があればすぐ、無ければ聞いて、limit までに届いた分を返す。
 * more＝まだ答えを待っている接続がある（少し後に呼び直すと届く）。PC の画面は開いていなくてよい。
 */
export async function usageNow(staff: Provider[], wsl: boolean, limit = 2_000) {
  const view = { staff, wsl };
  follow();
  let timer: ReturnType<typeof setTimeout> | undefined, more = true;
  const work = (async () => {
    const first = askDue([view]);
    if (!state.ready || Date.now() - preparedAt >= EVERY_MS) {
      // 1つの AI の調べ物が長引いても、つながっていると分かった AI から先に聞く（askViews）
      calls.add(view);
      try { await prepare(); } finally { calls.delete(view); }
    }
    await Promise.all([...first, ...askDue([view])]);
    more = !state.ready;
  })();
  await Promise.race([new Promise<void>((done) => { timer = setTimeout(done, limit); }), work]);
  clearTimeout(timer);
  return { targets: targetsOf(view), checked: state.checked, since: signedAt(), more };
}

function signedAt(): number {
  try {
    const at = Number(localStorage.getItem(SINCE));
    return at <= Date.now() ? at : 0;
  } catch { return 0; }
}

/** ログインやログアウトの後に呼ぶ。前のログインの残りは出さない。 */
export function forgetUsage() {
  try { localStorage.setItem(SINCE, String(Date.now())); } catch { /* 保存できなくても、聞いた値が届けば入れ替わる */ }
  era++;
  plans.clear();
  change({ profiles: undefined, missing: undefined, checked: {} });
  recheck(QUOTA_PROVIDERS);
}
