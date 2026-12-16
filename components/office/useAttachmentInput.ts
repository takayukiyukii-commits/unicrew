"use client";

// T3 Code 64fe9a63 apps/web/src/components/chat/ChatComposer.tsx の onComposerPaste と
// composerAttachmentFiles.ts の shouldHandleComposerAttachmentPaste、packages/client-runtime/src/textPaste.ts の
// 長い文の判定を、送る前に確かめる窓と4,000字の入力欄に合わせた。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { useEffect, useRef, useState, type RefObject } from "react";
import { hasFiles } from "@/lib/file-drop";
import { pasteTooLong } from "@/lib/office/attachments";

export type Incoming = { from: "paste" | "drop"; files: File[] } | { from: "long"; text: string };

/** ファイルの名前だけの文は、Mac でファイルを写したときに付くもの。本文としては扱わない。 */
function onlyNames(text: string, files: File[]) {
  return text.split("\n").every((line) => !line.trim() || files.some((file) => file.name === line));
}

/** 入力欄と確認の窓に貼った・落としたファイルと、入りきらない長い文を受け取る。落とせる間は true。 */
export function useAttachmentInput(button: RefObject<HTMLElement | null>, dialogId: string, receive: (value: Incoming) => void) {
  const [dragging, setDragging] = useState(false);
  const current = useRef(receive);
  current.current = receive;
  useEffect(() => {
    const host = button.current?.closest<HTMLElement>("[data-chat-composer]");
    if (!host) return;
    // 音声やモデルの窓など、入力欄の中から開いた別の画面の操作は受け取らない。
    const ours = (target: EventTarget | null) => {
      const field = (target as Element | null)?.closest?.("dialog, input, textarea, select, [contenteditable]");
      return !field || field.parentElement === host || field.closest("dialog")?.id === dialogId;
    };
    const paste = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      if (event.defaultPrevented || !data || !ours(event.target)) return;
      const files = Array.from(data.files ?? []);
      // 入力欄の中では、改行は1字になる。
      const text = data.getData("text/plain").replace(/\r\n?/g, "\n");
      // 表計算などは同じ内容の画像も一緒に渡してくる。文字があれば文字を使う。
      if (files.length && onlyNames(text, files)) {
        event.preventDefault();
        return current.current({ from: "paste", files });
      }
      const box = (event.target as Element).closest("textarea");
      if (!box || !pasteTooLong(box, text)) return;
      event.preventDefault();
      current.current({ from: "long", text });
    };
    const over = (event: DragEvent) => {
      if (event.defaultPrevented || !hasFiles(event.dataTransfer) || !ours(event.target)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (!host.contains(event.relatedTarget as Node | null)) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      setDragging(false);
      if (event.defaultPrevented || !hasFiles(event.dataTransfer) || !ours(event.target)) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer!.files);
      if (files.length) current.current({ from: "drop", files });
    };
    host.addEventListener("paste", paste);
    host.addEventListener("dragover", over);
    host.addEventListener("dragleave", leave);
    host.addEventListener("drop", drop);
    return () => {
      host.removeEventListener("paste", paste);
      host.removeEventListener("dragover", over);
      host.removeEventListener("dragleave", leave);
      host.removeEventListener("drop", drop);
    };
  }, [button, dialogId]);
  return dragging;
}
