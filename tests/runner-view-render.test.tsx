import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toasts = vi.hoisted(() => [] as string[]);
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
  beforeEach(() => {
    localStorage.clear();
    setLocale("ja");
    toasts.length = 0;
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
});
