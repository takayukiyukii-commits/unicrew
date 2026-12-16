"use client";

import { useClock } from "@/components/TimeFormat";
import type { MarkdownSettings } from "@/lib/markdown-formats";
import { Markdown } from "./Markdown";
import { useTranslation } from "@/lib/i18n";
import { ConversationCopy } from "./ConversationCopy";
import { UserMessage } from "./UserAvatar";
import { AgentIcon } from "./office/AgentIcon";
import { agentTitle } from "@/lib/office/agents";
import type { Thread } from "@/lib/types";

/** ここは読むだけ。続きを書くときは「前のチャット」で同じ会話を開く。 */
export function PastConversation({ thread, format, onOpenOffice, onContinue }: {
  format?: MarkdownSettings; thread: Thread | null; onOpenOffice: () => void; onContinue?: (threadId: string) => void;
}) {
  const { t } = useTranslation();
  const clock = useClock();
  const { date } = clock;
  return (
    <main data-key-region="past" className="flex-1 min-w-0 overflow-y-auto p-6 unicrew-scroll">
      <div className="mx-auto max-w-[46rem] space-y-6">
        <header className="space-y-2">
          <h1 className="text-xl font-bold break-words">{thread?.title || t("sidebar.pastConversations")}</h1>
          {thread && <p className="text-xs text-[var(--color-muted)]">{date(thread.createdAt)} · {t("past.updated", { date: date(thread.updatedAt) })}</p>}
          <p className="text-sm">{t("past.continue")}</p>
          {thread && <ConversationCopy key={thread.id} source={{ past: thread }} />}
          <div className="flex flex-wrap gap-2">
            {thread && onContinue && <button type="button" onClick={() => onContinue(thread.id)} className="rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm text-white">{t("classic.continue")}</button>}
            <button type="button" onClick={onOpenOffice} className={thread && onContinue ? "rounded-lg border border-[var(--color-border)] px-4 py-2 text-sm" : "rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm text-white"}>{t("past.openOffice")}</button>
          </div>
        </header>
        {!thread && <p>{t("past.choose")}</p>}
        {thread?.messages.map((message) => {
          const body = <div className="prose prose-sm max-w-none break-words whitespace-pre-wrap [&_pre]:overflow-x-auto">
            <Markdown format={format}>{message.content || message.blocks?.filter((b) => b.kind === "text").map((b) => b.text).join("\n\n") || ""}</Markdown>
          </div>;
          return <article key={message.id} className="space-y-2">
            <header className={`flex flex-wrap gap-3 text-xs text-[var(--color-muted)] ${message.role === "user" ? "justify-end" : ""}`}>
              <strong>{message.role === "user" ? t("past.you") : <><AgentIcon provider={message.provider} />{agentTitle(message.provider, t("past.assistant"))}</>}</strong>
              <time>{date(message.createdAt)}</time>
            </header>
            {message.role === "user" ? <UserMessage>{body}</UserMessage> : body}
            {message.attachments?.map((attachment) => <p key={attachment.id} className="text-xs break-words">{t("past.attachment", { name: attachment.name })}</p>)}
          </article>;
        })}
      </div>
    </main>
  );
}
