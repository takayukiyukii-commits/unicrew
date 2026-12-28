"use client";

import { SettingRow } from "@/components/SettingsLayout";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { isClaudeConnection, readStatus, type ConnectionStatus } from "@/lib/office/claude-connection";
import { claudeConnectionStatus, isTauri } from "@/lib/tauri";
import { appsAvailable } from "@/lib/mcp-apps/screen";
import type { AppSettings } from "@/lib/types";
import { AgentIcon } from "./office/AgentIcon";

// 画面には「Claude」とだけ出す（Agent SDK の名前の決まり・計画 4.7）。
export function ClaudeConnectionSettings({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<ConnectionStatus | null | undefined>(undefined);
  const check = useCallback(() => {
    if (!isTauri()) return setStatus(null);
    setStatus(undefined);
    claudeConnectionStatus().then((raw) => setStatus(readStatus(raw)), () => setStatus(null));
  }, []);
  useEffect(() => { check(); }, [check]);
  const value = isClaudeConnection(settings.claudeConnection) ? settings.claudeConnection : "sdk";
  const missing = status && value === "sdk" ? !status.node ? "node" : !status.bridge ? "bridge" : !status.claude ? "claude" : null : null;
  return <section className="space-y-2 text-[13px]">
    <SettingRow item="claudeConnection">
      <span><AgentIcon provider="claude" />{t("settingsItem.claudeConnection")}</span>
      <select data-testid="setting-claudeConnection" aria-describedby="claude-connection-help"
        className="min-w-0 max-w-full rounded-md border bg-[var(--color-surface)] px-2 py-1.5" value={value}
        onChange={(e) => onChange({ ...settings, claudeConnection: e.target.value === "cli" ? "cli" : undefined })}>
        <option value="sdk">{t("claudeConnection.sdk")}</option>
        <option value="cli">{t("claudeConnection.cli")}</option>
      </select>
    </SettingRow>
    <p id="claude-connection-help" className="text-xs leading-relaxed text-[var(--color-secondary-text)]">
      {t(value === "sdk" ? "claudeConnection.sdkHelp" : "claudeConnection.cliHelp")}{" "}
      <span role="status">{status === undefined ? t("claudeConnection.check")
        : status === null ? t("claudeConnection.unknown")
        : missing ? t(`claudeConnection.missing.${missing}`)
        : status.last === "cli" && value === "sdk" && status.reason
          ? t(status.reason === "claude_old" ? "claudeConnection.fellBackOld" : "claudeConnection.fellBack")
        : status.last ? t(`claudeConnection.last.${status.last}`) : t("claudeConnection.ready")}</span>{" "}
      <button type="button" className="underline" onClick={check}>{t("compact.checkAgain")}</button>
    </p>
    <McpAppsSetting settings={settings} onChange={onChange} />
  </section>;
}

/** MCP の道具が返す画面（追補636）。つなぎ方が SDK のときだけ使えるので、ここに並べる。 */
function McpAppsSetting({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const { t } = useTranslation();
  const [windows, setWindows] = useState(true);
  useEffect(() => setWindows(appsAvailable()), []);
  return <div>
    <SettingRow item="mcpApps">
      <input data-testid="setting-mcpApps" type="checkbox" role="switch" aria-describedby="mcp-apps-help" disabled={!windows}
        checked={windows && settings.mcpApps !== false} onChange={(e) => onChange({ ...settings, mcpApps: e.target.checked ? undefined : false })} />
      {t("settingsItem.mcpApps")}
    </SettingRow>
    <p id="mcp-apps-help" className="text-xs leading-relaxed text-[var(--color-secondary-text)]">{t("mcpApps.help")}
      {!windows ? " " + t("mcpApps.windowsOnly") : settings.claudeConnection === "cli" ? " " + t("mcpApps.sdkOnly") : ""}</p>
  </div>;
}
