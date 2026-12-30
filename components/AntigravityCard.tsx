"use client";

import { AlertCircle, CheckCircle2, ExternalLink, Loader2, LogIn } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import type { AntigravityStatus } from "@/lib/tauri";
import { OfficialMark } from "./office/AgentIcon";
import { ProviderLogout } from "./ProviderLogout";
import type { useProviderLogin } from "./useProviderLogin";

/** 設定の Google 系の欄。個人の Google アカウントで使う AI。 */
export function AntigravityCard({ status, refreshing, login, refresh }: {
  status: AntigravityStatus | null;
  refreshing: boolean;
  login: ReturnType<typeof useProviderLogin>;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const signedIn = status?.installed ? status.logged_in : false;
  return (
    <div data-ai-row="antigravity" tabIndex={-1} className="mb-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className="text-[12.5px] font-semibold"><OfficialMark inline provider="antigravity" />{t("settings.antigravity.title")}</span>
        {!status ? (
          <span className="text-[10.5px] text-[var(--color-muted)]">{t(refreshing ? "common.checking" : "providerOverview.state.unknown")}</span>
        ) : status.installed ? (
          <span className="inline-flex items-center gap-1 text-[10.5px] text-emerald-600"><CheckCircle2 size={12} />{status.version ?? t("settings.acp.installedShort")}</span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--color-muted)]"><AlertCircle size={12} />{t("settings.acp.notInstalledShort")}</span>
        )}
      </div>
      <p className="text-[11.5px] leading-relaxed text-[var(--color-muted)]">{t("settings.antigravity.about")} {t("settings.antigravity.shared")}</p>
      {status && !status.installed && (
        <a href="https://antigravity.google/docs/getting-started" target="_blank" rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1 text-[11.5px] text-[var(--color-accent)] hover:underline">
          {t("settings.antigravity.install")}<ExternalLink size={11} />
        </a>
      )}
      {status?.installed && (
        <>
          {signedIn === true && <p className="mt-2 flex items-center gap-1.5 text-[12px] text-emerald-600"><CheckCircle2 size={13} />{t("settings.antigravity.ready")}</p>}
          {signedIn === null && !login.pending && <p className="mt-2 text-[12px] text-[var(--color-muted)]">{t("settings.antigravity.unknown")}</p>}
          {login.pending ? (
            <p role="status" className="mt-2 flex items-center gap-1.5 text-[12px] text-[var(--color-text)]">
              <Loader2 size={13} className="shrink-0 animate-spin" />{t("settings.antigravity.waiting")}
            </p>
          ) : signedIn !== true && (
            <>
              {login.stage === "failed" && <p role="alert" className="mt-2 flex items-center gap-1.5 text-[12px] text-red-600"><AlertCircle size={13} />{t("settings.antigravity.failed")}</p>}
              <button type="button" onClick={() => void login.start()}
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md bg-[var(--color-accent)] px-3 py-2 text-[12.5px] font-medium text-[var(--color-surface)] hover:opacity-90">
                <LogIn size={13} />{t("settings.antigravity.login")}
              </button>
            </>
          )}
          {signedIn !== false && !login.pending && <ProviderLogout provider="antigravity" refresh={refresh} />}
        </>
      )}
    </div>
  );
}
