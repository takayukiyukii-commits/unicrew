"use client";

import { useEffect, useRef, type RefObject } from "react";
import { commandInput } from "@/lib/office/composer-command";
import { registerPttTarget, type PttResult } from "@/lib/push-to-talk";

/** 入力欄に書ける長さ（textarea の maxLength と同じ） */
const DRAFT_MAX = 4000;

interface Conversation {
  /** どの会話か（押してから送るまでに変わっていたら渡さない） */
  mark: string;
  /** 送り先として画面に出す名前 */
  name: string;
  /** 作業フォルダが無いなど、受け取れないとき false */
  ready: boolean;
  /** いまは送れない（入力欄に入れるだけになる） */
  insertOnly: boolean;
  text: string;
  setText: (value: string) => void;
  /** 手で送るときと同じ確かめをして渡す。届いたときだけ true */
  send: (text: string) => boolean;
}

/** 話した言葉を会話へ渡す。送れなければ入力欄に足す（書きかけの文は切らない。入りきらなければ false＝クリップボードへ） */
export function deliverSpoken(to: Conversation, spoken: string, send: boolean, mark?: unknown): PttResult {
  if (mark !== undefined && mark !== to.mark) return "changed";
  const words = spoken.trim();
  if (!words || !to.ready) return false;
  if (send && words.length <= DRAFT_MAX && !commandInput(words) && to.send(words)) return true;
  const draft = to.text.trimEnd();
  const next = draft.trim() ? `${draft} ${words}` : words;
  if (next.length > DRAFT_MAX) return false;
  to.setText(next);
  return "inserted";
}

/** 「押して話す」の送り先になる。戻り値を、会話の外枠（data-ptt-id="office"）に付ける */
export function usePttTarget(conversation: Conversation): RefObject<HTMLElement | null> {
  const frame = useRef<HTMLElement | null>(null);
  const current = useRef(conversation);
  current.current = conversation;
  useEffect(() => {
    // 別の窓に出した会話は登録しない（キーはこの窓でしか受けないうえ、同じ名前の登録を奪い合う）
    if (frame.current?.ownerDocument !== document) return;
    return registerPttTarget("office", "office",
      (spoken, send, mark) => deliverSpoken(current.current, spoken, send, mark),
      () => current.current.mark, () => current.current.name || null, () => current.current.insertOnly,
      () => {
        const host = frame.current;
        // 会話の中には、ほかの入力欄（送った文の直しなど）もある。下の入力欄だけを選ぶ
        const box = host?.querySelector<HTMLTextAreaElement>("textarea[data-boss-composer]")
          ?? host?.querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea");
        if (!current.current.ready || !box || box.disabled || box.readOnly) return false;
        box.focus();
        return document.activeElement === box;
      });
  }, []);
  return frame;
}
