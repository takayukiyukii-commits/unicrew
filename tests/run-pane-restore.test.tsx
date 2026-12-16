import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 長く動いている仕事の記録：始まりの行のあとに 100KB 以上の出力が続き、終わりの行は無い
const log = vi.hoisted(() => {
  const lines = [JSON.stringify({ type: "run.started", run_id: "r-1", title: "long running job" })];
  for (let i = 0; i < 1000; i++) lines.push(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(100) }] } }));
  return lines.join("\n") + "\n";
});

vi.mock("@/lib/tauri", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tauri")>()),
  fileTail: vi.fn(async (_path: string, maxBytes: number) => {
    const bytes = new TextEncoder().encode(log);
    const part = bytes.length > maxBytes ? bytes.slice(bytes.length - maxBytes) : bytes;
    return { text: new TextDecoder().decode(part), size: bytes.length, modified_ms: Date.now() };
  }),
  pathExists: vi.fn(async () => true),
}));
vi.mock("@/lib/toast", () => ({ showToast: () => {} }));

import RunPane from "@/components/RunPane";
import { setLocale } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("RUNner の画面で前の一覧から開き直した、長く動いている仕事（監査 第4回）", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    setLocale("ja");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("始まりの行が末尾の読み幅より前にあっても、動いている仕事として［止める］を出す", async () => {
    expect(new TextEncoder().encode(log).length).toBeGreaterThan(64 * 1024);
    await act(async () => {
      root.render(<RunPane goalKey="abcd1234" folder="D:/run-work/abcd1234" title="long running job" />);
    });
    // 最初の読み込み（非同期）を待つ
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const stop = [...host.querySelectorAll("button")].find((b) => b.textContent === "止める");
    expect(stop, "止めるボタン").toBeDefined();
  });

  it("追加の指示を書きかけなら、終了の確認が数える印を付ける", async () => {
    await act(async () => {
      root.render(<RunPane goalKey="abcd1234" folder="D:/run-work/abcd1234" title="long running job" />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(host.querySelector("[data-quit-draft]")).toBeNull();
    const field = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "書きかけ");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector("[data-quit-draft]")).not.toBeNull();
  });
});
