"use client";

import { SettingRow, SettingTile } from "@/components/SettingsLayout";
import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { resultShape, shapeExample } from "@/lib/office/conversation-tools";

const action = "py-1 underline underline-offset-4 disabled:opacity-50";

export function ConversationToolSettings({ settings, onSave }: {
  settings: AppSettings; onSave: (s: AppSettings, base?: AppSettings) => boolean;
}) {
  const { t } = useTranslation();
  const current = typeof settings.conversationJson === "string" ? settings.conversationJson : "";
  const [edit, setEdit] = useState<{ before: string; text: string } | null>(null);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  const raw = edit?.text ?? current;
  const valid = resultShape(raw.trim());
  function type(text: string) {
    setEdit({ before: edit?.before ?? current, text });
    setStatus("");
  }
  function save(value: string) {
    if (edit && edit.before !== current) { setStatus("projectPrefs.conflict"); return; }
    if (!onSave({ ...settings, conversationJson: value || undefined }, settings)) { setStatus("settings.saveFailed"); return; }
    setEdit(null);
    setStatus("chatTools.saved");
  }
  return <div className="grid min-w-0 gap-1.5 text-xs leading-relaxed" data-chat-tools="">
    <SettingRow item="conversationTools">
      <input data-testid="setting-conversationTools" type="checkbox" role="switch" checked={settings.conversationTools === true}
        onChange={(e) => setFailed(!onSave({ ...settings, conversationTools: e.target.checked, ...(!e.target.checked && { settingsTools: undefined, questionTools: undefined, projectTools: undefined, workspaceTools: undefined, browserTools: undefined, githubTools: undefined, privateTools: undefined, linkTools: undefined, feedbackTools: undefined, mcpTools: undefined }) }, settings))} />
      {t("settingsItem.conversationTools")}
    </SettingRow>
    <p>{t("chatTools.use")}</p>
    {settings.conversationTools && <p>{t("chatTools.next")}</p>}
    {failed && <p role="alert">{t("settings.saveFailed")}</p>}
    <details className="min-w-0">
      <summary data-testid="setting-conversationJson" className="cursor-pointer py-1 font-medium"><SettingTile item="conversationJson" />{t("settingsItem.conversationJson")}</summary>
      <p>{t("chatTools.jsonHint")}</p>
      <textarea className="my-1 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-2 font-mono"
        aria-label={t("settingsItem.conversationJson")} rows={3} autoComplete="off" spellCheck={false}
        value={raw} placeholder={shapeExample} aria-invalid={valid === null}
        onChange={(e) => type(e.target.value)} />
      <p>{t("chatTools.jsonTypes")}</p>
      <div className="flex flex-wrap items-center gap-x-4">
        <button className={action} type="button" data-tool-example="" onClick={() => type(shapeExample)}>{t("chatTools.example")}</button>
        <button className={action} type="button" data-tool-save="" disabled={valid === null || !edit}
          onClick={() => { if (valid !== null) save(valid); }}>{t("chatTools.apply")}</button>
        {current && <button className={action} type="button" onClick={() => save("")}>{t("chatTools.clear")}</button>}
        {edit && <button className={action} type="button" onClick={() => { setEdit(null); setStatus(""); }}>{t("common.cancel")}</button>}
      </div>
      {valid === null && <span role="alert">{t("chatTools.invalid")}</span>}
      {status && <span role={status === "chatTools.saved" ? "status" : "alert"}>{t(status)}</span>}
    </details>
  </div>;
}
