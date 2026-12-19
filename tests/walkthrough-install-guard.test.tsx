// 初回セットアップ（Walkthrough）のインストールボタン多重起動ガードの回帰テスト。
//
// バグ（〜v0.2.48）:
//   install_claude_code は Rust 側で spawn して即 Ok を返すため、フロントが
//   `await installClaudeCode()` の直後に busy を解除していた。結果、
//   ①押しても一瞬でボタンが元に戻る ②進捗も失敗理由も出ない（この画面は
//   claude_install:* を購読していなかった）→ ユーザーは連打する →
//   install.ps1 と winget が同時に走り、winget の固定 Temp パスを取り合って
//   「The process cannot access the file because it is being used by another
//     process」で落ちる（実ユーザー環境で発生）。
//
// 修正: done イベントを受けるまで busy を解除しない（＝ボタンを押せない）。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

let installCalls = 0;
let codexUnavailable = false;
let claudeReady = false;
let waiting: Promise<void> | undefined;
let claudeInstallDone: ((success: boolean) => void) | null = null;
let installedOnly = false;
let loginIds: string[] = [];
let login: import("@/lib/tauri").LoginProgressHandlers = {};

vi.mock("@/lib/tauri", () => ({
  isTauri: () => true,
  claudeStatus: async () => {
    if (waiting) await waiting;
    return { installed: claudeReady || installedOnly, logged_in: claudeReady, version: null, hint: "" };
  },
  codexStatus: async () => {
    if (codexUnavailable) throw Error("PROVIDER_STATUS_TIMEOUT");
    return { installed: false, logged_in: false, version: null, hint: "" };
  },
  installClaudeCode: async () => {
    installCalls += 1;
    // Rust 側と同じく「即返る」= ここで完了を待たない
  },
  installCodex: async () => {},
  startClaudeLogin: async (id: string) => { loginIds.push(id); },
  listenLoginProgress: async (h: typeof login) => { login = h; return () => {}; },
  listenCodexLoginProgress: async () => () => {},
  startCodexLogin: async () => {},
  listenInstallProgress: async (h: { onDone?: (s: boolean) => void }) => {
    claudeInstallDone = (s: boolean) => h.onDone?.(s);
    return () => {};
  },
  listenCodexInstallProgress: async () => () => {},
}));

vi.mock("@/lib/walkthrough", () => ({ markWalkthroughDone: () => {} }));

import { setLocale } from "@/lib/i18n";
import { Walkthrough } from "@/components/Walkthrough";

function prepare(container: HTMLElement, category = "claude_family") {
  return act(async () => container.querySelector<HTMLButtonElement>(`[data-prepare-kind="${category}"]`)!.click());
}

// jsdom の navigator.language は en-US。文言で要素を探すため日本語に固定する。
setLocale("ja");

// @ts-expect-error - React 19 act 環境フラグ
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** ステップ1「AI を動かす部品（CLI）」行のアクションボタン */
function installButton(container: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((b) =>
    /インストール/.test(b.textContent || ""),
  ) as HTMLButtonElement | undefined;
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

describe("Walkthrough インストールボタンの多重起動ガード", () => {
  afterEach(() => {
    installCalls = 0;
    codexUnavailable = claudeReady = installedOnly = false;
    loginIds = [];
    waiting = undefined;
    claudeInstallDone = null;
    vi.clearAllMocks();
  });

  it("導入済みか確かめている間に、誤ってもう一度インストールできない", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    let release!: () => void;
    waiting = new Promise<void>((resolve) => { release = resolve; });
    try {
      await act(async () => {
        root.render(React.createElement(Walkthrough, { open: true, onClose: () => {}, onOpenOffice: () => {} }));
      });
      expect(installButton(container)).toBeUndefined();
      await prepare(container);
      expect(installButton(container)?.disabled).toBe(true);
      installButton(container)?.click();
      expect(installCalls).toBe(0);
      await act(async () => { release(); });
      await settle();
      expect(installButton(container)?.disabled).toBe(false);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("Codex の時間切れで Claude の準備完了を止めず、確認できない間は導入ボタンを出さない", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    claudeReady = true;
    codexUnavailable = true;
    try {
      await act(async () => {
        root.render(React.createElement(Walkthrough, { open: true, onClose: () => {}, onOpenOffice: () => {} }));
      });
      await settle();
      await prepare(container,"openai_family");
      expect(container.textContent).toContain("Codex を準備");
      expect(container.textContent).toContain("自動でもう一度確かめます");
      expect(container.textContent).not.toContain("PROVIDER_STATUS_TIMEOUT");
      expect(installButton(container)).toBeUndefined();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("ログインは終わるまで押し直せず、待ちの文・開く URL・失敗を出し、失敗したらもう一度始められる", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    installedOnly = true;
    const button = () => [...container.querySelectorAll("button")].find((b) => /^(ログイン|ブラウザでログイン中…)$/.test(b.textContent || ""))!;
    const press = () => act(async () => button().click());
    try {
      await act(async () => {
        root.render(React.createElement(Walkthrough, { open: true, onClose: () => {}, onOpenOffice: () => {} }));
      });
      await settle();
      await prepare(container);
      await press();
      await press();
      expect(loginIds).toHaveLength(1);
      expect(button().disabled).toBe(true);
      expect(container.textContent).toContain("Claude を準備中…");
      await act(async () => login.onBrowserOpened!("https://example.com/login", loginIds[0]));
      expect(container.textContent).toContain("ブラウザでサインインしてください…");
      expect(container.querySelector("a[href='https://example.com/login']")).not.toBeNull();
      await act(async () => login.onDone!(false, loginIds[0]));
      expect(container.querySelector("[role=alert]")!.textContent).toContain("ログインに失敗しました");
      expect(container.querySelector("a[href='https://example.com/login']")).toBeNull();
      await press();
      expect(loginIds).toHaveLength(2);
      expect(container.querySelector("[role=alert]")).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("最後の段まで進んで閉じても、開き直せば、準備とログインの段から始められる", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const show = async (open: boolean) => {
      await act(async () => root.render(React.createElement(Walkthrough, { open, onClose: () => {}, onOpenOffice: () => {} })));
      await settle();
    };
    const press = (text: string) => act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent!.includes(text))!.click());
    try {
      await show(true);
      const first = container.textContent;
      await prepare(container, "openai_family");
      await press("Codex は後で");
      expect(container.textContent).not.toContain("スキップして次へ");
      await show(false);
      await show(true);
      expect(container.textContent).toBe(first);
      // 前に「Codex は後で」を押していても、Codex の段を飛ばさない
      await prepare(container, "openai_family");
      expect(container.textContent).toContain("Codex は後で");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("前に開いたときのログイン済みを信じず、開き直したら確かめ直す", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const show = async (open: boolean) => {
      await act(async () => root.render(React.createElement(Walkthrough, { open, onClose: () => {}, onOpenOffice: () => {} })));
      await settle();
    };
    claudeReady = true;
    try {
      await show(true);
      await prepare(container);
      expect(container.querySelector("[data-prepared-start]")).not.toBeNull();
      await show(false);
      claudeReady = false;
      await show(true);
      await prepare(container);
      expect(container.querySelector("[data-prepared-start]")).toBeNull();
      expect(installButton(container)).toBeDefined();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("完了イベントが来るまでボタンは押せず、連打してもインストールは1回だけ", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(Walkthrough, {
          open: true,
          onClose: () => {},
          onOpenOffice: () => {},
        }),
      );
    });
    await settle();

    await prepare(container);
    const btn = installButton(container);
    expect(btn).toBeDefined();
    expect(btn!.disabled).toBe(false);

    // 1回目のクリック
    await act(async () => {
      btn!.click();
    });
    await settle();
    expect(installCalls).toBe(1);

    // 🚨 ここがバグの核心。完了前はボタンが押せない状態で居続けること。
    const during = installButton(container)!;
    expect(during.disabled).toBe(true);

    // 連打しても2回目は走らない
    await act(async () => {
      during.click();
      during.click();
    });
    await settle();
    expect(installCalls).toBe(1);

    // 進捗表示が出ていること（「何も起きない」に見えない）
    expect(container.textContent).toContain("インストール中です");

    // done(false) を受けたら解除され、救済 UI（手動コマンド）が出る
    expect(claudeInstallDone).toBeTypeOf("function");
    await act(async () => {
      claudeInstallDone!(false);
    });
    await settle();

    const after = installButton(container)!;
    expect(after.disabled).toBe(false);
    // 手動コマンドは公式ネイティブインストーラを案内する。
    // （jsdom の UA は Windows ではないので install.sh 側が出る。
    //   重要なのは、事故の元だった winget を案内しなくなったこと）
    expect(container.textContent).toContain("claude.ai/install");
    expect(container.textContent).not.toContain("winget install");

    root.unmount();
    container.remove();
  });
});
