"use client";

import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { sentPrompts, stepPrompt, type SentPrompt } from "@/lib/office/prompt-history";
import type { OfficeRun } from "@/lib/office/types";

/** 空の入力欄の ↑↓ で、前に送った依頼を呼び戻す。変換中と候補の一覧を受け持つ処理が、受け取らなかったキーだけを渡す。 */
export function usePromptHistory({ box, run, staffId, value, setValue }: {
  box: RefObject<HTMLTextAreaElement | null>;
  run: OfficeRun;
  staffId?: string;
  value: string;
  setValue: (value: string) => void;
}) {
  const position = useRef<SentPrompt | null>(null);
  useLayoutEffect(() => {
    // 書き換えた・送った・ほかの操作で入れ替わった文は、普通の下書きとして扱う。
    if (position.current?.text !== value) position.current = null;
    // カーソルは文末に付く。長い文でも、その行が見えるようにする。
    else if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [box, value]);
  return {
    keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
      const back = event.key === "ArrowUp";
      if ((!back && event.key !== "ArrowDown") || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false;
      const el = event.currentTarget;
      const at = el.selectionStart;
      if (at !== el.selectionEnd) return false;
      const end = at === value.length;
      // 複数行の文では、↑ はカーソルが文の先頭に着くまで行の移動に使う。
      if (back ? at > 0 && !(end && !value.includes("\n")) : !end) return false;
      const next = stepPrompt(back ? "back" : "forward", sentPrompts(run, staffId), position.current, value);
      if (!next) {
        // いちばん古い所では、文もカーソルもそのままにする。
        if (!position.current) return false;
        event.preventDefault();
        return true;
      }
      event.preventDefault();
      position.current = next.position;
      setValue(next.text);
      return true;
    },
  };
}
