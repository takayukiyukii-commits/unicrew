"use client";

import { SettingTile } from "@/components/SettingsLayout";

import { useRef, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { claudeVersions, extraId, isAlias, modelTitle, type ExtraModel } from "@/lib/office/model-options";
import { loadModelCatalog } from "@/lib/office/model-catalog";

type Props = {
  extra?: ExtraModel;
  loading: boolean;
  available: boolean;
  add: (id: ExtraModel) => boolean;
  remove: () => boolean;
};

// T3 Code 64fe9a63 apps/web/src/components/settings/ProviderModelsSection.tsx の
// handleAdd と cancelAdd を移植。保存前に CLI の ID を照合し、閉じた画面から保存しない。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function ExtraModelSettings({ extra, loading, available, add, remove }: Props) {
  const { t } = useTranslation();
  const attempt = useRef(0);
  const panel = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  function cancel() {
    attempt.current++;
    setInput("");
    setPending(false);
    setProblem("");
  }
  function close() {
    cancel();
    if (panel.current) panel.current.open = false;
    summary.current?.focus();
  }
  async function verify() {
    if (extra || pending || loading || !input.trim()) return;
    const value = input.trim();
    if (Object.hasOwn(claudeVersions, value) || isAlias(value)) {
      setProblem("extra.builtin");
      return;
    }
    const id = extraId(value);
    if (!id) { setProblem("extra.invalid"); return; }
    const request = ++attempt.current;
    setProblem("");
    setPending(true);
    const catalog = await loadModelCatalog("claude", id);
    if (request !== attempt.current || !panel.current?.isConnected || !panel.current.open ||
        panel.current.closest("details:not([open])")) return;
    setPending(false);
    if (!catalog?.models.some((m) => m.id === id)) {
      setProblem("extra.missing");
      return;
    }
    if (add(id)) close();
  }
  const action = "rounded-lg px-2.5 py-2 font-medium disabled:opacity-60";
  return <details ref={panel} data-extra-model="" className="text-xs"
    onToggle={(e) => { if (!e.currentTarget.open) cancel(); }}>
    <summary className="cursor-pointer py-1.5 font-medium" ref={summary}><SettingTile item="modelList" />
      {extra ? t("extra.added") + " · " + modelTitle(extra) : t("extra.add")}
      {extra && !loading && !available && <span className="block font-normal" role="status">{t("extra.unavailable")}</span>}
    </summary>
    {extra ? <>
      <button type="button" className="py-2 underline" data-extra-remove="" onClick={async () => {
        if (await askUser(t("extra.confirm", { name: modelTitle(extra) })) && remove()) close();
      }}>{t("extra.remove")}</button>
    </> : <div className="space-y-1.5">
      <p>{t("extra.hint")}</p>
      <p className="text-[var(--color-secondary-text)]">{t("extra.help")}</p>
      <label className="block">
        <span>{t("extra.id")}</span>
        <input type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} readOnly={pending} value={input}
          className="mt-1 w-full rounded-lg bg-[var(--color-bg)] p-2 text-[13px]" placeholder="my-gateway/claude-opus-5-5"
          aria-invalid={!!problem} onChange={(e) => { setProblem(""); setInput(e.target.value); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            if (e.key === "Enter" || e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (e.key === "Escape") close();
              else if (!e.repeat) void verify();
            }
          }} />
      </label>
      {problem && <p role="alert">{t(problem)}</p>}
      <div className="flex flex-wrap justify-end gap-1">
        <button type="button" className={action} onClick={close}>{t("common.cancel")}</button>
        <button type="button" data-extra-verify="" disabled={!input.trim() || loading || pending} onClick={() => void verify()}
          className={action + " bg-[var(--color-text)] text-[var(--color-surface)]"}>{t(pending ? "extra.pending" : "extra.verify")}</button>
      </div>
    </div>}
  </details>;
}
