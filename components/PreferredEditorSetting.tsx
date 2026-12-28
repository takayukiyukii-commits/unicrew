"use client";

import { SettingRow } from "@/components/SettingsLayout";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { editorName, installedEditors, isEditorId, type EditorId } from "@/lib/document-open";
import { useTranslation } from "@/lib/i18n";
import { shortcutFor } from "@/lib/shortcuts";
import { useShortcuts } from "@/lib/use-shortcuts";
import { isTauri } from "@/lib/tauri";

export function PreferredEditorSetting({ value, project, onChange }: {
  value?: EditorId;
  project: string | null;
  onChange: (value?: EditorId) => void;
}) {
  const { t } = useTranslation();
  const { bindings } = useShortcuts(project);
  const key = shortcutFor(bindings, "preferred", "office");
  const [revision, setRevision] = useState(0);
  const [list, setList] = useState<EditorId[] | "failed" | undefined>();
  const desktop = isTauri();
  useEffect(() => {
    if (!desktop) return;
    let current = true;
    void installedEditors().then((apps) => {
      if (current) setList(apps);
    }).catch((error) => {
      console.warn("エディタの一覧を取得できませんでした", error);
      if (current) setList("failed");
    });
    return () => { current = false; };
  }, [revision, desktop]);
  const current = isEditorId(value) ? value : undefined;
  const options = Array.isArray(list) ? list : [];
  const absent = current && !options.includes(current);
  const loading = desktop && !list;
  const description = !desktop ? t("preferred.desktop") : loading ? t("preferred.loading")
    : list === "failed" ? t("preferred.lookupFailed") : absent ? t("preferred.missing", { name: editorName(current) })
    : t("preferred.help");
  return <div data-editor-setting="" className="text-xs">
    <div className="flex min-w-0 items-center gap-1">
      <SettingRow item="preferredEditor">
        {t("settingsItem.preferredEditor")}
        <select data-testid="setting-preferredEditor" className="min-w-0 max-w-full rounded-lg bg-[var(--color-surface)] p-1.5 text-[var(--color-text)]"
          aria-describedby="preferred-help" value={current ?? ""}
          onChange={(event) => onChange(isEditorId(event.currentTarget.value) ? event.currentTarget.value : undefined)}>
          <option value="">UNICREW</option>
          {absent && <option disabled value={current}>{editorName(current)}</option>}
          {options.map((id) => <option key={id} value={id}>{editorName(id)}</option>)}
        </select>
      </SettingRow>
      {desktop && <button type="button" aria-label={t("preferred.retry")} title={t("preferred.retry")}
        disabled={loading} className="shrink-0 rounded-md p-2 hover:bg-[var(--color-surface)] disabled:opacity-50"
        onClick={() => { setList(undefined); setRevision((n) => n + 1); }}>
        <RefreshCw size={13} aria-hidden />
      </button>}
    </div>
    <p id="preferred-help" className="leading-relaxed text-[var(--color-muted)]" role="status">
      {description}{desktop && !loading && !absent && list !== "failed" && key && <> {t("preferred.key", { key })}</>}
    </p>
  </div>;
}
