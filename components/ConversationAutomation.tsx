"use client";

import { SettingGroup } from "@/components/SettingsLayout";
import { useId, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { useOfficeT } from "@/lib/office/i18n";
import { unaskedText } from "@/lib/office/unasked";
import type { AutoLevel } from "@/lib/office/types";

export interface AutomationControl {
  id: string;
  project?: import("@/lib/project-preferences").ProjectTarget;
  name: string;
  workspace: string;
  level: AutoLevel;
  staff: readonly { provider: string }[];
  change: (level: AutoLevel) => boolean;
}

// 移動・検索・矢印キーだけでは権限を変えない。待機中の許可も対象なので、適用前に範囲を明示する。
export function ConversationAutomation({ target }: { target?: AutomationControl | null }) {
  const { t, locale } = useTranslation();
  const { t: chat } = useOfficeT();
  const hint = useId();
  const [saved, setSaved] = useState<boolean>();
  const description = (level: AutoLevel) => chat(`auto.desc.${level}`);
  const unasked = target ? unaskedText(target.staff, locale) : "";
  const title = (level: AutoLevel) => chat(`auto.level.${level}`);

  async function choose(level: AutoLevel) {
    if (!target || target.level === level) return;
    setSaved(undefined);
    if (level !== "ask" && await askUser([
      t("automation.confirm", { name: target.name, level: title(level) }),
      target.workspace, description(level), t("automation.pending"), chat("auto.warn"),
    ].filter(Boolean).join("\n\n")) !== true) return;
    // 答えを待つ間に別の会話へ移っていたら、change が断る。
    setSaved(target.change(level));
  }

  return <SettingGroup item="automation" data-testid="setting-automation" tabIndex={-1}
    heading={<h4>{t("settingsItem.automation")}</h4>} className="space-y-2 [overflow-wrap:anywhere]">
    {target ? <>
      <p className="text-xs text-[var(--color-secondary-text)]">{t("automation.target")} · <bdi className="font-medium text-[var(--color-text)]">{target.name}</bdi>
        {target.workspace && <> · <bdi dir="ltr">{target.workspace}</bdi></>}</p>
      <div role="group" aria-label={chat("auto.title")} aria-describedby={hint} className="set-choices">
        {(["ask", "tools", "full"] as const).map((level) => <button type="button"
          key={level} aria-pressed={target.level === level} title={description(level)}
          className="rounded-md bg-[var(--color-surface)] px-3 py-2 text-xs font-medium text-[var(--color-text)] hover:underline aria-pressed:bg-[var(--color-text)] aria-pressed:text-[var(--color-surface)]"
          onClick={() => choose(level)}>{title(level)}</button>)}
      </div>
      <div id={hint} className="space-y-1 text-xs leading-relaxed text-[var(--color-secondary-text)]">
        <p>{description(target.level)}</p>
        {target.level === "ask" && unasked && <p className="whitespace-pre-line font-semibold text-[var(--color-text)]">{unasked}</p>}
        {target.level !== "ask" && <p className="font-semibold text-[var(--color-text)]">{chat("auto.warn")}</p>}
      </div>
      {saved === false && <p role="alert" className="border-l-2 border-red-500 pl-2 text-xs font-medium text-[var(--color-text)]">{t("automation.failed")}</p>}
      <span role="status" className="sr-only">{saved ? t("automation.saved", { name: target.name, level: title(target.level) }) : ""}</span>
    </> : <p className="text-xs text-[var(--color-secondary-text)]">{t("automation.none")}</p>}
  </SettingGroup>;
}
