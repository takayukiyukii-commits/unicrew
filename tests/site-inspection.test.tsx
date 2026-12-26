import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SiteInspectionPanel, type SiteInspectionPanelProps } from "@/components/site-inspection";
import { InspectionHistorySettings } from "@/components/site-inspection/InspectionHistorySettings";
import {
  counts, flags, inspectionHistory, saveInspections, type InspectPage, type InspectionRequest, type PageFacts,
} from "@/lib/site-inspection";
import { createMetricsReader } from "@/lib/marketing-research";

const state = vi.hoisted(() => ({ locale: "ja", t: (key: string) => key }));
vi.mock("@/lib/i18n", () => ({ useTranslation: () => state }));
const scope = { jobId: "job-current", site: "https://example.org", profileId: "work", expiresAt: Date.now() + 22 * 86400000 };
const other = { ...scope, site: "https://alternative.example" };
const facts = Object.fromEntries([...counts.map(k => [k, 0]), ...flags.map(k => [k, false])]) as PageFacts;
const observe = (r: InspectionRequest, changes: Partial<PageFacts> = {}) => ({
  jobId: r.jobId, profileId: r.profileId, site: r.site, expiresAt: r.expiresAt, url: r.url, observedAt: Date.now(), ok: true as const,
  facts: { ...facts, width: 400, bodyLength: 360, titleLength: 28, ...changes }, status: 200,
});
let root: ReturnType<typeof createRoot>;
let node: HTMLDivElement;
const text = () => node.textContent ?? "";
const button = (label: string) => {
  const control = [...node.querySelectorAll("button")].find(item => item.textContent?.includes(label));
  if (!control) throw Error("Missing button " + label);
  return control;
};
const click = (label: string) => act(async () => button(label).click());
function changeInput(element: HTMLTextAreaElement | HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}
const render = (props: Partial<SiteInspectionPanelProps> & { inspect: InspectPage }) =>
  act(async () => root.render(<SiteInspectionPanel scope={scope} checkPermission={() => true} {...props} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.locale = "ja";
  node = document.createElement("div");
  document.body.appendChild(node);
  root = createRoot(node);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("点検・履歴・前回との差・許可済み市場比較・下書きまで読み取りだけでたどれる", async () => {
  const onEvidence = vi.fn();
  let round = 0;
  const inspect = vi.fn<InspectPage>(async request => observe(request, {
    headings: 1, brokenImages: round++ === 0 ? 1 : 0,
    price: request.site === other.site, proof: request.site === other.site, noIndex: round === 2,
  }));
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await render({ inspect, onEvidence, comparisonScopes: [other, { ...other, site: "https://different.example", jobId: "other" }] });
  expect(inspect).not.toHaveBeenCalled();
  await click("点検を始める");
  expect(text()).toContain("表示できない画像");
  expect(text()).toContain("コンソール　未確認");
  await click("前回との差");
  expect(text()).toContain("もう一度点検");
  await click("点検を始める");
  await click("前回との差");
  expect(text()).toContain("今回見つかった項目 · 1");
  expect(text()).toContain("今回見つからなかった項目 · 1");
  expect(text()).toContain("検索への掲載");
  await click("改善案と下書き");
  expect(text()).not.toContain("different.example");
  expect(text()).toContain("未接続");
  await click("1ページを読み比較に追加");
  expect(text()).toContain("比較先の1件中1件");
  await click("下書きを作る");
  const draft = node.querySelector<HTMLTextAreaElement>('[aria-label="施策の下書き"]')!;
  expect(draft.value).toContain("別の承認");
  expect(node.querySelector('button[type="submit"]')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  expect(onEvidence).toHaveBeenCalledTimes(3);
  expect(inspect).toHaveBeenCalledTimes(3);
  expect(inspect.mock.calls.at(-1)?.[0]).toEqual({ ...other, url: other.site + "/", mode: "public", readOnly: true });
});

it("取得中の仕事切替で中止し、新しい区画に前の結果・証跡を出さない", async () => {
  const inspect = vi.fn<InspectPage>(() => new Promise(() => {}));
  const onEvidence = vi.fn();
  await render({ inspect, onEvidence });
  await click("点検を始める");
  await render({ inspect, onEvidence, scope: { ...scope, jobId: "another" } });
  expect(inspect.mock.calls[0][1].aborted).toBe(true);
  expect(onEvidence).not.toHaveBeenCalled();
  expect(text()).not.toContain("点検履歴");
  expect(localStorage.length).toBe(0);
});

it("範囲違いは開始不可。失敗時は前回の解消・改善案や原文を出さない", async () => {
  const inspect = vi.fn<InspectPage>(async () => ({ ok: false, reason: "auth" }));
  await render({ inspect, initialUrl: scope.site + "/login?code=local-only" });
  expect(node.querySelector("textarea")?.value).toBe("");
  expect(button("点検を始める").disabled).toBe(true);
  const input = node.querySelector("textarea")!;
  await act(async () => changeInput(input, scope.site + "\n" + other.site));
  expect(button("点検を始める").disabled).toBe(true);
  await act(async () => changeInput(input, scope.site));
  await click("点検を始める");
  expect(inspect).toHaveBeenCalledOnce();
  expect(text()).toContain("ログイン画面");
  expect(button("改善案と下書き").disabled).toBe(true);
  expect(localStorage.getItem(localStorage.key(0)!)).not.toContain("local-only");
});

it("定期点検は許可した日数と範囲だけ。3回で終了し、停止後は再開しない", async () => {
  vi.useFakeTimers();
  const inspect = vi.fn<InspectPage>(async request => observe(request));
  const day = 86_400_000;
  await render({ inspect });
  await act(async () => changeInput(node.querySelector("textarea")!, scope.site + "\n" + scope.site + "/help"));
  await click("この範囲で3回を許可");
  await act(async () => vi.advanceTimersByTimeAsync(day - 1).then(() => {}));
  expect(inspect).not.toHaveBeenCalled();
  for (let i = 0; i < 4; i++) await act(async () => vi.advanceTimersByTimeAsync(day).then(() => {}));
  expect(inspect.mock.calls.map(([r]) => r.url)).toEqual(Array(3).fill([scope.site + "/", scope.site + "/help"]).flat());
  expect(text()).toContain("定期点検が終了");
  await click("この範囲で3回を許可");
  await click("停止する");
  await act(async () => vi.advanceTimersByTimeAsync(day * 8).then(() => {}));
  expect(inspect).toHaveBeenCalledTimes(6);
});

it("週ごとの巡回も画面が隠れたら終了し、再表示で未承認の巡回を始めない", async () => {
  vi.useFakeTimers();
  const inspect = vi.fn<InspectPage>(async request => observe(request));
  await render({ inspect });
  const interval = node.querySelector<HTMLSelectElement>('[aria-label="点検間隔"]')!;
  await act(async () => { interval.value = "7"; interval.dispatchEvent(new Event("change", { bubbles: true })); });
  await click("この範囲で3回を許可");
  await act(async () => vi.advanceTimersByTimeAsync(7 * 86_400_000).then(() => {}));
  expect(inspect).toHaveBeenCalledOnce();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  hidden.mockReturnValue(false);
  await act(async () => vi.advanceTimersByTimeAsync(14 * 86_400_000).then(() => {}));
  expect(inspect).toHaveBeenCalledOnce();
});

it("広告や解析は個別操作だけで読み、手入力とは区別する。記録に残さない", async () => {
  const ga4Report = vi.fn(async () => ({ metadata: { timeZone: "UTC" }, rowCount: 1,
    metricHeaders: [{ name: "sessions" }, { name: "keyEvents" }], rows: [{ metricValues: [{ value: "43" }, { value: "9" }] }] }));
  const expiresAt = Date.now() + 8000;
  const readMetrics = createMetricsReader(() => ({ ...scope, provider: "ga4", permission: "read", cost: "no-additional-charge",
    connectionId: "manual-consent", resourceId: "256", expiresAt, timeZone: "UTC" }),
    { ga4Report, googleAdsTotals: vi.fn(), metaInsights: vi.fn() });
  await render({ inspect: async (request) => observe(request), readMetrics });
  await click("点検を始める");
  await click("改善案と下書き");
  expect(ga4Report).not.toHaveBeenCalled();
  await click("許可済みの集計を1回読む");
  expect(text()).toContain("接続先で取得");
  expect(text()).toContain("セッション　43");
  await act(async () => {
    const manual = node.querySelectorAll("input");
    for (const [index, value] of ["2026-01-01", "2026-01-07", "Asia/Tokyo", "８１"].entries()) {
      changeInput(manual[index], value);
    }
  });
  await click("手入力を反映");
  expect(text()).toContain("セッション　81");
  expect(text()).toContain("キーイベント　未確認");
  expect(ga4Report).toHaveBeenCalledOnce();
  expect(localStorage.getItem(localStorage.key(0)!)).not.toContain("sessions");
});

it("Googleの集計は対象の指定と毎回の費用確認後のみ。Metaへの変更で選択を破棄する", async () => {
  const googleReader = vi.fn(() => vi.fn(async () => ({ ok: false as const, reason: "disconnected" as const })));
  await render({ inspect: async request => observe(request), googleReader });
  await click("点検を始める");
  await click("改善案と下書き");
  const run = () => button("許可済みの集計を1回読む");
  expect(run().disabled).toBe(true);
  const id = node.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
  const cost = [...node.querySelectorAll("label")].find(l => l.textContent?.includes("追加料金"))!.querySelector("input")!;
  await act(async () => changeInput(id, "5555555"));
  expect(run().disabled).toBe(true);
  await act(async () => cost.click());
  expect(run().disabled).toBe(false);
  expect(googleReader).not.toHaveBeenCalled();
  await click("許可済みの集計を1回読む");
  expect(googleReader).toHaveBeenCalledWith(expect.objectContaining({ resourceId: "5555555", noAdditionalCharge: true }));
  expect(text()).toContain("標準配置を確認できません");
  expect(run().disabled).toBe(true);
  const select = node.querySelector<HTMLSelectElement>('[aria-label="情報源"]')!;
  const choose = (value: string) => act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await choose("meta-ads");
  expect(text()).toContain("自動取得に対応していません");
  expect(text()).not.toContain("許可済みの集計を1回読む");
  await choose("ga4");
  expect(node.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("");
  expect(googleReader).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(localStorage)).not.toContain("5555555");
});

it("英語表示で履歴を復元し、未計測の項目を区別する", async () => {
  state.locale = "en";
  const inspect: InspectPage = async request => observe(request);
  await render({ inspect });
  await click("Start inspection");
  await render({ scope: { ...scope, profileId: "another" }, inspect });
  expect(text()).not.toContain("History for this job");
  await render({ inspect });
  expect(text()).toContain("History for this job");
  expect(text()).toContain("Not checked");
  await click("Ideas and drafts");
  await click("Create draft");
  expect(node.querySelector<HTMLTextAreaElement>('[aria-label="Campaign draft"]')?.value).toContain("separate approval");
});

it("再点検、画面切替、定期巡回でも比較・手入力・編集内容を保持し、上書き前に確認する", async () => {
  vi.useFakeTimers();
  const props = { sessionKey: {}, inspect: async (request: InspectionRequest) =>
    observe(request, { price: request.site === other.site }), comparisonScopes: [other] };
  await render(props);
  await click("点検を始める");
  await click("改善案と下書き");
  await click("1ページを読み比較に追加");
  for (const [i, value] of ["2025-01-01", "2025-01-07", "Asia/Tokyo", "３，２１０"].entries()) {
    await act(async () => changeInput(node.querySelectorAll("input")[i + 1], value));
  }
  await click("手入力を反映");
  await click("下書きを作る");
  const draft = () => node.querySelector<HTMLTextAreaElement>('[aria-label="施策の下書き"]')!;
  expect(draft().value).toContain("比較の根拠");
  expect(draft().value).toContain("3210");
  await act(async () => changeInput(draft(), "local-edit"));
  await click("結果");
  await click("改善案と下書き");
  expect(draft().value).toBe("local-edit");
  await click("この範囲で3回を許可");
  await act(async () => vi.advanceTimersByTimeAsync(86_400_000).then(() => {}));
  await click("停止する");
  await click("点検を始める");
  await act(async () => { root.render(null); });
  await render(props);
  await click("改善案と下書き");
  expect(draft().value).toBe("local-edit");
  expect(text()).toContain("セッション　3210");
  expect(text()).toContain("比較先の1件中1件");
  expect(localStorage.getItem(localStorage.key(0)!)).not.toContain("local-edit");
  await click("下書きを作り直す");
  await click("残す");
  expect(draft().value).toBe("local-edit");
  await click("下書きを作り直す");
  await click("置き換える");
  expect(draft().value).not.toBe("local-edit");
  await act(async () => { root.render(null); });
  await render({ ...props, sessionKey: {} });
  await click("改善案と下書き");
  expect(draft()).toBeNull();
});

it("許可の更新・別サイトから戻ったときも同じタブの下書きだけを復元する", async () => {
  const props = { sessionKey: {}, inspect: async (request: InspectionRequest) => observe(request) };
  const draft = () => node.querySelector<HTMLTextAreaElement>('[aria-label="施策の下書き"]');
  await render(props);
  await click("点検を始める");
  await click("改善案と下書き");
  await click("下書きを作る");
  await act(async () => changeInput(draft()!, "local-draft"));
  const renewed = { ...scope, expiresAt: Date.now() + 60_000 };
  await render({ ...props, scope: renewed });
  await click("改善案と下書き");
  expect(draft()?.value).toBe("local-draft");
  for (const change of [{ site: other.site }, { jobId: "another" }, { profileId: "other" }]) {
    await render({ ...props, scope: { ...renewed, ...change } });
    await click("点検を始める");
    await click("改善案と下書き");
    expect(draft()).toBeNull();
    await render({ ...props, scope: renewed });
    await click("改善案と下書き");
    expect(draft()?.value).toBe("local-draft");
  }
  await render({ ...props, scope: { ...scope, expiresAt: Date.now() + 23 * 86_400_000 } });
  expect(text()).toContain("最長22日");
  expect(draft()).toBeNull();
});

it("削除は本人の確認後だけにし、無関係の設定を変えない", async () => {
  localStorage.setItem("other.setting", "saved");
  await render({ inspect: async request => observe(request) });
  await click("点検を始める");
  await click("この仕事の点検履歴を消す");
  await click("戻る");
  expect(text()).toContain("見つかった項目");
  await click("この仕事の点検履歴を消す");
  await click("確認して消す");
  expect(text()).not.toContain("見つかった項目");
  expect(localStorage.getItem("other.setting")).toBe("saved");
});

it("再起動後の本人用一覧で前の仕事だけを消す。仕事へ渡さず、開いた点検結果も削除に追従する", async () => {
  const earlier = { ...other, jobId: "job-before", profileId: "separate", expiresAt: 100 };
  saveInspections([{ ...earlier, url: earlier.site + "/", ok: false, reason: "timeout", attemptedAt: 50 }]);
  localStorage.setItem("other.setting", "saved");
  const inspect = vi.fn<InspectPage>(async request => observe(request, { headings: 2 }));
  const onEvidence = vi.fn();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<>
    <SiteInspectionPanel scope={scope} inspect={inspect} checkPermission={() => true} onEvidence={onEvidence} />
    <InspectionHistorySettings />
  </>));
  await click("点検を始める");
  expect(text()).not.toContain(earlier.site);
  await click("履歴を見る");
  const list = () => [...node.querySelectorAll(".uci-archive article")];
  expect(list()).toHaveLength(2);
  expect(list()[1].textContent).toContain(earlier.site);
  expect(list()[0].textContent).toContain("大見出し 2");
  expect(node.querySelector(".uci-archive a")).toBeNull();
  await act(async () => list()[1].querySelector("button")!.click());
  await click("戻る");
  expect(inspectionHistory(earlier)).toHaveLength(1);
  await act(async () => list()[1].querySelector("button")!.click());
  await click("確認して消す");
  expect(text()).not.toContain(earlier.site);
  expect(inspectionHistory(earlier)).toEqual([]);
  expect(inspectionHistory(scope)).toHaveLength(1);
  expect(text()).toContain("見つかった項目");
  await click("すべて消す");
  await click("一覧を閉じる");
  await click("履歴を見る");
  expect(text()).not.toContain("確認して消す");
  await click("すべて消す");
  await click("確認して消す");
  expect(text()).not.toContain("見つかった項目");
  expect(text()).toContain("保存した点検 0件");
  expect(inspectionHistory(scope)).toEqual([]);
  expect(localStorage.getItem("other.setting")).toBe("saved");
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(onEvidence).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

it("確認中の追加・保存失敗では完了を表示しない。書き込みを再試行できる", async () => {
  state.locale = "en";
  const failed = { ...scope, url: scope.site + "/", ok: false as const, reason: "timeout" as const, attemptedAt: 100 };
  saveInspections([failed]);
  await act(async () => root.render(<InspectionHistorySettings />));
  await click("View history");
  await click("Delete all");
  saveInspections([{ ...failed, attemptedAt: 200 }]);
  await click("Confirm deletion");
  expect(text()).toContain("History changed");
  expect(text()).toContain("Saved checks · 2");
  expect(text()).not.toContain("Confirm deletion");
  await click("Delete this check");
  const store = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("local-only"); });
  await click("Confirm deletion");
  expect(text()).toContain("Could not delete");
  expect(text()).not.toContain("local-only");
  expect(text()).not.toContain("Deleted the selected history");
  expect(inspectionHistory(scope)).toHaveLength(2);
  store.mockRestore();
  await click("Delete this check");
  await click("Confirm deletion");
  expect(inspectionHistory(scope)).toEqual([failed]);
});

it("クリック数が表示回数を上回る場合は率を出さず確認を案内する", async () => {
  await render({ inspect: async request => observe(request) });
  await click("点検を始める");
  await click("改善案と下書き");
  const source = node.querySelector<HTMLSelectElement>('[aria-label="情報源"]')!;
  await act(async () => { source.value = "google-ads"; source.dispatchEvent(new Event("change", { bubbles: true })); });
  for (const [index, value] of ["2025-03-01", "2025-03-12", "Asia/Tokyo", "100", "102"].entries()) {
    await act(async () => changeInput(node.querySelectorAll("input")[index], value));
  }
  await click("手入力を反映");
  expect(text()).toContain("クリック率　未確認");
  expect(text()).toContain("上回っています");
});
