import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toasts = vi.hoisted(() => [] as string[]);
const launch = vi.hoisted(() => ({ desktop: true, invoke: vi.fn(), external: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ isTauri: () => launch.desktop }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: launch.invoke }));
vi.mock("@/lib/preview-window", () => ({ openExternal: launch.external }));
vi.mock("@/lib/toast", () => ({ showToast: (m: string) => toasts.push(m) }));
vi.mock("@/components/RunPane", () => ({
  default: ({ goalKey, title }: { goalKey: string; title: string }) => <div data-testid={`runpane-${goalKey}`}>{title}</div>,
}));

import RunnerView from "@/components/RunnerView";
import { requestRunPane } from "@/lib/office/run-view";
import { setLocale } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("RUNner の画面（ターミナルの代わりに仕事の進み具合を流す）", () => {
  let host: HTMLDivElement;
  let root: Root;
  const approval = (label = "承認依頼を確認") =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label)!;
  beforeEach(() => {
    localStorage.clear();
    setLocale("ja");
    toasts.length = 0;
    launch.desktop = true;
    launch.invoke.mockReset();
    launch.external.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("仕事が始まると一覧に出て、進み具合のペインが映り、見ていなければ数を知らせる", () => {
    const unseen: number[] = [];
    act(() => root.render(<RunnerView active={false} onUnseenChange={(n) => unseen.push(n)} />));
    expect(host.textContent).toContain("WEB の RUNner で仕事が始まると");
    let ok = false;
    act(() => { ok = requestRunPane({ key: "abcd1234", folder: "D:/w/abcd1234", title: "競合の料金を調べる" }); });
    expect(ok).toBe(true);
    expect(host.querySelector('[data-testid="runpane-abcd1234"]')?.textContent).toBe("競合の料金を調べる");
    expect(host.querySelector('[data-ptt-id="run:abcd1234"]')).not.toBeNull();
    expect(toasts.at(-1)).toContain("競合の料金を調べる");
    expect(unseen.at(-1)).toBe(1);
    // 開いたら「まだ見ていない」は消える
    act(() => root.render(<RunnerView active={true} onUnseenChange={(n) => unseen.push(n)} />));
    expect(unseen.at(-1)).toBe(0);
    // 開き直しても一覧は残る
    expect(JSON.parse(localStorage.getItem("unicrew.runner.v1") ?? "[]")[0].key).toBe("abcd1234");
  });

  it("画面ができる前に始まった仕事も一覧に出る。見つけただけの仕事は「始まりました」と知らせない", () => {
    expect(requestRunPane({ key: "abcd0001", folder: "D:/w/abcd0001", title: "返事を待っている仕事", found: true })).toBe(false);
    const unseen: number[] = [];
    act(() => root.render(<RunnerView active={false} onUnseenChange={(n) => unseen.push(n)} />));
    expect(host.querySelector('[data-testid="runpane-abcd0001"]')?.textContent).toBe("返事を待っている仕事");
    expect(unseen.at(-1)).toBe(1);
    expect(toasts).toEqual([]);
  });

  it("仕事がなくても本人窓を開ける。起動中の連打は1回で、依頼や判定は渡さない", async () => {
    let finish!: () => void;
    launch.invoke.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    act(() => root.render(<RunnerView active />));
    expect(launch.invoke).not.toHaveBeenCalled();
    const button = approval();
    await act(async () => { button.click(); button.click(); });
    expect(launch.invoke.mock.calls).toEqual([["runner_approvals"]]);
    expect(button.disabled).toBe(true);
    await act(async () => { finish(); });
    expect(button.disabled).toBe(false);
    expect(toasts).toEqual([]);
    expect(launch.external).not.toHaveBeenCalled();
  });

  it("仕事の表示中に窓が開けなくても、判断を示さず同じ仕事のまま再試行できる", async () => {
    act(() => root.render(<RunnerView active />));
    act(() => { requestRunPane({ key: "1234abcd", folder: "D:/w/1234abcd", title: "申請の準備", found: true }); });
    const before = localStorage.getItem("unicrew.runner.v1");
    launch.invoke.mockRejectedValueOnce(new Error("internal error"));
    await act(async () => { approval().click(); });
    expect(toasts).toEqual(["承認の画面を開けませんでした。もう一度お試しください。"]);
    expect(launch.external).not.toHaveBeenCalled();
    expect(approval().disabled).toBe(false);
    await act(async () => { approval().click(); });
    expect(launch.invoke).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="runpane-1234abcd"]')).not.toBeNull();
    expect(localStorage.getItem("unicrew.runner.v1")).toBe(before);
  });

  it("外部ログインの回答先はブラウザの承認一覧。専用窓に認証を引き継がない", async () => {
    act(() => root.render(<RunnerView active />));
    const description = host.querySelector("p[id]")!;
    expect(description.textContent).toContain("再ログイン");
    expect(description.textContent).toContain("メールのリンク");
    expect(approval().getAttribute("aria-describedby")).toBe(description.id);
    await act(async () => { approval("ブラウザで承認依頼に回答").click(); });
    expect(launch.external.mock.calls).toEqual([["https://hub.uni-core.jp/app/run/approvals"]]);
    expect(launch.invoke).not.toHaveBeenCalled();
  });

  it("ブラウザ表示では既存の RUNner の承認一覧だけを開く", async () => {
    launch.desktop = false;
    setLocale("en");
    act(() => root.render(<RunnerView active />));
    expect(host.textContent).not.toContain("private window");
    expect(approval("Review requests").hasAttribute("aria-describedby")).toBe(false);
    await act(async () => { approval("Review requests").click(); });
    expect(launch.invoke).not.toHaveBeenCalled();
    expect(launch.external.mock.calls).toEqual([["https://hub.uni-core.jp/app/run/approvals"]]);
  });
});
