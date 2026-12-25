"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowUp, CircleHelp, Square } from "lucide-react";
import { useOfficeT } from "@/lib/office/i18n";
import { useTranslation } from "@/lib/i18n";
import { VoiceInputButton } from "@/components/VoiceInputButton";
import { useTapDictation } from "@/lib/voice/system";
import type { PlaceBlock } from "@/lib/office/codex-place";
import { RoomOutsideNote } from "@/components/RoomOutsideNote";
import { sendMode, sendKeyAria, sendModifier, type SendSetting } from "@/lib/office/composer-enter";
import { askUser } from "@/lib/ask-user";
import { updateSettings } from "@/lib/settings-store";
import { loadSettings } from "@/lib/storage";
import { showToast } from "@/lib/toast";
import { PromptLinks, type PromptSource } from "./PromptLinks";
import { ChatButton, ChatHint } from "./ChatHint";

interface Props {
  children: ReactNode;
  prompt?: PromptSource;
  input: RefObject<HTMLTextAreaElement | null>;
  voice: { identity: string; name: string; setDraft: (value: string) => void };
  files: ReactNode;
  actions?: ReactNode;
  model: ReactNode;
  /** Codex を動かす場所。WSL で動かせない組み合わせなら、送れない理由（block）を出す。 */
  place?: { name?: string; block: PlaceBlock | null; retry?: () => void };
  ctrlEnter?: SendSetting;
  references?: ReactNode;
  commands?: boolean;
  disabled?: boolean;
  sendBlocked: boolean;
  send: () => void;
  stop?: () => void;
  /** いま Esc でも止められるか（許可を待つ間などは、ボタンでだけ止められる） */
  stopKey?: boolean;
  sendLabel?: string;
  showLabel?: boolean;
}

/** 主会話と直接依頼で同じ入力欄。宛先・許可・待ち行列の判断は呼び出し元で行う。 */
export function ChatComposer({
  input, voice, files, actions, model, place, ctrlEnter, references, commands, disabled, sendBlocked, prompt,
  send, stop, stopKey, sendLabel, showLabel, children,
}: Props) {
  const { t } = useOfficeT();
  const { t: common } = useTranslation();
  const [tips, setTips] = useState(false);
  // 右Alt で話せるのは本体の窓だけ（別の窓に出した会話には届かない）
  const [talk, setTalk] = useState(false);
  const tap = useTapDictation();
  const hintButton = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => setTalk(host.current?.ownerDocument === document), []);
  useEffect(() => {
    if (!tips) return;
    const owner = host.current?.ownerDocument ?? document;
    const outside = (event: Event) => {
      if (!host.current?.contains(event.target as Node)) setTips(false);
    };
    const escape = (event: KeyboardEvent) => {
      // 上に開いた画面（dialog・設定などの aria-modal の窓）があれば、その画面に Esc を任せる
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 ||
        owner.querySelector("dialog[open], [role=dialog][aria-modal=true]")) return;
      event.stopPropagation();
      event.preventDefault();
      setTips(false);
      hintButton.current?.focus();
    };
    owner.addEventListener("pointerdown", outside);
    owner.addEventListener("keydown", escape, true);
    return () => {
      owner.removeEventListener("pointerdown", outside);
      owner.removeEventListener("keydown", escape, true);
    };
  }, [tips]);
  const mode = sendMode(ctrlEnter);
  const sendText = sendLabel ?? t("boss.send");
  /** 書きかけがある間は、止めるを残したまま送るも出す。 */
  const both = !!stop && !!prompt?.value.trim();
  /** 場所はすべての会話に効く設定なので、この会話だけの操作に見えないよう1回確かめる。 */
  const backToPc = async () => {
    const before = JSON.stringify(loadSettings().codexWsl);
    if (!await askUser(t("codexPlace.backConfirm"), { ok: t("codexPlace.back"), cancel: t("codexPlace.stay") })) return;
    // 待つ間に設定で選び直していたら、そちらを残す
    if (JSON.stringify(loadSettings().codexWsl) !== before) return;
    if (!updateSettings({ codexWsl: undefined }).ok) showToast(common("settings.saveFailed"), "error");
  };
  return <div ref={host} data-chat-composer="">
    {children}
    <div className="crew-composer-bar">
      <div className="crew-composer-left">
        {files}
        {actions}
        <ChatButton ref={hintButton} label={t("boss.tips")} aria-controls={id} aria-expanded={tips}
          onClick={() => setTips((open) => !open)}><CircleHelp size={16} aria-hidden /></ChatButton>
      </div>
      <div className="crew-composer-model">{model}</div>
      <div className="crew-composer-right">
        <ChatHint text={common("voice.mic") + (talk ? " · " + common(tap ? "ptt.hintLive" : "ptt.hint") : "")} disabled={disabled}>
          <VoiceInputButton key={voice.identity} name={voice.name} setDraft={voice.setDraft} size={17} inlineHint className="crew-icon-button" disabled={disabled}
            focusTarget={() => {
              input.current?.focus();
              return input.current?.ownerDocument.activeElement === input.current;
            }} />
        </ChatHint>
        {stop && <ChatButton className={both ? "" : "crew-send"} data-stop="" label={t("boss.stop")} hint={stopKey ? "Esc" : undefined}
          aria-keyshortcuts={stopKey ? "Escape" : undefined} onClick={stop}><Square size={13} fill="currentColor" aria-hidden /></ChatButton>}
        {(!stop || both) &&
          <ChatButton className={"crew-send" + (showLabel ? " is-labeled" : "")}
            aria-keyshortcuts={sendKeyAria(ctrlEnter, prompt?.value ?? "")}
            onPointerDown={(e) => {
              // 候補の確定で欄から離れると、クリック前にボタンが縮んで押せなくなる。
              if (showLabel && input.current?.ownerDocument.activeElement === input.current) e.preventDefault();
            }}
            label={sendText} disabled={disabled || sendBlocked} onClick={send}>
            {showLabel && <span>{sendText}</span>}
            <ArrowUp size={18} strokeWidth={2.5} aria-hidden />
          </ChatButton>}
      </div>
    </div>
    <div data-input-tips="" id={id} hidden={!tips} className="crew-composer-help">
      <span>{mode === "enter" ? t("boss.hint") : t(mode === "multiline" ? "boss.hintMultiline" : "boss.hintCtrl",
        { key: sendModifier() })}</span>
      {prompt && <span>{t("boss.historyHint")}</span>}
      {references}
      {commands && <span>{t("command.hint")}</span>}
      {prompt && <PromptLinks key={voice.identity} source={prompt} name={voice.name} disabled={disabled}
        input={input} setDraft={voice.setDraft} />}
    </div>
    {place?.block && <div data-place-block="" role="status" className="flex flex-wrap items-center gap-x-2 px-2 py-1 text-xs text-[var(--color-text)]">
      <span>{t(`codexPlace.blocked.${place.block}`)}</span>
      {place.retry && <button type="button" className="underline" onClick={place.retry}>{t("model.retry")}</button>}
      <button type="button" className="underline" onClick={() => void backToPc()}>{t("codexPlace.back")}</button>
    </div>}
    <RoomOutsideNote wsl={place?.name} />
  </div>;
}
