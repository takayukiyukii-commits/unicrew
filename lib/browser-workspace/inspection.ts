import { invoke } from "@tauri-apps/api/core";
import { makeInspectionResult, planInspection, sameScope } from "../site-inspection/boundary";
import type { Failure, InspectPage, InspectionRequest, InspectionScope } from "../site-inspection/types";
import type { PreviewDesk, PreviewTab } from "../office/preview-desk";
import { onPageUpdate, operate } from "../web-view";

const fail = (reason: Failure) => ({ok: false as const, reason});
export function inspectionScope(tab: PreviewTab): InspectionScope {
  return {site: tab.origin, jobId: tab.job.id, profileId: "public", expiresAt: tab.job.inspectionUntil};
}

export function inspectionAllowed(desk: PreviewDesk, tab: PreviewTab, comparisons: readonly PreviewTab[], request: InspectionRequest) {
  const target = [tab, ...comparisons].find(item => item.origin === request.site);
  const available = (item: PreviewTab) => desk.byId(item.key, tab.job) === item && !item.parked &&
    !item.pending && !item.activeRecording && !item.protected && !item.connection && !item.detached && item.phase === "ready";
  if (!target || !available(target) || !available(tab) || desk.minimized || desk.selected !== tab ||
      desk.tabs.some(item => item.login === "waiting") || typeof document !== "undefined" && document.hidden) return false;
  const scope = inspectionScope(target);
  return request.expiresAt === scope.expiresAt && Date.now() < scope.expiresAt && sameScope(scope, request) &&
    request.mode === "public" && request.readOnly === true && planInspection(scope, [request.url])[0]?.url === request.url;
}

// 点検のために既存ページを遷移させない。指定した1ページごとに保存なしの新しい枠を使う。
export function publicInspector(desk: PreviewDesk, tab: PreviewTab, comparisons: readonly PreviewTab[] = []): InspectPage {
  const generation = tab.generation;
  return async (request, signal) => {
    const target = [tab, ...comparisons].find(item => item.origin === request.site);
    if (!target || target.job !== tab.job) return fail("scope");
    const revision = target.revision;
    const tabRevision = tab.revision;
    const expired = () => Date.now() >= tab.job.inspectionUntil;
    const permitted = () => !signal.aborted && target.revision === revision && tabRevision === tab.revision &&
      tab.generation === generation && inspectionAllowed(desk, tab, comparisons, request);
    if (signal.aborted) return fail("cancelled");
    if (expired()) return fail("expired");
    if (tab.inspecting || target.inspecting || !permitted()) return fail("scope");
    const id = "uci-" + crypto.randomUUID();
    let dispose: (() => void) | undefined;
    let started = false;
    let loaded = false;
    let changed = false;
    let wake: (() => void) | undefined;
    const end = performance.now() + 15_000;
    target.inspecting = tab.inspecting = true;
    desk.publish();
    const current = () => !changed && permitted() && performance.now() < end;
    const reason = () => fail(signal.aborted ? "cancelled" : expired() ? "expired" :
      changed ? "blocked" : performance.now() >= end ? "timeout" : "scope");
    try {
      dispose = await onPageUpdate(event => {
        if (event.id !== id) return;
        if (event.state === "blocked" || loaded && event.state === "loading") changed = true;
        if (event.state === "ready") loaded = true;
        if (loaded || changed) wake?.();
      });
      if (!current()) return reason();
      started = true;
      await operate(id, {action: "open", url: request.url, profile: "private"});
      // 読み込み通知と中止ではすぐ進み、通知のない画面切替や期限切れも定期的に確かめる。
      while (!loaded && current()) await new Promise<void>(resolve => {
        function done() {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          wake = undefined;
          resolve();
        }
        const timer = setTimeout(done, 80);
        wake = done;
        signal.addEventListener("abort", done, {once: true});
      });
      const matches = async () => current() && (await operate(id, {action: "state"})).url === request.url && current();
      if (!loaded || !await matches()) return reason();
      const raw = await invoke<unknown>("inspect_page", {
        id, url: request.url, background: true, request: {action: "siteInspection"},
      });
      if (!await matches()) return reason();
      return makeInspectionResult(request, raw);
    } catch {
      return current() ? fail("unavailable") : reason();
    } finally {
      dispose?.();
      if (started) {
        try { await operate(id, {action: "close"}); }
        catch { console.warn("点検用の一時ページを閉じられませんでした"); }
      }
      target.inspecting = tab.inspecting = false;
      desk.publish();
    }
  };
}
