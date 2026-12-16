import { useState } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import type { ImportedChat } from "@/lib/office/imported-chat";
import { MessageCopyButton } from "./MessageCopyButton";

// 元の文章はそのまま表示する。リンク、画像、操作の記号などは解釈しない。
// connected＝いまの担当が、この会話の続きで話しているか。AI を替えた・引き継げなかった後は、AI はこの内容を知らない。
export function ImportedHistory({ chat, preview = false, connected = preview }: { chat: ImportedChat; preview?: boolean; connected?: boolean }) {
  const { t } = useOfficeT();
  const [offset, setOffset] = useState(0);
  const messages = chat.messages;
  return <details className="my-2 min-w-0 text-sm" data-import-history="">
    <summary className="cursor-pointer font-medium">
      {t(preview ? "importChat.preview" : "importChat.history", { n: messages.length })}
    </summary>
    <p className="my-2 text-xs">{t(messages.some((line) => line.createdAt) ? "importChat.note" : connected ? "importChat.nativeNote" : "importChat.partedNote")}</p>
    {messages.length > 20 && <div className="flex flex-wrap items-center gap-3">
      <button type="button" className="underline disabled:opacity-50" disabled={!offset}
        onClick={() => setOffset(offset - 20)}>{t("importChat.prev")}</button>
      <span aria-live="polite">{offset + 1}–{Math.min(offset + 20, messages.length)} / {messages.length}</span>
      <button type="button" className="underline disabled:opacity-50" disabled={offset + 20 >= messages.length}
        onClick={() => setOffset(offset + 20)}>{t("importChat.next")}</button>
    </div>}
    {messages.slice(offset, offset + 20).map((line, i) =>
      <div key={offset + i} className="my-3 min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <strong>{t(line.role === "user" ? "importChat.user" : "importChat.assistant")}</strong>
          {line.createdAt && <time dateTime={line.createdAt}>{line.createdAt}</time>}
          {!preview && <MessageCopyButton text={line.text} />}
        </div>
        <div dir="auto" className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{line.text}</div>
      </div>)}
  </details>;
}
