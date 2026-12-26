import { findingText, findings, hasPage, makeInspectionResult, planInspection, sameScope } from "../site-inspection";
import { shareable } from "../office/shareable";
import type { InspectionRecord, InspectionScope, Language, Observation } from "../site-inspection";
import type { MetricReport } from "./metrics";

export const signals = ["ctaAboveFold", "price", "trial", "contact", "proof", "faq", "description"] as const;
export type Signal = typeof signals[number];
const labels = {
  price: ["料金の案内", "Pricing"],
  trial: ["お試しの案内", "Trial"],
  proof: ["導入事例や利用者の声", "Customer stories"],
  faq: ["よくある質問", "FAQ"],
  contact: ["問い合わせ先", "Contact"],
  ctaAboveFold: ["最初の画面の行動案内", "Action in the initial view"],
  description: ["ページ説明", "Page description"],
} as const;
export function signalName(signal: Signal, language: Language) {
  return labels[signal][language === "ja" ? 0 : 1];
}

type PublicSample = { url: string; observedAt: number; signals: Record<Signal, boolean | undefined> };

function sampleOf(page: Observation): PublicSample {
  const signalsFound = {} as PublicSample["signals"];
  for (const signal of signals) {
    signalsFound[signal] = page.facts[signal] || (page.facts.truncated ? undefined : false);
  }
  return { url: page.url, observedAt: page.observedAt, signals: signalsFound };
}

// 別の区画や別の仕事の履歴を競合調査に流用しない。比較する相手は本人が選んだ最大4サイト。
export function compareMarket(primary: Observation, records: readonly InspectionRecord[], allowed: readonly InspectionScope[]) {
  const own = sampleOf(primary);
  const competitors: PublicSample[] = [];
  const included = new Set([primary.site]);
  for (const record of [...records].sort((a, b) => (b.ok ? b.observedAt : 0) - (a.ok ? a.observedAt : 0))) {
    if (!hasPage(record) || included.has(record.site) || record.jobId !== primary.jobId ||
        record.profileId !== primary.profileId || !allowed.some(scope => sameScope(scope, record))) continue;
    const [request] = planInspection(record, [record.url]);
    if (!request) continue;
    const safe = makeInspectionResult(request, record, record.observedAt);
    if (!safe.ok) continue;
    const sample = sampleOf(safe);
    if (safe.facts.width !== primary.facts.width) sample.signals.ctaAboveFold = undefined;
    competitors.push(sample);
    included.add(record.site);
    if (competitors.length === 4) break;
  }
  const summary = signals.map(signal => ({
    signal, own: own.signals[signal],
    detected: competitors.filter(sample => sample.signals[signal]).length,
    observed: competitors.filter(sample => sample.signals[signal] !== undefined).length,
  }));
  return { own, competitors, summary };
}
export type MarketComparison = ReturnType<typeof compareMarket>;

export function clickRate(report: MetricReport): number | undefined {
  const { clicks, impressions } = report.totals;
  if (clicks === undefined || !impressions || clicks > impressions) return;
  return Math.round(10000 * clicks / impressions) / 100;
}

export function landingSuggestions(page: Observation, comparison: MarketComparison, lang: Language): string[] {
  if (!hasPage(page)) return [];
  const suggestions: string[] = findings(page).filter(code => !["information", "contact", "measurement"].includes(code))
    .slice(0, 3).map(code => findingText(code, lang).suggestion);
  const gap = comparison.summary.find(row => row.own === false && row.detected > 0);
  if (gap) {
    const what = signalName(gap.signal, lang);
    suggestions.push(lang === "ja" ?
      "比較先の" + gap.observed + "件中" + gap.detected + "件で「" + what + "」を検出しました。案内できる事実があれば追加を試します。" :
      what + " appeared on " + gap.detected + " of " + gap.observed + " checked alternatives. Test adding it if supported by facts.");
  }
  if (!suggestions.length) suggestions.push(lang === "ja" ? "最初の画面で主な利点と次の行動が伝わるか、初めての人に確認します。" :
    "Ask a first-time visitor to describe the benefit and next step after viewing the first screen.");
  return suggestions;
}

export type Channel = "landing" | "post" | "ad";
export type CampaignBrief = { product?: string; audience?: string; task?: string };

function publicCopy(value: string | undefined, fallback: string) {
  return shareable(value, 80) && !/[\r\n\t]|:\/\/|@/.test(value) ? value.trim() : fallback;
}

// 実行可能な操作や送信先を持たない。公開前の確認用に編集できる文章だけを作る。
export function campaignDraft(
  page: Observation, comparison: MarketComparison, channel: Channel, language: Language, report?: MetricReport,
  brief: CampaignBrief = {},
): string {
  if (!hasPage(page) || comparison.own.url !== page.url || comparison.own.observedAt !== page.observedAt) return "";
  const ja = language === "ja";
  const product = publicCopy(brief.product, ja ? "[商品名]" : "[product]");
  const audience = publicCopy(brief.audience, ja ? "[対象の人]" : "[audience]");
  const task = publicCopy(brief.task, ja ? "[実際にできること]" : "[verified task]");
  const idea = landingSuggestions(page, comparison, language)[0];
  const f = page.facts;
  const action = f.price ? (ja ? "料金を確認する" : "Review pricing") :
    f.contact ? (ja ? "使い方を相談する" : "Ask how it works") : (ja ? "詳しく見る" : "Learn more");
  const hook = f.faq ? (ja ? "始める前の疑問を、よくある質問で確認できます。" : "Check common questions before getting started.") :
    f.proof ? (ja ? "導入事例から、自分に合う使い方を探してみませんか。" : "Explore customer stories and find a use case that fits.") :
      (ja ? "自分の目的に合うか、まずは使い方を見てみませんか。" : "See how it works and decide whether it fits your needs.");
  const text = {
    landing: ja ? "見出し案　" + audience + "のための" + task + "を、" + product + "で" :
      "Headline draft — " + task + " for " + audience + " with " + product,
    post: ja ? "投稿案　" + audience + "へ。" + task + "に、" + product + "を試してみませんか。" :
      "Post draft — " + audience + ", have you tried " + product + " for " + task + "?",
    ad: ja ? "広告案　" + task + "を始めたい" + audience + "へ。" + product + "の使い方を見る" :
      "Ad draft — " + product + " for " + audience + ". Explore " + task + ".",
  }[channel];
  const test = report?.totals.clicks !== undefined && report.totals.impressions !== undefined ?
    (ja ? "同じ期間の表示回数とクリック数を記録し、見出し別のクリック率を比較します。" :
      "Compare click-through rates for each headline over equal periods.") :
    (ja ? "変更前後で同じ日数の訪問数と、次の行動に進んだ件数を比較します。" :
      "Compare visits and completed actions over equal periods before and after the change.");
  const gap = comparison.summary.find(row => row.own === false && row.detected > 0);
  const evidence: string[] = [];
  if (gap) {
    const topic = signalName(gap.signal, language);
    evidence.push(ja ? "比較の根拠　「" + topic + "」を比較先" + gap.observed + "件のうち" + gap.detected +
      "件で検出。自社でも案内できる場合は有無を変えて反応を比べます。" :
      "Comparison — " + gap.detected + " of " + gap.observed + " alternatives show " + topic +
      ". Test a version with this detail if applicable.");
  }
  if (report) {
    const { impressions, clicks, conversions, purchases, keyEvents, sessions } = report.totals;
    const value = (n?: number) => n ?? (ja ? "未確認" : "unknown");
    const metric = report.provider === "ga4" ?
      (ja ? "セッション " : "Sessions ") + value(sessions) + (ja ? "、キーイベント " : ", key events ") + value(keyEvents) :
      (ja ? "表示 " : "Impressions ") + value(impressions) + (ja ? "、クリック " : ", clicks ") + value(clicks) +
      (report.provider === "meta-ads" ? (ja ? "、購入 " : ", purchases ") + value(purchases) :
        (ja ? "、コンバージョン " : ", conversions ") + value(conversions));
    evidence.push((report.source === "manual" ? (ja ? "手入力" : "Manual") : (ja ? "取得済み" : "Retrieved")) +
      " · " + report.provider + " · " + report.period.startDate + " – " + report.period.endDate + " (" + report.timeZone + ") " + metric);
    evidence.push(ja ? "集計は対象全体の参考値です。ページ別の行動は別途確認します。" :
      "These totals cover the whole source. Check page-specific actions separately.");
  }
  return [
    text, hook, action, "", (ja ? "改善案　" : "Proposed change — ") + idea,
    ...evidence,
    (ja ? "測り方　" : "Measurement — ") + test,
    ja ? "事実とリンクの確認が必要です。公開・出稿・支払いには別の承認が必要です。" :
      "Verify the copy and links. Publication, ad placement and payments need separate approval.",
  ].join("\n");
}
