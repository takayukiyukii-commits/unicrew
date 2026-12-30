"use client";

import { useState } from "react";
import { LogOut } from "lucide-react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { agentTitle } from "@/lib/office/agents";
import { forgetUsage } from "@/lib/office/usage-watch";
import { ALL_PROVIDERS } from "@/lib/provider-registry";
import { closeSignedOut, workingInTerminal } from "@/lib/sign-out";
import { providerKeyPresent, providerLogout } from "@/lib/tauri";
import { showToast } from "@/lib/toast";

/** 設定からのログアウト。同じログインをターミナルの CLI も使うので、何が起きるかを見せてから実行する。 */
export function ProviderLogout({ provider, refresh }: { provider: string; refresh: () => Promise<void> }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const name = agentTitle(provider);
    const shared = provider === "codex-acp" ? t("settings.logout.codexShared") : t("settings.logout.shared", { name });
    setBusy(true);
    try {
      const keyed = await providerKeyPresent(provider) ? `\n\n${t("settings.logout.apiKey", { name })}` : "";
      if (!await askUser(`${t("settings.logout.confirmTitle", { name })}\n\n${shared}${keyed}`,
        { ok: t("settings.logout.confirm"), cancel: t("common.cancel") })) return;
      try {
        if (workingInTerminal(provider)) throw new Error("BUSY");
        await providerLogout(provider);
        // Antigravity は、同じ欄にログインのボタンが出る。
        const command = provider === "antigravity" ? undefined : ALL_PROVIDERS.find((p) => p.id === provider)?.loginCommand;
        if (await closeSignedOut(provider)) showToast([t("settings.logout.done"), command && t("settings.logout.again", { command })].filter(Boolean).join("\n"));
        else showToast(t("settings.logout.stillOpen"), "error");
      } catch (error) {
        // 確認の窓を出している間に仕事が始まることもあるので、作業中かどうかは選んだ後に見る（会話の AI は Rust が決める）。
        showToast(t(String(error).includes("BUSY") ? "settings.logout.busy" : "settings.logout.failed"), "error");
      }
      // 時間切れでも、実際にはログアウトが済んでいることがある。
      forgetUsage();
      await refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" data-logout={provider} disabled={busy} onClick={() => void run()}
      className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-[11.5px] text-[var(--color-text)] hover:bg-[var(--color-bg)] disabled:cursor-wait disabled:opacity-50">
      <LogOut size={12} aria-hidden="true" />
      {t("settings.logout.button")}
    </button>
  );
}
