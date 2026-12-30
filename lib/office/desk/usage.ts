import type { Reads } from "../../remote/desk/contract";
import { getLocale } from "../../i18n";
import type { Provider } from "../../types";
import { quotaProvider } from "../account-usage";
import { knownAgent } from "../agents";
import { savedCodexPlace } from "../codex-place";
import { officeT, type OfficeKey } from "../i18n";
import { estimateCost, parsePrices, PRICE_KEY } from "../pricing";
import { readDeviceUsage } from "../store";
import { addTokenCounts, type TokenCounts } from "../usage";
import { parseOptions, readOptions, standard, usageView } from "../usage-options";
import { panelRows, targetName, usageNote, windowName } from "../usage-panel";
import { usageSelector } from "../usage-policy";
import { usageNow } from "../usage-watch";
import type { DeskSource } from "./source";
import { words } from "./text";

type Usage = Reads["usage.read"]["data"];
const TOKENS_MS = 7 * 86_400_000;
const MAX_MODELS = 40;

/** 直近7日間のトークンを、AI とモデルごとに。多い順。割合は、すべての費用が分かるときだけ付ける。 */
function recentTokens(now: number): Usage["tokens"] {
  const prices = parsePrices(localStorage.getItem(PRICE_KEY)) ?? {};
  const groups = new Map<string, TokenCounts & { provider: Provider; model?: string; usd: number | null }>();
  for (const row of usageView(readDeviceUsage()?.rows ?? [], now, parseOptions(readOptions()) ?? standard)) {
    if (!knownAgent(row.provider) || row.at <= now - TOKENS_MS || row.at > now) continue;
    const key = usageSelector(row), model = row.selection ?? row.model;
    const group = groups.get(key) ?? { provider: row.provider, ...(model ? { model } : {}), input: 0, output: 0, usd: 0 };
    const usd = row.usd ?? estimateCost(row, prices);
    addTokenCounts(group, row);
    group.usd = group.usd === null || usd === null ? null : group.usd + usd;
    groups.set(key, group);
  }
  const total = [...groups.values()].reduce<number | null>((sum, { usd }) => sum === null || usd === null ? null : sum + usd, 0);
  const size = ({ input, output, unsplit = 0 }: TokenCounts) => input + output + unsplit;
  return [...groups.values()].sort((a, b) => size(b) - size(a)).slice(0, MAX_MODELS)
    .map(({ usd, ...row }) => ({ ...row, ...(total && usd !== null ? { share: usd / total } : {}) }));
}

/** 設定の場所を指す文は、PC の前にいない人にも分かる言い方に替える。 */
const say = (key: OfficeKey) => key === "usagePanel.login" ? words("PCのUNICREWで、まだログインしていません。", "Not signed in yet in UNICREW on your PC.") :
  key === "quota.error" ? words("いまは残りを確認できませんでした。", "What’s left could not be checked right now.") :
  key === "quota.busy" ? words("まだ確認できていません。少し待つと、ここに出ます。", "Still checking. It will appear here in a moment.") : officeT(key, getLocale());

/** 契約の残りと、直近7日間のトークン。残りは、前に聞いてから時間がたっていれば聞き直す（usage-watch.ts）。 */
export async function readUsage(source: DeskSource): Promise<Usage> {
  const tokens = recentTokens(Date.now());
  // 残りを聞けない AI は、使っている物だけを、理由つきで出す
  const others = [...new Set(tokens.map((row) => row.provider as Provider))].filter((id) => !quotaProvider(id));
  const { targets, checked, since, more } = await usageNow(others, savedCodexPlace() !== undefined);
  const now = Date.now(), t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, getLocale(), vars);
  const spoken = source.list().flatMap((office) => source.chat(office)?.run.limits ?? []);
  const limits: Usage["limits"] = [], notes: NonNullable<Usage["notes"]> = [];
  // 「◯時に確かめました」と出るので、出している残りのうち、いちばん古い時刻を返す
  let at = now;
  for (const target of targets) {
    const { provider } = target, name = targetName(target, targets), known = checked[target.key];
    const rows = panelRows(target, spoken, known, now, since), note = usageNote(target, known?.problem, rows.length > 0);
    for (const row of rows) {
      at = Math.min(at, row.at);
      limits.push({ provider, name, left: row.remaining / 100, period: windowName(row, t), ...(row.resetsAt ? { resets: row.resetsAt } : {}) });
    }
    if (note) notes.push({ provider, name, text: say(note) });
  }
  return { limits, ...(notes.length ? { notes } : {}), ...(more ? { more } : {}), tokens, at };
}
