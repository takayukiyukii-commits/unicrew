"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { forgetUsage } from "@/lib/office/usage-watch";
import { closeSignedOut } from "@/lib/sign-out";
import type { LoginProgressHandlers } from "@/lib/tauri";
import { showToast } from "@/lib/toast";

type LoginStage = "idle" | "starting" | "waiting_browser" | "polling" | "done" | "failed";
type Options = {
  provider: string;
  open: boolean;
  listen: (handlers: LoginProgressHandlers) => Promise<() => void>;
  launch: (id: string) => Promise<void>;
  status: () => Promise<{ logged_in: boolean | null }>;
  refresh: () => Promise<void>;
};

// CLI がログインを担当する。画面では起動と終了の通知を受け、通知が届かないときは状態だけ確かめる。
export function useProviderLogin({ provider, open, listen, launch, status, refresh }: Options) {
  const { t } = useTranslation();
  const [stage, setStage] = useState<LoginStage>("idle");
  const [url, setUrl] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  const active = useRef<string | null>(null);
  // 1回の完了で1度だけ。別のアカウントに替えても、つながったままの AI は前のログインで答え続けるので、手の空いた接続を止める。
  const signedIn = useRef(() => {});
  signedIn.current = () => {
    forgetUsage();
    void closeSignedOut(provider).then((closed) => { if (!closed && again) showToast(t("settings.loginAgain.stillOpen"), "error"); });
  };
  const finish = useCallback((id: string, ok: boolean) => {
    if (active.current !== id) return;
    active.current = null;
    setWaiting(null);
    setUrl(null);
    setStage(ok ? "done" : "failed");
    if (ok) signedIn.current();
  }, []);

  // 画面の表示段階が変わっても、通知の登録を外さない。
  useEffect(() => {
    let alive = true;
    let stop: (() => void) | undefined;
    void listen({
      onBrowserOpened: (value, id) => {
        if (!alive || !id || active.current !== id) return;
        setUrl(value);
        setStage("waiting_browser");
      },
      onDone: (success, id) => {
        if (!alive || !id) return;
        // 設定の「登録した接続」で始めたログイン（cli_profile/manage.rs）。残りを聞き直すだけ
        if (id.startsWith("profile-")) forgetUsage();
        finish(id, success);
      },
    }).then((end) => {
      if (alive) stop = end;
      else end();
    }, () => { if (alive) console.warn("ログインの通知を受け取れないため、状態を定期的に確認します"); });
    return () => { alive = false; stop?.(); };
  }, [finish, listen]);

  useEffect(() => {
    if (waiting === null) return;
    const timeout = setTimeout(() => finish(waiting, false), 15 * 60_000);
    return () => clearTimeout(timeout);
  }, [waiting, finish]);

  useEffect(() => {
    // ログイン済みからのやり直しでは、状態は始めから「済み」。終わりは CLI の知らせだけで決める。
    if (!open || waiting === null || again) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (!alive || active.current !== waiting) return;
      if (!document.hidden) {
        try {
          const result = await status();
          if (!alive || active.current !== waiting) return;
          if (result.logged_in === true) return finish(waiting, true);
        } catch {
          if (alive && active.current === waiting) setStage("polling");
        }
      }
      if (alive && active.current === waiting) timer = setTimeout(check, 2_000);
    };
    timer = setTimeout(check, 2_000);
    return () => { alive = false; clearTimeout(timer); };
  }, [open, waiting, again, status, finish]);

  const prior = useRef(stage);
  useEffect(() => {
    // Codex のやり直しは、ブラウザを開くところまで来ると、前のログインが外れている。
    const changed = stage === "done" || stage === "failed" || (again && stage === "waiting_browser");
    if (open && prior.current !== stage && changed) void refresh();
    prior.current = stage;
  }, [stage, open, again, refresh]);

  /** signedIn は、ログイン済みと出ている人がやり直すとき（期限切れでも CLI は「済み」と答える）。 */
  const start = async (signedIn = false) => {
    if (active.current !== null) return;
    const id = crypto.randomUUID();
    active.current = id;
    setAgain(signedIn);
    setWaiting(id);
    setUrl(null);
    setStage("starting");
    try {
      await launch(id);
    } catch (error) {
      finish(id, false);
      if (!String(error).includes("BUSY")) return;
      // 始めていないので、失敗とは出さない。
      setStage("idle");
      showToast(t("settings.loginAgain.busy"), "error");
    }
  };
  return { stage, url, start, again, pending: waiting !== null };
}
