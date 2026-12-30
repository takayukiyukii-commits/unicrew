"use client";

import { useClock } from "../TimeFormat";
import { quotaProgress } from "@/lib/office/account-usage";
import { agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import type { OfficeRun } from "@/lib/office/types";
import { connectionName, panelRows, resetIn, usageNote, windowName, type UsageTarget } from "@/lib/office/usage-panel";
import type { UsageState } from "@/lib/office/usage-watch";
import { isTauri } from "@/lib/tauri";
import { AgentMark, OfficialMark } from "./AgentIcon";

const OLD_MS = 15 * 60_000;

/**
 * 契約の残りを、接続ごと・枠ごとに出す。開いている間は自動で聞き直すので（usage-watch.ts）、押す所は置かない。
 * 名前・残りの棒・回復までの時間の並べ方は、T3 Code の使用量の画面に合わせた。
 */
export function UsageLimits({ usage, targets = usage.targets, limits, spent = false, heading: Heading = "h3" }: {
  usage: UsageState & { targets: UsageTarget[] };
  /** 出す接続（絞り込んだとき） */
  targets?: UsageTarget[];
  /** 会話の返答で届いた残り */
  limits?: OfficeRun["limits"];
  /** 残りではなく、使った分を出す */
  spent?: boolean;
  heading?: "h3" | "h4" | "h5";
}) {
  const { t, locale } = useOfficeT();
  const clock = useClock();
  const { now } = usage;
  return <div className="usage-limits">
    {usage.missing && <p role="alert">{t("quota.missing")}</p>}
    {targets.map((target) => {
      const checked = usage.checked[target.key];
      const rows = panelRows(target, limits, checked, now, usage.since);
      const at = Math.max(...rows.map((row) => row.at));
      const name = agentTitle(target.provider), place = connectionName(target, usage.targets);
      const why = isTauri() ? usageNote(target, checked?.problem, rows.length > 0) : "usagePanel.desktop";
      return <section key={target.key} data-quota-provider={target.provider}>
        <div className="usage-name">
          <OfficialMark provider={target.provider} size={20} slot={28} fallback={<AgentMark provider={target.provider} />} />
          <Heading>{name}</Heading>
          {place && <bdi>{place}</bdi>}
          {!!rows.length && <small>{t("usage.at", { time: clock.date(at, "short") })}</small>}
        </div>
        {why && <p role={checked?.problem ? "status" : undefined}>{t(why)}</p>}
        {rows.map((row, index) => {
          const label = windowName(row, t), left = row.resetsAt && row.resetsAt - now;
          const share = Math.round((spent ? 100 - row.remaining : row.remaining) * 10) / 10;
          const amount = t(spent ? "usagePanel.used" : "usagePanel.left", { n: share });
          const gap = quotaProgress(row, row.at);
          // 期間の終わりまで同じ速さで使ったときの、いまの位置
          const even = row.minutes && left ? Math.min(100, left / (600 * row.minutes)) : undefined;
          return <div className="usage-window" key={index}>
            <span className="usage-label"><span>{label}</span><strong>{amount}</strong></span>
            <span role="meter" aria-label={name + " " + label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={share}
              aria-valuetext={amount} data-low={row.remaining <= 10}
              title={gap === undefined ? undefined : t(gap > 0 ? "limit.fast" : gap < 0 ? "limit.slow" : "limit.even", { gap: Math.abs(gap) })}>
              <span style={{ width: share + "%" }} />
              {even !== undefined && <i aria-hidden style={{ left: (spent ? 100 - even : even) + "%" }} />}
            </span>
            <span className="usage-reset" title={row.resetsAt ? t("usage.reset", { time: clock.date(row.resetsAt) }) : undefined}>
              {left ? t("usagePanel.resets", { time: resetIn(left, locale === "ja") }) : row.extra || row.remaining === 100 ? "" : t("quota.unknown")}
            </span>
            {at - row.at > OLD_MS && <small>{t("usage.at", { time: clock.date(row.at, "short") })}</small>}
          </div>;
        })}
      </section>;
    })}
  </div>;
}
