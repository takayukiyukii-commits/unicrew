"use client";

import { SettingRow } from "@/components/SettingsLayout";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { isPlaceName } from "@/lib/office/codex-place";
import { forgetWslCatalogs } from "@/lib/office/wsl-catalog";
import { codexWslStatus, wslDistros, type CodexWslStatus } from "@/lib/tauri";
import type { AppSettings } from "@/lib/types";
import { AgentIcon } from "./office/AgentIcon";
import { MessageCopyButton } from "./office/MessageCopyButton";

// 公式の入れ方。src-tauri/src/lib.rs の install_codex（mac/Linux）と同じ。
const INSTALL = "curl -fsSL https://chatgpt.com/codex/install.sh | sh";

/** 会話の画面の Codex を動かす場所。WSL が入っている Windows の人にだけ出す。 */
export function CodexPlaceSettings({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const { t } = useTranslation();
  const [names, setNames] = useState<string[] | null>(null);
  // WSL が返事をしないときは、名前が消えたとは言わない
  const [failed, setFailed] = useState(false);
  const [turn, setTurn] = useState(0);
  const [status, setStatus] = useState<{ name: string; result?: CodexWslStatus | null } | null>(null);
  const asked = useRef(0);
  useEffect(() => {
    let alive = true;
    const done = (found: string[], bad: boolean) => { if (alive) { setNames(found); setFailed(bad); } };
    wslDistros().then((found) => done(found, false), () => done([], true));
    return () => { alive = false; };
  }, [turn]);
  const saved = settings.codexWsl;
  const name = isPlaceName(saved) ? saved : undefined;
  const invalid = saved !== undefined && !name;
  if (!names?.length && saved === undefined) return null;
  const unlisted = !!name && !names?.includes(name);
  const gone = unlisted && !!names && !failed;
  // 止まっている WSL を起こすので、選んだときと、ボタンを押したときだけ確かめる
  const check = (place: string) => {
    const turn = ++asked.current;
    setStatus({ name: place });
    const done = (result: CodexWslStatus | null) => { if (turn === asked.current) setStatus({ name: place, result }); };
    codexWslStatus(place).then(done, () => done(null));
  };
  const again = (place: string) => {
    if (failed) setTurn((n) => n + 1);
    forgetWslCatalogs();
    check(place);
  };
  const shown = status && status.name === name ? status : null;
  const result = shown?.result;
  const command = result && (!result.found ? INSTALL : result.login === "no" ? "codex login" : "");
  return <section className="space-y-2 text-[13px]">
    <SettingRow item="codexWsl">
      <span><AgentIcon provider="codex" />{t("settingsItem.codexWsl")}</span>
      <select data-testid="setting-codexWsl" aria-describedby="codex-place-help" aria-invalid={invalid || gone}
        className="min-w-0 max-w-full rounded-md border bg-[var(--color-surface)] px-2 py-1.5"
        value={invalid ? "-" : name ?? ""}
        onChange={(e) => {
          const place = e.target.value;
          onChange({ ...settings, codexWsl: place || undefined });
          if (place) check(place);
        }}>
        <option value="">{t("codexPlace.pc")}</option>
        {invalid && <option value="-" disabled>{t("codexSpeed.reset")}</option>}
        {unlisted && <option value={name} disabled={gone}>{t("codexPlace.wsl", { name: name! })}</option>}
        {names?.map((place) => <option key={place} value={place}>{t("codexPlace.wsl", { name: place })}</option>)}
      </select>
    </SettingRow>
    <div id="codex-place-help" className="space-y-1 text-xs leading-relaxed text-[var(--color-secondary-text)]">
      <p>{invalid ? t("codexSpeed.reset") : t("codexPlace.help")}</p>
      {name && <>
        <p>{t("codexPlace.guard")}</p>
        <p role="status">{gone ? t("codexPlace.gone", { name })
          : !shown ? (failed ? t("codexPlace.noAnswer") : "") : result === undefined ? t("codexPlace.check")
          : result === null ? t("codexPlace.unknown")
          : !result.found ? t("codexPlace.missing", { name })
          : result.login === "no" ? t("codexPlace.login", { name })
          : result.login === "ok" ? t("codexPlace.ready", { version: result.version ?? "Codex" })
          : t("codexPlace.unknown")}{" "}
          {!gone && (shown?.result !== undefined || !shown) &&
            <button type="button" className="underline" onClick={() => again(name)}>{t(shown ? "compact.checkAgain" : "codexPlace.checkNow")}</button>}</p>
        {!gone && command && <p className="flex items-center gap-1">
          <code className="min-w-0 select-all break-all rounded bg-[var(--color-surface)] px-1.5 py-0.5">{command}</code>
          <MessageCopyButton text={command} />
        </p>}
      </>}
    </div>
  </section>;
}
