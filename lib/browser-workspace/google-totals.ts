import { invoke } from "@tauri-apps/api/core";
import { completedPeriod, createMetricsReader, type MetricsGrant, type ReadMetrics, type TransportFailure } from "../marketing-research";
import { timeZoneOf, transportFailure } from "../marketing-research/providers";
import type { PreviewDesk, PreviewTab } from "../office/preview-desk";
import { sameScope } from "../site-inspection/boundary";
import { inspectionAllowed, inspectionScope } from "./inspection";

type GoogleTarget = {
  provider: "ga4" | "google-ads";
  resourceId: string;
  timeZone: string;
  noAdditionalCharge: boolean;
};
export type GoogleReader = (target: GoogleTarget) => ReadMetrics;
const denied: TransportFailure = { ok: false, reason: "permission" };

// この画面で1度だけ使う。選択や許可を保存、巡回、他の仕事に引き継がない。
export function localGoogle(desk: PreviewDesk, tab: PreviewTab): GoogleReader {
  const scope = inspectionScope(tab);
  const generation = tab.generation;
  const revision = tab.revision;
  const ready = () => tab.generation === generation && tab.revision === revision && !tab.stopped &&
    inspectionAllowed(desk, tab, [], { ...scope, mode: "public", readOnly: true, url: scope.site + "/" });

  return ({ provider, resourceId, timeZone, noAdditionalCharge }) => {
    let used = false;
    return async (request, signal) => {
      if (used || signal.aborted || request.provider !== provider || !sameScope(scope, request) ||
          scope.profileId !== "public" || !ready() || tab.inspecting) return denied;
      used = true;
      if (!noAdditionalCharge) return { ok: false, reason: "cost" };
      if (!timeZoneOf(timeZone)) return { ok: false, reason: "timeZone" };
      const requestId = crypto.randomUUID();
      const expiresAt = Math.min(scope.expiresAt, Date.now() + 120_000);
      const grant: MetricsGrant = { ...scope, provider, resourceId, timeZone, expiresAt,
        connectionId: requestId, permission: "read", cost: "no-additional-charge" };
      const controller = new AbortController();
      const stop = () => controller.abort();
      const check = () => { if (!ready()) stop(); };
      const cancel = () => {
        void invoke("stop_site_totals", { requestId }).catch(() => {
          console.warn("集計の停止を確認できませんでした。許可の期限で取得を打ち切ります。");
        });
      };
      const read = async (active: AbortSignal) => {
        if (!ready() || active.aborted) return denied;
        active.addEventListener("abort", cancel, { once: true });
        try {
          return await invoke<Record<string, unknown>>("read_site_totals", { request: {
            ...scope, provider, requestId, resourceId, timeZone, noAdditionalCharge, expiresAt, days: request.days,
            ...completedPeriod(request.days, Date.now(), timeZone),
          } });
        } catch (reason) {
          return transportFailure({ ok: false, reason }) ?? denied;
        } finally {
          active.removeEventListener("abort", cancel);
        }
      };
      const once = createMetricsReader(() => ready() ? grant : undefined, {
        ga4Report: (_, active) => provider === "ga4" ? read(active) : Promise.resolve(denied),
        googleAdsTotals: (_, active) => provider === "google-ads" ? read(active) : Promise.resolve(denied),
        metaInsights: async () => denied,
      }, true);
      const unsubscribe = desk.subscribe(check);
      document.addEventListener("visibilitychange", check);
      signal.addEventListener("abort", stop, { once: true });
      tab.inspecting = true;
      desk.publish();
      try {
        const result = await once(request, controller.signal);
        return !controller.signal.aborted && ready() ? result : { ok: false, reason: "cancelled" };
      } finally {
        signal.removeEventListener("abort", stop);
        document.removeEventListener("visibilitychange", check);
        unsubscribe();
        tab.inspecting = false;
        desk.publish();
      }
    };
  };
}
