"use client";

import { useRef, useState } from "react";
import { getTopic, topicState, type Topic, type TopicKey, type TopicSource } from "@/lib/office/github-topic";
import { allLinks, putLink, sameTopic } from "@/lib/office/topic-links";
import { arrangement, listKey, listTitle, revise, type Revision } from "@/lib/office/conversation-list";
import { pullContext } from "@/lib/office/chat-pull";
import { loadOffices } from "@/lib/office/store";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import type { Office } from "@/lib/office/types";

const action = "rounded-md border px-2 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-50";

// 詳細を開いた1件だけ確認する。リポジトリ・種別・番号と保存した作業場所が一致する会話に限る。
function conversations(repo: string, item: TopicKey) {
  return loadOffices().filter(o => allLinks(o, arrangement(o).value, repo).some(link => sameTopic(link, item)));
}

export function GitHubItemDetails({ office, source, item, head, disabled, linked, visit }: {
  office: Office; source: TopicSource; item: TopicKey; head?: string | null;
  disabled: boolean; linked: Revision; visit?: (id: string) => boolean;
}) {
  const { t } = useOfficeT();
  const [topic, setTopic] = useState<Topic>();
  const [related, setRelated] = useState<Office[]>([]);
  const [error, setError] = useState<OfficeKey>();
  const [loading, setLoading] = useState(false);
  const reading = useRef(false);
  const repo = source.project.repo;
  async function toggle() {
    if (disabled || reading.current) return;
    setError(undefined);
    if (topic) { setTopic(undefined); return; }
    reading.current = true;
    setLoading(true);
    try {
      const result = await getTopic(source, item);
      if (head && head !== result.subject.headRefOid) { setError("github.trackingChanged"); return; }
      setRelated(conversations(repo, item));
      setTopic(result);
    } catch {
      setError("github.query");
    } finally {
      reading.current = false;
      setLoading(false);
    }
  }
  function open(target: Office) {
    const current = conversations(repo, item);
    setRelated(current);
    if (current.filter(o => pullContext(o) === pullContext(target)).length !== 1 || !visit?.(target.id)) {
      setError("github.visitFailed");
    }
  }
  function link() {
    if (!topic || disabled) return;
    const saved = loadOffices().filter(o => listKey(o) === listKey(office));
    const before = arrangement(office);
    // 新しい関連を記録しても、既存の自動確認やアーカイブの対象を切り替えない。
    if (saved.length !== 1 || pullContext(saved[0]) !== pullContext(office) || before.raw !== linked.raw ||
        allLinks(office, before.value, repo).some(v => sameTopic(v,item)) ||
        !revise(before, putLink(before.value, { ...item, repo, context: pullContext(office),
          state: topicState(topic), head: topic.subject.headRefOid ?? undefined }))) {
      setError("github.savedFail");
    } else setError(undefined);
    setRelated(conversations(repo, item));
  }
  const here = allLinks(office, linked.value, repo).some(l => sameTopic(l,item));
  return <div className="space-y-2 text-xs" data-github-description={item.kind + "-" + item.number}>
    <button type="button" disabled={loading || disabled} aria-expanded={!!topic} className={action} onClick={() => void toggle()}>
      {t(loading ? "github.connection" : topic ? "github.closeDetails" : "github.itemDetails")}
    </button>
    {topic && <div className="space-y-2 rounded-lg bg-slate-50 p-3 [overflow-wrap:anywhere]">
      {topic.subject.author && <bdi>@{topic.subject.author.login}</bdi>}
      <p dir="auto" tabIndex={0} className="max-h-64 overflow-auto whitespace-pre-wrap text-sm">{topic.subject.body || t("github.noDetails")}</p>
      {visit && <>
        <h4 className="border-t pt-2 font-semibold">{t("github.related")}</h4>
        <div className="flex flex-wrap items-center gap-2">
          {here ? <span>{t("github.relatedHere")}</span> :
            <button type="button" className={action} disabled={linked.failed || disabled} onClick={link}>{t("github.relate")}</button>}
          {related.filter(o => o.id !== office.id).map(o => <button type="button" key={listKey(o)} data-visit-link=""
            disabled={disabled} className={action + " max-w-full text-left"} onClick={() => open(o)}>
            <bdi>{listTitle(o,{}) ?? t("github.related")}</bdi>
          </button>)}
        </div>
        {!here && <p className="text-slate-600">{t("github.relateHelp")}</p>}
      </>}
    </div>}
    {error && <p role="alert">{t(error)}</p>}
  </div>;
}
