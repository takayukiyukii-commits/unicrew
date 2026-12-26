// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PreviewDesk } from "../office/preview-desk";
import { inspectionScope } from "./inspection";
import { localGoogle } from "./google-totals";
import { readApprovedMetrics } from "../marketing-research";

const ipc = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc }));
vi.mock("../web-view", () => ({ operate: vi.fn(), onPageUpdate: vi.fn() }));

const source = { provider: "ga4" as const, resourceId: "9643191", timeZone: "Asia/Tokyo", noAdditionalCharge: true };
const report = { metadata: { timeZone: "Asia/Tokyo" }, rowCount: 1,
  metricHeaders: [{ name: "sessions" }, { name: "keyEvents" }],
  rows: [{ metricValues: [{ value: 28 }, { value: 2.5 }] }],
};
const setup = () => {
  const desk = new PreviewDesk();
  const tab = desk.add(new URL("https://shop.example.org/home"))!;
  tab.update("ready");
  const scope = inspectionScope(tab);
  const req = { ...scope, provider: source.provider, days: 7 as const, readOnly: true as const };
  const start = localGoogle(desk, tab);
  const abort = new AbortController();
  return { desk, tab, req, start, abort, signal: abort.signal };
};

beforeEach(() => {
  ipc.mockReset().mockResolvedValue(report);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it("1回の許可で対象・期間・仕事を固定。URL、検索式、接続情報を受け取る欄がない", async () => {
  vi.useFakeTimers().setSystemTime(new Date("2026-12-26T03:00:00Z"));
  const { tab, req, start, signal } = setup();
  const once = start(source);
  expect(ipc).not.toHaveBeenCalled();
  expect(await once(req, signal)).toMatchObject({ ok: true, totals: { sessions: 28, keyEvents: 2.5 } });
  expect(await once(req, signal)).toEqual({ ok: false, reason: "permission" });
  expect(ipc).toHaveBeenCalledTimes(1);
  expect(ipc).toHaveBeenCalledWith("read_site_totals", { request: {
    ...source, requestId: expect.any(String), jobId: tab.job.id, profileId: "public", site: tab.origin,
    expiresAt: Date.now() + 120_000, days: 7, startDate: "2026-12-19", endDate: "2026-12-25",
  } });
  expect(tab.inspecting).toBe(false);
});

it("本人の確認が遅くても集計を待つ。一般の読み取りは30秒のまま", async () => {
  vi.useFakeTimers().setSystemTime(new Date("2026-12-26T03:00:00Z"));
  const { req, start, signal } = setup();
  ipc.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(report), 110_000)));
  const google = readApprovedMetrics(req, start(source), signal, req.expiresAt);
  const generic = readApprovedMetrics(req, async () => new Promise(() => {}), signal);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await generic).toEqual({ ok: false, reason: "timeout" });
  expect(ipc).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(80_000);
  expect(await google).toMatchObject({ ok: true, totals: { sessions: 28 } });
});

it.each([18_000, 120_000])("仕事の残りと確認を含む期限の短い方で終了する %i", async ms => {
  vi.useFakeTimers();
  const { req, start, signal, tab } = setup();
  ipc.mockImplementationOnce(() => new Promise(() => {}));
  const reading = readApprovedMetrics(req, start(source), signal, Date.now() + (ms < 120_000 ? ms : 150_000));
  await vi.advanceTimersByTimeAsync(ms - 1);
  expect(tab.inspecting).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(await reading).toEqual({ ok: false, reason: ms < 120_000 ? "expired" : "timeout" });
  expect(ipc).toHaveBeenLastCalledWith("stop_site_totals", { requestId: ipc.mock.calls[0][1].request.requestId });
  expect(tab.inspecting).toBe(false);
});

it("Google広告も指定の1件に制限し外部のエラー本文は出さない", async () => {
  const { req, start, signal } = setup();
  const provider = "google-ads" as const;
  const target = { ...source, provider, resourceId: "1234567890" };
  ipc.mockResolvedValueOnce({ results: [{ customer: { timeZone: source.timeZone },
    metrics: { impressions: 300, clicks: 12, conversions: 0 } }] });
  const input = { ...req, provider, days: 28 as const };
  expect(await start(target)(input, signal)).toMatchObject({ ok: true, totals: { clicks: 12, conversions: 0 } });
  ipc.mockRejectedValueOnce("OMIT");
  expect(await start(target)(input, signal)).toEqual({ ok: false, reason: "unavailable" });
  expect(ipc).toHaveBeenCalledTimes(2);
});

it("別の仕事、別サイト、Meta、費用未確認、対象違い、期限切れで起動しない", async () => {
  vi.useFakeTimers();
  const { req, start, signal } = setup();
  for (const input of [{ ...req, jobId: "other" }, { ...req, site: "https://other.example.org" },
    { ...req, provider: "meta-ads" as const }]) {
    expect((await start(source)(input, signal)).ok).toBe(false);
  }
  for (const target of [{ ...source, noAdditionalCharge: false }, { ...source, resourceId: "not-a-number" },
    { ...source, timeZone: "Not/A-Time-Zone" }]) {
    expect((await start(target)(req, signal)).ok).toBe(false);
  }
  vi.setSystemTime(req.expiresAt);
  expect((await start(source)(req, signal)).ok).toBe(false);
  expect(ipc).not.toHaveBeenCalled();
});

it.each(["cancel", "minimize", "close", "reload", "stop", "hide"])("取得中の%sで中止を伝え遅れた集計を捨てる", async action => {
  const { start, req, tab, desk, signal, abort } = setup();
  let finish!: (r: unknown) => void;
  let launched!: () => void;
  const started = new Promise<void>(resolve => { launched = resolve; });
  ipc.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; launched(); }));
  const pending = start(source)(req, signal);
  await started;
  expect((await start(source)(req, signal)).ok).toBe(false);
  if (action === "cancel") abort.abort();
  if (action === "minimize") desk.minimize();
  if (action === "close") desk.close(tab);
  if (action === "reload") tab.update("loading");
  if (action === "stop") { tab.stopped = true; desk.publish(); }
  if (action === "hide") {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
  }
  finish(report);
  expect((await pending).ok).toBe(false);
  expect(ipc).toHaveBeenCalledTimes(2);
  expect(ipc).toHaveBeenLastCalledWith("stop_site_totals", { requestId: ipc.mock.calls[0][1].request.requestId });
  expect(tab.inspecting).toBe(false);
});
