"use client";

// システムの音声入力を既定にし、端末内を選んだ場合は確認してから下書きに追加する。
import { bindVoiceKey, captureVoiceHold } from "@/lib/voice/shortcut";
import { useLayoutEffect, useRef, useState } from "react";
import { loadSettings } from "@/lib/storage";
import { terminalVoiceTarget } from "@/lib/voice/terminal";
import { VoiceDialog, type SpeechTarget } from "./VoiceDialog";
import { Mic } from "lucide-react";
import { isTauri } from "@/lib/tauri";
import { showToast } from "@/lib/toast";
import { useTranslation } from "@/lib/i18n";
import type { PttFocus } from "@/lib/push-to-talk";
import { disarmVoiceSend } from "@/lib/voice-send";
import { startSystemDictation, useTapDictation } from "@/lib/voice/system";

interface Props {
  /** 入力先にフォーカスを当てる。当てられなかったら false、許可の確認を待っていて話せないなら "waiting" を返す */
  focusTarget: () => PttFocus;
  disabled?: boolean;
  size?: number;
  className?: string;
  inlineHint?: boolean;
  setDraft?: (value: string) => void;
  /** 「送信」と言うと送れる入力先か（聞き取っているのは、前のチャットとターミナルだけ） */
  saySend?: boolean;
  name?: string;
}

export function VoiceInputButton({ focusTarget, disabled, size = 16, className, inlineHint, setDraft, saySend, name }: Props) {
  const { t } = useTranslation();
  const tap = useTapDictation();
  const [target, setTarget] = useState<SpeechTarget>();
  const button = useRef<HTMLButtonElement>(null);
  const start = async (key?: KeyboardEvent) => {
    if (target || disabled) return;
    const placed = focusTarget();
    if (placed === "waiting") {
      showToast(t("ptt.waiting", { target: name ?? t("ptt.target.terminal") }), "error");
      return;
    }
    if (!placed) {
      showToast(t("voice.noTarget"), "error");
      return;
    }
    if (!isTauri()) {
      showToast(t("voice.appOnly"), "error");
      return;
    }
    let settings = loadSettings();
    if (key && settings.voiceInput !== "local") return;
    if (settings.voiceInput === undefined) {
      try {
        if (await startSystemDictation() === "started") {
          showToast(t(saySend ? "voice.started" : "voice.startedDraft"));
          return;
        }
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e), "error");
        return;
      }
      // 設定が読めないか、押した直後に「この端末で文字にする」へ変わった
      settings = loadSettings();
    }
    disarmVoiceSend();
    if (settings.voiceInput !== "local") {
      showToast(t("voice.error.invalid"), "error");
      return;
    }
    const element = button.current?.ownerDocument.activeElement;
    if (!(element instanceof HTMLTextAreaElement)) {
      showToast(t("voice.noTarget"), "error");
      return;
    }
    const paste = setDraft ? undefined : terminalVoiceTarget(element);
    if (!setDraft && !paste) {
      showToast(t("voice.noTarget"), "error");
      return;
    }
    setTarget({
      settings, element, paste,
      hold: key ? captureVoiceHold(key, settings.voiceShortcutMode ?? "auto") : undefined,
      before: { value: element.value, start: element.selectionStart, end: element.selectionEnd },
    });
  };
  useLayoutEffect(() => {
    if (setDraft && button.current) return bindVoiceKey(button.current, start);
  });
  return (<>
    <button ref={button}
      type="button"
      // mousedown でフォーカスが移らないようにする（入力欄のカーソル位置を保つ）
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void start()}
      disabled={disabled}
      title={inlineHint ? undefined : `${t("voice.mic")}\n${t(tap ? "ptt.hintLive" : "ptt.hint")}`}
      aria-label={t("voice.mic")}
      data-testid="voice-input"
      className={
        className ??
        "shrink-0 p-2 rounded-lg text-[var(--color-muted)] hover:bg-[var(--color-surface)] hover:text-[var(--color-text)] transition disabled:opacity-40 disabled:cursor-not-allowed"
      }
    >
      <Mic size={size} />
    </button>
    {target && <VoiceDialog target={target} setDraft={setDraft} name={name} disabled={disabled}
      close={() => setTarget(undefined)} />}
  </>);
}
