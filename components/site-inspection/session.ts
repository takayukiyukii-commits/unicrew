import type { InspectionIdentity, Observation } from "@/lib/site-inspection";
import type { CampaignBrief, Channel, Metric, MetricReport, Period, Provider } from "@/lib/marketing-research";

type Manual = {
  values: Partial<Record<Metric, string>>;
  period: Period;
  zone: string;
};

export type ResearchSession = {
  competitors?: Observation[];
  brief?: CampaignBrief;
  draft?: string;
  draftedAt?: number;
  draftPage?: string;
  channel?: Channel;
  provider?: Provider;
  manual?: Partial<Record<Provider, Manual>>;
  report?: MetricReport;
};

// 所有タブがなくなれば参照も消える。読み取りの許可、進行中の処理や定期実行は復元しない。
const sessions = new WeakMap<object, Map<string, ResearchSession>>();
export function inspectionSession({ jobId, profileId, site }: InspectionIdentity, tab?: object): ResearchSession {
  if (!tab) return {};
  const key = JSON.stringify([jobId, profileId, site]);
  const entries = sessions.get(tab) ?? new Map<string, ResearchSession>();
  const previous = entries.get(key);
  if (previous) return previous;
  const current: ResearchSession = {};
  entries.set(key, current);
  sessions.set(tab, entries);
  return current;
}
