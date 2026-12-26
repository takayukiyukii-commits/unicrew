import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePreviewTabs } from "@/components/office/PreviewTabs";
import type { LoginAccount } from "@/lib/browser-auth";
import type { OfficeRun } from "@/lib/office/types";
import type { AppSettings } from "@/lib/types";

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: ipc.listen }));
vi.mock("@/lib/web-view", () => ({useBrowserSupport: () => true}));
vi.mock("@/lib/i18n", () => ({ useTranslation: () => ({locale: "ja", t: (key: string) => key}) }));
vi.mock("@/components/BrowserSurface", () => ({
  BrowserSurface: ({page}: {page: {workspace?: object}}) => <div data-surface={page.workspace ? "protected" : "private"} />,
}));

const run = { officeId: "office", jobId: "job-1226", staff: {lead: {status: "working"}},
  usage: {startedAt: 1, title: "商品ページを確認"} } as unknown as OfficeRun;
const site = "https://shop.example.org";
let root: ReturnType<typeof createRoot>;
let panels: ReturnType<typeof usePreviewTabs>;
let event: () => void;
let entry: LoginAccount;

function Office({enabled, width}: {enabled: boolean; width?: number}) {
  const current = usePreviewTabs("office", true,
    {conversationTools: enabled, workspaceTools: enabled, browserTools: enabled, rightPaneWidths: {preview: width}} as AppSettings, run);
  useLayoutEffect(() => { panels = current; }, [current]);
  return current.view;
}
const render = (enabled: boolean, width?: number) => act(async () => root.render(<Office enabled={enabled} width={width} />));
const click = (label: string) => act(async () => {
  const button = [...document.querySelectorAll("button")].find(node => node.textContent?.includes(label));
  expect(button?.disabled).toBe(false);
  button!.click();
});

// jsdom には大きさの通知がない。観測中の要素だけに通知し、タブ終了時の解除も確認する。
const observers = new Set<TestObserver>();
class TestObserver implements ResizeObserver {
  private readonly targets = new Set<Element>();
  constructor(private readonly notify: ResizeObserverCallback) {}
  observe(el: Element) { this.targets.add(el); observers.add(this); }
  unobserve(el: Element) { this.targets.delete(el); if (!this.targets.size) this.disconnect(); }
  disconnect() { this.targets.clear(); observers.delete(this); }
  changed(el: Element) {
    if (this.targets.has(el)) {
      this.notify([{target: el, contentRect: el.getBoundingClientRect()} as ResizeObserverEntry], this);
    }
  }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", TestObserver);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  ipc.listen.mockImplementation(async (_: string, notify: () => void) => { event = notify; return () => {}; });
  ipc.invoke.mockImplementation(async (name: string) => {
    if (name === "browser_auth_accounts") return [structuredClone(entry)];
    if (name === "browser_auth_action" || name === "browser_auth_stop") return;
    throw new Error("想定外の呼び出し");
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  expect(observers.size).toBe(0);
});

it("本人タブは再計測で幅を制限し、窓を広げると設定幅に戻す", async () => {
  await render(false, 900);
  await act(async () => { expect(panels.openPersonal?.(site)).toBe(true); });
  const pane = document.querySelector<HTMLElement>('[data-testid="preview-tabs"]')!;
  const bar = pane.querySelector<HTMLElement>('[data-resize-pane="preview"]')!;
  Object.defineProperty(bar, "getClientRects", {value: () => [new DOMRect(0, 0, 12, 640)]});
  for (const [view, width] of [[1200, "900px"], [900, "740px"], [1200, "900px"]] as const) {
    vi.stubGlobal("innerWidth", view);
    observers.forEach((observer) => observer.changed(pane));
    expect(pane.style.width).toBe(width);
  }
});

it("本人はAIの許可がなくても利用でき、AIへの許可を取り消しても本人のタブを閉じない", async () => {
  await render(false);
  expect(panels.get()).toBeUndefined();
  await act(async () => { expect(panels.openPersonal?.(site)).toBe(true); });
  await render(true);
  expect(panels.get()?.selected?.page.personal).toBe(true);
  await render(false);
  expect(panels.get()).toBeUndefined();
  expect(document.querySelector("[data-surface=private]")).not.toBeNull();
  expect(document.body.textContent).toContain("本人のみ");
});

it("別ページへの移動を断っても、表示中のページの定期点検と予約を保つ", async () => {
  await render(true);
  const desk = panels.get()!;
  const job = desk.jobFor(run, "lead")!;
  await act(async () => {
    const tab = desk.add(new URL(site), job)!;
    tab.status({url: site + "/", back: false, forward: false});
    tab.update("ready");
  });
  const tab = desk.selected!;
  const revision = tab.revision;
  await click("点検");
  await click("この範囲で3回を許可");
  expect(document.body.textContent).toContain("定期点検中");
  await act(async () => tab.update("blocked"));
  expect(tab.phase).toBe("ready");
  expect(tab.revision).toBe(revision);
  expect(document.body.textContent).toContain("web.blocked");
  expect(document.body.textContent).toContain("定期点検中");
  await act(async () => tab.update("loading"));
  expect(document.body.textContent).not.toContain("web.blocked");
  expect(document.body.textContent).not.toContain("定期点検中");
});

it("接続を選んだ後、本人確認を開き直し、仕事名と区画名を渡して期限切れで閉じる", async () => {
  await render(true);
  const desk = panels.get()!;
  const job = desk.jobFor(run, "lead")!;
  await act(async () => { desk.add(new URL(site), job); });
  const tab = desk.selected!;
  entry = { request: {job: job.id, site, profile: "work", connectionID: crypto.randomUUID()},
    label: "営業用", phase: "idle", loginPath: "/login", attempt: null, expiresAt: null, onePassword: false };
  await click("ログイン ·");
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="接続を選択"]')!;
  await act(async () => {
    select.selectedIndex = 1;
    select.dispatchEvent(new Event("change", {bubbles: true}));
  });
  expect(tab.connection).toEqual(entry.request);
  expect(tab.login).toBeUndefined();
  await click("営業用 ·");
  expect(select.closest("[hidden]")).not.toBeNull();
  entry = {...entry, phase:"approval", attempt: crypto.randomUUID()};
  await act(async () => { event(); });
  expect(select.closest("[hidden]")).toBeNull();
  expect(document.querySelector("[data-surface]")).toBeNull();
  await click("今回だけ許可");
  expect(ipc.invoke).toHaveBeenCalledWith("browser_auth_action", {operation: {
    action: "approve", attempt: entry.attempt, jobLabel: run.usage.title, profileLabel: "会社",
  }});
  entry = {...entry, phase:"ready"};
  await act(async () => { event(); });
  expect(tab.protected).toBe(true);
  expect(document.querySelector("[data-surface=protected]")).not.toBeNull();
  entry = {...entry, phase:"expired", attempt:null};
  await act(async () => { event(); });
  expect(tab.login).toBe("expired");
  expect(ipc.invoke).toHaveBeenCalledWith("browser_auth_stop", {job:job.id});
  expect(document.querySelector("[data-surface]")).toBeNull();
  expect(tab.connection).toBeUndefined();
});
