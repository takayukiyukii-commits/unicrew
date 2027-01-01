"use client";

import { useRef, useState } from "react";
import { FileDown } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { conversationMarkdown, type ConversationSource } from "@/lib/office/conversation-copy";
import { allOlder } from "@/lib/office/older-rows";
import { agentName } from "@/lib/office/agents";
import { isTauri } from "@/lib/tauri";
import { showToast } from "@/lib/toast";

export function ConversationCopy({ source }: { source: ConversationSource }) {
  const { t, locale } = useTranslation();
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  if (!isTauri()) return null;
  const target = "past" in source ? source.past.title : agentName(source.office,
    source.direct ?? source.office.staff.find((s) => s.lead), t("past.assistant"));

  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      // メインの会話は、本体から移した古い行も最初から書き出す。読めなければ、途中からの物を黙って渡さない。
      const whole = "past" in source || source.direct ? source : { ...source, run: { ...source.run,
        log: [...await allOlder(source.office.id, source.run.log[0]), ...source.run.log] } };
      const content = conversationMarkdown(whole, {
        you: t("past.you"), unknown: t("past.assistant"),
        sending: t("export.sending"), uncertain: t("export.uncertain"),
        stopped: t("export.stopped"),
      });
      if (!content) { showToast(t("export.empty"), "error"); return; }
      if (new TextEncoder().encode(content).length > 8 * 1024 * 1024) throw Error("COPY_LIMIT");
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<boolean>("save_conversation_copy", { content, english: locale === "en" });
      if (result === true) showToast(t("export.saved"));
      else if (result !== false) throw Error("COPY_WRITE");
    } catch (err) {
      const code = String(err);
      showToast(t(code.includes("COPY_EXISTS") ? "export.exists" : code.includes("COPY_LIMIT") ? "export.limit"
        : code.includes("COPY_NAME") ? "export.name" : "export.error"), "error");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return <button type="button" data-save-conversation="" className="mb-2 flex w-full min-w-0 flex-wrap items-center gap-x-1.5 rounded-lg px-2 py-1.5 text-left text-xs hover:underline disabled:opacity-50"
    disabled={busy} aria-busy={busy} onClick={() => void save()}>
    <FileDown size={14} aria-hidden />
    <span className="min-w-0 break-words">{t("export.title")}</span>
    <bdi className="truncate text-[var(--color-secondary-text)]">{target}</bdi>
  </button>;
}
