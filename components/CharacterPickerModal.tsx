"use client";

import { useEffect, useMemo, useState } from "react";
import {
  X,
  Sparkles,
  ArrowLeft,
  Check,
  Bot,
  User,
  Columns2,
  Lightbulb,
  ClipboardList,
} from "lucide-react";
import { PLAIN_CHARACTERS, getCharacter } from "@/lib/characters";
import { PROVIDER_LABELS } from "@/lib/types";
import { CategoryDot } from "@/lib/providerVisuals";
import { CharacterAvatar } from "./CharacterAvatar";
import { useTranslation } from "@/lib/i18n";

interface Props {
  open: boolean;
  splitMode: boolean;
  onSplitModeChange: (v: boolean) => void;
  conferenceMode: boolean;
  onConferenceModeChange: (v: boolean) => void;
  onClose: () => void;
  /** 単独モード時のキャラ確定。 */
  onPick: (characterId: string) => void;
  /** 並列モード時に Claude / Codex のキャラが両方確定したら呼ばれる。 */
  onPickPair: (claudeCharacterId: string, codexCharacterId: string) => void;
}

type Step = "claude" | "codex";

export function CharacterPickerModal({
  open,
  splitMode,
  onSplitModeChange,
  conferenceMode,
  onConferenceModeChange,
  onClose,
  onPick,
  onPickPair,
}: Props) {
  const { t: tr } = useTranslation();
  const [step, setStep] = useState<Step>("claude");
  const [firstClaudeId, setFirstClaudeId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setStep("claude");
      setFirstClaudeId(null);
    }
  }, [open]);

  // splitMode が外れたら 2step 状態もリセット
  useEffect(() => {
    if (!splitMode) {
      setStep("claude");
      setFirstClaudeId(null);
    }
  }, [splitMode]);

  const firstClaudeChar = useMemo(
    () => (firstClaudeId ? getCharacter(firstClaudeId) : undefined),
    [firstClaudeId],
  );

  if (!open) return null;

  const handleSelect = (charId: string) => {
    if (!splitMode) {
      onPick(charId);
      return;
    }
    if (step === "claude") {
      setFirstClaudeId(charId);
      setStep("codex");
    } else {
      // codex 側のキャラ確定
      if (firstClaudeId) {
        onPickPair(firstClaudeId, charId);
      } else {
        // 想定外：Claude が未確定なら単独として扱う
        onPick(charId);
      }
    }
  };

  const headerTitle = !splitMode
    ? tr("character.picker.newConversation")
    : step === "claude"
      ? tr("character.picker.claudeSideTitle")
      : tr("character.picker.codexSideTitle");

  const headerSub = !splitMode
    ? tr("character.picker.singleSub")
    : step === "claude"
      ? tr("character.picker.splitStep1Sub")
      : tr("character.picker.splitStep2Sub");

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl overflow-hidden max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--color-border)]">
          <div className="min-w-0">
            <h2 className="font-bold text-[15px] truncate">{headerTitle}</h2>
            <p className="text-[12px] text-[var(--color-muted)] truncate">
              {headerSub}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1 hover:bg-[var(--color-surface)] rounded transition shrink-0"
          >
            <X size={18} />
          </button>
        </div>

        {/* Mode selector: 単独 / 並列 */}
        <div className="px-5 pt-3 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                onSplitModeChange(false);
                onConferenceModeChange(false);
              }}
              className={`text-left border rounded-md px-3 py-2 transition ${
                !splitMode
                  ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]"
                  : "border-[var(--color-border)] bg-white hover:bg-[var(--color-surface)]"
              }`}
            >
              <div className="text-[12.5px] font-semibold flex items-center gap-1.5">
                <User size={13} aria-hidden="true" />
                <span>{tr("character.picker.singleMode")}</span>
                {!splitMode && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-accent)] text-white">
                    {tr("character.picker.selected")}
                  </span>
                )}
              </div>
              <div className="text-[10.5px] text-[var(--color-muted)] mt-0.5 leading-relaxed">
                {tr("character.picker.singleDesc")}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onSplitModeChange(true)}
              className={`text-left border rounded-md px-3 py-2 transition ${
                splitMode
                  ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]"
                  : "border-[var(--color-border)] bg-white hover:bg-[var(--color-surface)]"
              }`}
            >
              <div className="text-[12.5px] font-semibold flex items-center gap-1.5">
                <span>{tr("character.picker.splitMode")}</span>
                {splitMode && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-accent)] text-white">
                    {tr("character.picker.selected")}
                  </span>
                )}
              </div>
              <div className="text-[10.5px] text-[var(--color-muted)] mt-0.5 leading-relaxed">
                {tr("character.picker.splitDesc")}
              </div>
            </button>
          </div>
          <label
            className={`flex items-center gap-2 text-[12.5px] select-none border border-[var(--color-border)] rounded-md px-3 py-2 ${
              splitMode
                ? "cursor-pointer bg-[var(--color-surface)] hover:bg-white"
                : "cursor-not-allowed bg-[var(--color-surface)]/50 opacity-50"
            }`}
          >
            <input
              type="checkbox"
              checked={conferenceMode}
              disabled={!splitMode}
              onChange={(e) => onConferenceModeChange(e.target.checked)}
              className="w-4 h-4"
            />
            <span className="font-medium">{tr("character.picker.conferenceLabel")}</span>
            <span className="text-[var(--color-muted)] text-[11.5px]">
              {tr("character.picker.conferenceHint")}
            </span>
          </label>
          {!splitMode && (
            <div className="text-[11px] text-[var(--color-muted)] px-1 leading-relaxed flex items-start gap-1.5">
              <Lightbulb size={12} className="shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {tr("character.picker.parallelTipA")}
                <ClipboardList
                  size={11}
                  className="inline-block align-middle mx-1"
                  aria-hidden="true"
                />
                {tr("character.picker.parallelTipB")}
              </span>
            </div>
          )}
          {/* 「このまま開始」: 単独モードでは Claude / Codex の2択、並列モードでは1ボタン。
              人格テンプレ画面をスキップして素のCLI挙動で即起動するための主導線。 */}
          <div className="rounded-lg border border-[var(--color-accent)]/40 bg-gradient-to-r from-sky-50 to-indigo-50 p-2.5">
            <div className="flex items-center gap-1.5 mb-1.5 px-1">
              <Bot size={14} strokeWidth={1.5} className="text-[var(--color-accent)] shrink-0" aria-hidden="true" />
              <span className="text-[12px] font-semibold text-[var(--color-text)]">
                {tr("character.picker.quickStart")}
              </span>
              <span className="text-[10.5px] text-[var(--color-muted)]">
                {splitMode
                  ? tr("character.picker.quickStartSubSplit")
                  : tr("character.picker.quickStartSubSingle")}
              </span>
            </div>
            {splitMode ? (
              <button
                type="button"
                onClick={() =>
                  onPickPair("tmpl-claude-normal", "tmpl-codex-normal")
                }
                className="w-full flex items-center gap-2 rounded-md border border-[var(--color-border)] bg-white px-3 py-2 hover:border-[var(--color-accent)] hover:shadow-sm transition text-left"
              >
                <span className="text-[12.5px] font-semibold text-[var(--color-accent)]">
                  {tr("character.picker.startBothParallel")}
                </span>
                <span className="ml-auto text-[var(--color-accent)]">→</span>
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleSelect("tmpl-claude-normal")}
                  className="flex items-center gap-2 rounded-md border border-[var(--color-border)] bg-white px-3 py-2 hover:border-[#dd6b20] hover:shadow-sm transition text-left"
                >
                  <span className="text-[12.5px] font-semibold text-[#dd6b20]">
                    {tr("character.picker.startClaudeSolo")}
                  </span>
                  <span className="ml-auto text-[#dd6b20] opacity-70">→</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelect("tmpl-codex-normal")}
                  className="flex items-center gap-2 rounded-md border border-[var(--color-border)] bg-white px-3 py-2 hover:border-[#10a37f] hover:shadow-sm transition text-left"
                >
                  <span className="text-[12.5px] font-semibold text-[#10a37f]">
                    {tr("character.picker.startCodexSolo")}
                  </span>
                  <span className="ml-auto text-[#10a37f] opacity-70">→</span>
                </button>
              </div>
            )}
            <p className="text-[11px] text-[var(--color-muted)] mt-1.5 px-1 leading-snug">
              {tr("character.picker.quickStartFooter")}
            </p>
          </div>

          {!splitMode && (
            <div className="text-[11px] text-[var(--color-muted)] px-1 leading-relaxed flex items-start gap-1.5">
              <Lightbulb size={12} className="shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {tr("character.picker.parallelTipA")}
                <ClipboardList
                  size={11}
                  className="inline-block align-middle mx-1"
                  aria-hidden="true"
                />
                {tr("character.picker.parallelTipB")}
              </span>
            </div>
          )}
        </div>

        {/* Step 2 で Claude 側のピック内容を確認用に表示 */}
        {splitMode && step === "codex" && firstClaudeChar && (
          <div className="mx-5 mt-3 flex items-center gap-2 px-3 py-2 rounded-md border border-[var(--color-accent)]/30 bg-[var(--color-accent-soft)]">
            <Check size={13} className="text-[var(--color-accent)] shrink-0" />
            <span className="text-[11.5px] text-[var(--color-muted)] shrink-0">
              {tr("character.picker.claudeBadge")}
            </span>
            <CharacterAvatar character={firstClaudeChar} size={20} />
            <span className="text-[12.5px] font-medium text-[var(--color-text)] truncate">
              {firstClaudeChar.name}
            </span>
            <button
              onClick={() => {
                setStep("claude");
                setFirstClaudeId(null);
              }}
              className="ml-auto inline-flex items-center gap-1 text-[11px] text-[var(--color-accent)] hover:underline shrink-0"
            >
              <ArrowLeft size={11} />
              {tr("character.picker.choose")}
            </button>
          </div>
        )}

        {/* ほかの AI で始める（単独モードだけ。キャラクター・人格は撤去したので、並べるのは素の AI だけ） */}
        {!splitMode && (
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <div className="flex items-center gap-2 text-[11px] text-[var(--color-muted)]">
            <span className="h-px flex-1 bg-[var(--color-border)]" />
            <span className="px-2">
              {tr("character.picker.singleHeader")}
            </span>
            <span className="h-px flex-1 bg-[var(--color-border)]" />
          </div>

          {/* Templates */}
          <section>
            <div className="flex items-center justify-between mb-2">
              <div className="text-[11px] font-semibold text-[var(--color-muted)] uppercase tracking-wide flex items-center gap-1">
                <Sparkles size={11} />
                {tr("character.picker.templatesSingle")}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {PLAIN_CHARACTERS.map((t) => {
                const launchProvider = t.provider;
                return (
                <button
                  key={t.id}
                  onClick={() => handleSelect(t.id)}
                  className="flex items-center gap-2 border border-[var(--color-border)] rounded-md p-2 hover:bg-[var(--color-surface)] transition text-left"
                  title={tr("character.picker.tooltip", { provider: PROVIDER_LABELS[launchProvider] })}
                >
                  <CharacterAvatar character={t} size={32} />
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-[12.5px] truncate">
                      {t.name}
                    </div>
                    <div className="text-[10.5px] text-[var(--color-muted)] truncate inline-flex items-center gap-1">
                      <CategoryDot provider={launchProvider} size={8} />
                      <span>{PROVIDER_LABELS[launchProvider]}</span>
                      <span className="text-[var(--color-border)]">／</span>
                      <span>{t.roleTag}</span>
                    </div>
                  </div>
                </button>
                );
              })}
            </div>
          </section>
        </div>
        )}
      </div>
    </div>
  );
}
