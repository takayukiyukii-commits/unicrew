"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { accounts, checkCli, onLoginChange, type LoginAccount, type LoginPhase } from "@/lib/browser-auth";

type Text = (ja: string, en: string) => string;
export function useText(): Text {
  const { locale } = useTranslation();
  return (ja, en) => locale === "ja" ? ja : en;
}

export function describe(phase: LoginPhase, t: Text): string {
  const names: Record<LoginPhase, string> = {
    idle: t("未承認", "Not approved"),
    restarted: t("再起動後のため、もう一度承認してください。", "Approve again after restarting."),
    approval: t("本人の承認待ちです。", "Waiting for your approval."),
    opening: t("確認画面で接続先を確認してください。", "Check the sign-in details in the confirmation window."),
    manual: t("専用の窓でログインし、この画面に戻ってください。", "Sign in in the separate window, then return here."),
    reading: t("1Passwordで本人確認を済ませてください。", "Confirm your identity in 1Password."),
    setupRequired: t("1PasswordアプリのアカウントとCLI連携を確認してください。今回は手入力でも続けられます。",
      "Check your account and enable CLI integration in the 1Password desktop app. You can continue manually."),
    lockedOrDenied: t("ロック中、許可の取り消し、連携の未設定、項目の不一致などで入力できませんでした。手入力もできます。",
      "Check for a locked account, denied request, missing app integration or incorrect item ID. You can sign in manually."),
    unavailable: t("署名を確認できる1Password CLI v2が必要です。手入力もできます。",
      "A verified 1Password CLI v2 is required. You can sign in manually."),
    unsupportedForm: t("入力を確認できませんでした。専用の窓で内容を確認し、手入力してください。",
      "Could not confirm the fill. Check the fields and continue manually."),
    verify: t("専用の窓で入力内容を確かめて送信し、追加の本人確認を済ませてください。",
      "Review and submit the form in the sign-in window. Complete any extra verification yourself."),
    ready: t("この仕事で使用中", "In use for this job"),
    cancelled: t("停止しました。再開には承認が必要です。", "Stopped. Approve again to resume."),
    moved: t("タブの移動または仕事の終了で停止しました。", "Stopped after changing tabs or ending the job."),
    expired: t("許可の期限が切れました。もう一度承認してください。", "Permission expired. Please approve again."),
    revoked: t("解除済み。専用区画の保存データは端末に残っています。", "Revoked. Local site data remains on this device."),
    failed: t("専用の窓を開けませんでした。WebView2をご確認ください。", "Could not open the sign-in window. Check WebView2."),
  };
  return names[phase] ?? names.failed;
}

export function useConnections() {
  const serial = useRef({ latest: 0 });
  const [entries, setEntries] = useState<LoginAccount[]>([]);
  const [failure, setFailure] = useState<"unsupported" | "storage" | "connection">();
  const reload = useCallback(async () => {
    const id = ++serial.current.latest;
    try {
      const list = await accounts();
      if (serial.current.latest !== id) return;
      setEntries(list);
      setFailure(undefined);
    } catch (e) {
      if (serial.current.latest !== id) return;
      setEntries([]);
      setFailure(e === "BROWSER_AUTH_STORAGE" ? "storage" : e === "BROWSER_AUTH_UNAVAILABLE" ? "unsupported" : "connection");
    }
  }, []);
  useEffect(() => {
    let disposed = false;
    const guard = serial.current;
    let unsubscribe: (() => void) | undefined;
    void onLoginChange(() => { if (!disposed) void reload(); }).then(stop => {
      if (disposed) { stop(); return; }
      unsubscribe = stop;
      void reload();
    }).catch(() => { if (!disposed) setFailure("connection"); });
    return () => { disposed = true; ++guard.latest; unsubscribe?.(); };
  }, [reload]);
  return { entries, failure, reload };
}

export function Unavailable({ reason }: { reason: string }) {
  const t = useText();
  return <p role="status" className="text-xs">{reason === "storage"
    ? t("保存した接続を読めません。登録データは上書きしません。", "Could not read saved connections. Existing data will be preserved.")
    : reason === "unsupported"
      ? t("専用ログインはWindows版で利用できます。ほかのOSでは通常のブラウザでログインしてください。",
        "Dedicated sign-in is available on Windows. On other systems, sign in in your usual browser.")
      : t("接続状態を確認できません。Windows版の本体で開き直してください。",
        "Could not check sign-in status. Reopen the Windows desktop app.")}</p>;
}

export function CliSetup() {
  const t = useText();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string>();
  async function guide(page: "install" | "terms" | "agents") {
    const urls = {
      install: "https://www.1password.dev/cli/get-started",
      terms: "https://1password.com/legal/api-sdk-terms-of-service",
      agents: "https://support.1password.com/1password-for-agents/",
    };
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_web_page", { url: urls[page] });
    } catch {
      setNotice(t("公式ページを開けませんでした。", "Could not open the official page."));
    }
  }
  async function test(choose: boolean) {
    setPending(true);
    try {
      const version = await checkCli(choose);
      setNotice(version ? t("署名と版を確認しました。保管庫には接続していません。", "Signature and version verified. No vault was opened.") + " v" + version
        : t("選択を取り消しました。", "Selection cancelled."));
    } catch (e) {
      setNotice(e === "BROWSER_AUTH_UNTRUSTED" ? t("正規の署名を確認できません。公式のop.exeを選んでください。",
        "Could not verify the publisher. Select the official op.exe.")
        : e === "BROWSER_AUTH_VERSION" ? t("CLI v2の版を確認できません。", "Could not confirm CLI v2.")
        : t("署名を確認できるop.exeが見つかりません。", "No verified op.exe was found."));
    } finally { setPending(false); }
  }
  return <details className="uc-auth-hint">
    <summary><SettingTile item={{icon:"KeyRound",tone:"amber"}} />{t("1Password CLIの準備と確認", "Set up and check 1Password CLI")}</summary>
    <p>{t("Windows版の1PasswordとCLI v2を公式サイトから別途導入し、Windows Helloと「設定 → 開発者 → 1Password CLIと連携」を有効にしてください。利用には1Passwordの契約が必要です。",
      "Install 1Password for Windows and CLI v2 separately from 1Password. Enable Windows Hello and Settings → Developer → Integrate with 1Password CLI. A subscription is required.")}</p>
    <p>{t("公式の手動導入例はProgram Files内の「1Password CLI」フォルダーです。別の場所は本人が選べます。選択は今回の起動中だけ有効です。",
      "The manual installation example uses the 1Password CLI folder in Program Files. You can select another location for this session.")}</p>
    <div className="uc-auth-line">
      <button type="button" disabled={pending} onClick={() => void test(false)}>{t("検出して版を確認", "Detect and check version")}</button>
      <button type="button" disabled={pending} onClick={() => void test(true)}>{t("op.exeを選ぶ", "Choose op.exe")}</button>
    </div>
    {notice && <p role="status">{notice}</p>}
    <p>{t("開発者向け規約の再配布制限によりCLIは同梱しません。UNICREWは独立したアプリです。1Password for Agentsの認定連携は使用しません。",
      "Developer terms restrict redistribution, so the CLI is installed separately. UNICREW is independent and does not use the certified 1Password for Agents integration.")}</p>
    <div className="uc-auth-line">
      <button type="button" onClick={() => void guide("install")}>{t("公式の導入手順", "Installation guide")}</button>
      <button type="button" onClick={() => void guide("terms")}>{t("開発者向け規約", "Developer terms")}</button>
      <button type="button" onClick={() => void guide("agents")}>1Password for Agents</button>
    </div>
  </details>;
}
