"use client";

// T3 Code 64fe9a63 apps/web/src/components/chat/MessageCopyButton.tsx を既存のクリップボードに接続。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { memo, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { tryWriteClipboard } from "@/lib/tauri";
import { showToast } from "@/lib/toast";
import { ChatButton } from "./ChatHint";

/** 確定して画面に出した発言だけを受け取る。送信用の指示や添付を組み立て直さない。 */
export const MessageCopyButton = memo(function MessageCopyButton({ text, code = false }: { text: string; code?: boolean }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const writing = useRef(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  if (!text.trim()) return null;
  return <ChatButton className="crew-copy" label={t(code ? copied ? "code.copied" : "code.copy" : copied ? "message.copied" : "message.copy")}
    aria-live="polite" onClick={async () => {
      if (writing.current || copied) return;
      writing.current = true;
      try {
        if (await tryWriteClipboard(text)) setCopied(true);
        else showToast(t("chatMenu.copyFailed"), "error");
      } finally { writing.current = false; }
    }}>
    {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
  </ChatButton>;
});
