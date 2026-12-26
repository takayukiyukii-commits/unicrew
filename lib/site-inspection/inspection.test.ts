import { afterEach, expect, it, vi } from "vitest";
import { savedInspectionHistory } from "./history";
import {
  clearJobHistory, counts, flags, findings, inspectionDiff, inspectionHistory, jobEvidence, previousInspection, recoverReference,
  runInspection, saveInspections, type InspectionRecord, type InspectionRequest, type Observation, type PageFacts,
} from "./index";

const scope = { site: "https://example.org", profileId: "work", jobId: "job-a", expiresAt: Date.now() + 86_400_000 };
const checkPermission = () => true;
const url = scope.site + "/";
const facts = Object.fromEntries([...counts.map(key => [key, 0]), ...flags.map(key => [key, false])]) as PageFacts;
const capture = (change: Partial<Observation> = {}): Observation => ({
  ...scope, ok: true, observedAt: Date.now(), url,
  facts: { ...facts, titleLength: 20, bodyLength: 100, width: 380, headings: 1 }, ...change,
});
const controller = () => new AbortController();
const urls = [url, scope.site + "/plans", scope.site + "/contact"];
afterEach(() => { localStorage.clear(); vi.useRealTimers(); });

it("巡回は本人指定の一意のURLだけを指定順に読む。範囲外が混じれば開始しない", async () => {
  const inspect = vi.fn(async (page: InspectionRequest) => capture({ url: page.url }));
  const input = { scope, inspect, checkPermission, signal: controller().signal };
  await expect(runInspection({ ...input, urls: [...urls, "https://another.example/"] })).rejects.toThrow("INVALID_INSPECTION_SCOPE");
  expect(inspect).not.toHaveBeenCalled();
  const reports = await runInspection({ ...input, urls: [...urls, url] });
  expect(reports.map(r => r.url)).toEqual(urls);
  expect(inspect.mock.calls.map(([request]) => request)).toEqual(urls.map(url => ({ ...scope, readOnly: true, mode: "public", url })));
});

it("各ページの前後に許可を照合し、途中失効した結果は保存せず残りも停止する", async () => {
  const inspect = vi.fn(async (request: InspectionRequest) => capture({ url: request.url }));
  const check = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true)
    .mockReturnValueOnce(true).mockReturnValueOnce(false);
  const records = await runInspection({ scope, urls, inspect, signal: controller().signal, checkPermission: check });
  expect(records).toMatchObject([{ ok: true }, { ok: false, reason: "blocked" }]);
  expect(check.mock.calls.map(([r]) => r.url)).toEqual([urls[0], urls[0], urls[1], urls[1]]);
  expect(inspect).toHaveBeenCalledTimes(2);
});

it("開始前・取得中の期限切れを区別し、再取得しない", async () => {
  vi.useFakeTimers();
  const inspect = vi.fn((_r: InspectionRequest, _s: AbortSignal) => new Promise<Observation>(() => {}));
  const input = { urls, inspect, checkPermission, signal: controller().signal };
  expect(await runInspection({ ...input, scope: { ...scope, expiresAt: Date.now() } }))
    .toMatchObject([{ ok: false, reason: "expired" }]);
  expect(inspect).not.toHaveBeenCalled();
  const pending = runInspection({ ...input, scope: { ...scope, expiresAt: Date.now() + 1000 } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await pending).toMatchObject([{ ok: false, reason: "expired" }]);
  expect(inspect.mock.calls[0][1].aborted).toBe(true);
});

it("件数が増えた同一指摘を表示し、異なる画面幅や未測定の項目は解消に数えない", () => {
  const before = capture({ observedAt: 1, facts: { ...capture().facts, brokenImages: 1 }, console: { errors: 2, warnings: 0 } });
  const after = capture({ observedAt: 2, facts: { ...capture().facts, brokenImages: 20 } });
  expect(inspectionDiff(before, after)).toMatchObject({ changes: [{ key: "brokenImages", from: 1, to: 20 }], unknown: ["script"] });
  expect(inspectionDiff(before, capture({ facts: { ...capture().facts, width: 900 } }))).toMatchObject({
    changes: [], unknown: expect.arrayContaining(["script", "brokenImage"]),
  });
});

it("確認前と別の仕事の点検履歴は消さない", () => {
  const other = { ...scope, jobId: "job-other" };
  saveInspections([capture(), capture({ profileId: "separate" }), capture(other)]);
  expect(() => clearJobHistory(scope, false)).toThrow("CONFIRMATION_REQUIRED");
  expect(inspectionHistory(scope)).toHaveLength(1);
  clearJobHistory(scope, true);
  expect(inspectionHistory(scope)).toHaveLength(0);
  expect(inspectionHistory({ ...scope, profileId: "separate" })).toHaveLength(0);
  expect(inspectionHistory(other)).toHaveLength(1);
});

it("再起動前と期限後の保存分を本人が確認でき、比較・仕事の証跡は今の範囲から広げない", () => {
  const old = capture({ jobId: "previous-job", expiresAt: 10, observedAt: 5 });
  const current = capture({ observedAt: 50 });
  saveInspections([old, current]);
  const saved = savedInspectionHistory();
  expect(saved.rows).toEqual([current, old]);
  expect(inspectionHistory(scope)).toEqual([current]);
  expect(previousInspection(current, [old])).toBeUndefined();
  expect(jobEvidence(scope, [old])).toEqual([]);
  expect(() => saved.remove(0, false)).toThrow("CONFIRMATION_REQUIRED");
  expect(() => saved.remove("all", false)).toThrow("CONFIRMATION_REQUIRED");
  for (const n of [NaN, -1, 0.5, 2]) expect(() => saved.remove(n, true)).toThrow();
  expect(savedInspectionHistory().rows).toEqual([current, old]);
  saved.remove(1, true);
  expect(savedInspectionHistory().rows).toEqual([current]);
  expect(() => saved.remove("all", true)).toThrow("HISTORY_CHANGED");
});

it("確認中の追加や同じ件数の入れ替え、書き込み失敗で別の記録を消さない", () => {
  const one = capture();
  saveInspections([one]);
  const saved = savedInspectionHistory();
  const two = capture({ url: urls[1] });
  saveInspections([two]);
  expect(() => saved.remove("all", true)).toThrow("HISTORY_CHANGED");
  clearJobHistory(scope, true);
  saveInspections([two]);
  expect(() => saved.remove(0, true)).toThrow("HISTORY_CHANGED");
  const readonly = savedInspectionHistory({
    getItem: key => localStorage.getItem(key),
    setItem: () => { throw new Error("READ_ONLY"); },
  });
  expect(() => readonly.remove("all", true)).toThrow("READ_ONLY");
  expect(inspectionHistory(scope)).toEqual([two]);
});

it("壊れた保存分の原文を表示せず、確認した範囲だけ取り除く", () => {
  const key = "unicrew.site-inspection.v1";
  const bad = { url: "https://example.org/?private=data" };
  localStorage.setItem("elsewhere", "keep");
  localStorage.setItem(key, JSON.stringify([bad, capture()]));
  const saved = savedInspectionHistory();
  expect(saved.rows[0]).toBeUndefined();
  saved.remove(1, true);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([bad]);
  localStorage.setItem(key, "not a list");
  const damaged = savedInspectionHistory();
  expect(damaged.unreadable).toBe(true);
  expect(() => damaged.remove(0, true)).toThrow();
  damaged.remove("all", true);
  expect(inspectionHistory(scope)).toEqual([]);
  expect(localStorage.getItem("elsewhere")).toBe("keep");
});

it("Job・区画・移動先の不一致や取得拒否では以降を読まず、失敗の証跡に本文を含めない", async () => {
  for (const returned of [capture({ jobId: "else" }), capture({ profileId: "other" }),
    capture({ url: url + "other" }), { ok: false, reason: "auth" } as const]) {
    const inspect = vi.fn(async () => ({ ...returned, hidden: "fake-sensitive-data" }));
    const reports = await runInspection({ scope, checkPermission, urls, inspect, signal: controller().signal });
    expect(inspect).toHaveBeenCalledOnce();
    expect(reports[0]).toMatchObject({ ok: false, reason: returned.ok ? "scope" : "auth" });
    expect(JSON.stringify(jobEvidence(scope, reports))).not.toContain("fake-sensitive-data");
  }
});

it("読取の例外文や古い結果は出さず、429で止まる", async () => {
  const inspect = vi.fn().mockRejectedValueOnce(Error("synthetic-do-not-echo"))
    .mockResolvedValueOnce(capture({ url: urls[1], observedAt: Date.now() - 10000 }))
    .mockResolvedValueOnce(capture({ url: urls[2], status: 429 }));
  const reports = await runInspection({ scope, checkPermission, urls: [...urls, url + "skipped"], inspect, signal: controller().signal });
  expect(reports.map(r => r.ok ? r.status : r.reason)).toEqual(["unavailable", "unavailable", 429]);
  expect(JSON.stringify(reports)).not.toContain("synthetic-do-not-echo");
  expect(findings(reports[2])).toEqual(["httpError"]);
  expect(jobEvidence(scope, reports)[2]).toMatchObject({ ok: false, status: 429 });
});

it("タイムアウトと手動停止は取得側へ伝わり、応答が来なくても次のページに進まない", async () => {
  vi.useFakeTimers();
  for (const reason of ["timeout", "cancelled"]) {
    const abort = controller();
    const inspect = vi.fn((_request: InspectionRequest, _signal: AbortSignal) => new Promise<Observation>(() => {}));
    const pending = runInspection({ scope, checkPermission, urls, inspect, signal: abort.signal });
    if (reason === "timeout") await vi.advanceTimersByTimeAsync(30000);
    else abort.abort();
    expect(await pending).toMatchObject([{ ok: false, reason }]);
    expect(inspect.mock.calls[0][1].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  }
});

it("履歴は同一Job・区画・ページの前回成功分に限定し、失敗を解消とみなさない", () => {
  const before = capture({ observedAt: 1, console: { errors: 1, warnings: 0 },
    network: { requests: 2, clientErrors: 0, serverErrors: 1, failed: 0 },
    facts: { ...capture().facts, brokenImages: 1, overflow: true } });
  const unavailable: InspectionRecord = { ...scope, url, ok: false, reason: "offline", attemptedAt: 2 };
  const after = capture({ observedAt: 3, facts: { ...capture().facts, noIndex: true, width: 1200 } });
  saveInspections([before, unavailable, after, capture({ profileId: "other" }), capture({ jobId: "job-b" }),
    capture({ url: url + "login" }), capture({ url: url + "?test=hidden" })]);
  const rows = inspectionHistory(scope);
  expect(rows).toEqual([after, unavailable, before]);
  expect(previousInspection(after, rows)).toEqual(before);
  expect(inspectionDiff(before, after)).toMatchObject({ added: ["noIndex"], cleared: [], changes: [],
    unknown: expect.arrayContaining(["network", "script", "layout", "brokenImage"]) });
  expect(inspectionDiff(before, unavailable)).toBeUndefined();
  expect(inspectionDiff(before, capture({ url: urls[2] }))).toBeUndefined();
  expect(inspectionDiff(before, capture({ status: 500 }))).toBeUndefined();
  expect(inspectionHistory({ ...scope, profileId: "else" })).toEqual([]);
});

it("保存と再読込の両方で余分な項目を除外し、ページごとに10件・全体100件まで残す", () => {
  const rows = Array.from({ length: 130 }, (_, i) => ({ ...capture({ observedAt: i + 1,
    url: url + Math.floor(i / 11) }), hidden: "fake-private" }));
  saveInspections(rows);
  const key = localStorage.key(0)!;
  expect(localStorage.getItem(key)).not.toContain("fake-private");
  expect(inspectionHistory(scope)).toHaveLength(100);
  expect(inspectionHistory(scope).filter(row => row.url === url + "9")).toHaveLength(10);
  localStorage.setItem(key, JSON.stringify([rows[0], { ...rows[2], url: url + "login" }, null, {}]));
  expect(inspectionHistory(scope)).toEqual([capture({ url: url + "0", observedAt: 1 })]);
  localStorage.setItem(key, "{");
  expect(() => inspectionHistory(scope)).toThrow();
});

it("無効な参照は再読取後に番号だけを提示する。同名でもクリックを再送しない", async () => {
  const previous = { tag: "button", label: "local-only" };
  const read = vi.fn(async () => ({ ...scope, url, ok: true as const,
    controls: [{ tag: "a" }, { tag: "button", label: "other" }, { ...previous, selector: "#private" }] }));
  const result = await recoverReference(scope, url, previous, read, controller().signal);
  expect(result).toEqual({ requiresReview: true, candidates: [
    { ordinal: 3, role: "button", sameLabel: true }, { ordinal: 2, role: "button", sameLabel: false },
  ] });
  expect(read).toHaveBeenCalledOnce();
  const mismatch = async () => ({ ...await read(), jobId: "another" });
  expect((await recoverReference(scope, url, previous, mismatch, controller().signal)).candidates).toEqual([]);
});
