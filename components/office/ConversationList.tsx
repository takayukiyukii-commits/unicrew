"use client";

import { useClock } from "@/components/TimeFormat";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, ChevronRight, Ellipsis, FolderClosed, GitBranch, Pin, Undo2, X } from "lucide-react";
import {
  activity, arrangement, foldedSections, isReminded, jumpId, keepReceipt, lastReceipt, listChange, listPrefix, listShortcut,
  listTags, markRead, matchesLabels, moveFolds, orderChats, positionFor, readFoldedTopics, revise, reviseAll, saveFoldedTopics, storedActivity, topicOf, validTopic, visibleDetails,
  type Arrangement, type ConversationRow, type ListSettings, type Revision,
} from "@/lib/office/conversation-list";
import { isRunKey, RUN_SAVED } from "@/lib/office/store";
import { ORGANIZE, reminderTime, type Choice, type Reminders } from "@/lib/office/organize";
import { useTranslation } from "@/lib/i18n";
import { useOfficeT } from "@/lib/office/i18n";
import { projectLabel } from "@/lib/project-label";
import { projectPreferences, projectRoot, subscribePreferences } from "@/lib/project-preferences";
import { shortcutSystem } from "@/lib/shortcuts";
import { agentName } from "@/lib/office/agents";
import { pullHere } from "@/lib/office/chat-pull";
import { leadOf } from "@/lib/office/engine";
import type { Office, OfficeRun } from "@/lib/office/types";
import { nameSearchKey } from "@/lib/display-names/store";
import { showToast } from "@/lib/toast";
import { ChatButton } from "./ChatHint";
import { folderLabel } from "./ChatHeader";
import { AgentIcon } from "./AgentIcon";
import { useConversationSearch } from "./useConversationSearch";
import { control, field, TopicDialog } from "./TopicDialog";

export function useChoiceLabel(reminders?: Reminders) {
  const { t } = useOfficeT();
  const clock = useClock();
  const { t: tr } = useTranslation();
  return (choice: Choice | "stored") => {
    if (choice === "stored") return tr("sort.parked");
    if (choice === "tomorrow" || choice === "monday" || choice === "evening") {
      const [hour, minute] = reminderTime(choice, reminders).split(":").map(Number);
      return tr(choice === "tomorrow" ? "sort.nextDay" : choice === "monday" ? "sort.nextWeek" : "sort.snooze",
        { time: clock.scheduled(hour, minute) });
    }
    return t(`board.${choice}`);
  };
}

function ChatOrganization({ row, settings, topics, blocked, save, close }: {
  row: ConversationRow; settings: ListSettings; topics: string[]; blocked: boolean;
  save: (next: Arrangement) => boolean; close: () => void;
}) {
  const { t: tr } = useTranslation();
  const { t } = useOfficeT();
  const choice = useChoiceLabel(settings.chatReminders);
  const dialog = useRef<HTMLDialogElement>(null);
  const value = row.revision.value;
  const [topic, setTopic] = useState(value.topic ?? "");
  const [tags, setTags] = useState(value.tags?.join(", ") ?? "");
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  const place = (v: Arrangement) => {
    if (save(v)) close();
    else setProblem("sort.changed");
  };
  return createPortal(<dialog ref={dialog} data-sort-dialog="" aria-label={tr("sort.for", { title: row.office.name })}
    className="fixed inset-0 m-auto max-h-[87dvh] w-[24rem] max-w-[94vw] space-y-3 overflow-auto rounded-2xl bg-[var(--color-surface)] p-4 text-[13px] text-[var(--color-text)] shadow-xl backdrop:bg-black/30 [overflow-wrap:anywhere]"
    onCancel={(e) => { e.stopPropagation(); close(); }} onKeyDown={(e) => e.stopPropagation()}>
    <div className="flex items-center gap-2">
      <strong className="min-w-0 flex-1 text-sm"><bdi>{row.office.name}</bdi></strong>
      <ChatButton label={tr("common.close")} onClick={close}><X size={16} aria-hidden /></ChatButton>
    </div>
    {problem && <p role="alert">{tr(problem)}</p>}
    <div className="flex flex-wrap gap-1">
      <button type="button" className={control} onClick={() => place({ ...value, unread: !value.unread || undefined })}>
        {tr(value.unread ? "sort.unmark" : "sort.mark")}
      </button>
      {(["pinned", "archived", "stored", "normal"] as const).map((v) => <button type="button" className={control}
        key={v} data-place={v} disabled={blocked && v !== "normal" && v !== "pinned"}
        onClick={() => place({ ...value, unread: undefined, position: positionFor(v, Date.now(), settings) })}>
        {(row.section === v || (v === "pinned" && value.position?.mode === "pinned")) &&
          <Check size={14} aria-hidden className="mr-1 inline" />}{choice(v)}
      </button>)}
    </div>
    {blocked ? <p className="text-xs">{tr("sort.protected")}</p> : <>
      <label className="block">{tr("sort.pending")}
        <select data-snooze="" value="" className={field} onChange={(e) => {
          const v = ORGANIZE.find((k) => k === e.target.value);
          if (v) place({ ...value, unread: undefined, position: positionFor(v, Date.now(), settings) });
        }}>
          <option disabled value="">{t("board.later")}</option>
          {ORGANIZE.slice(3).map((v) => <option key={v} value={v}>{choice(v)}</option>)}
        </select>
      </label>
      <p className="text-xs text-[var(--color-secondary-text)]">{tr("sort.recent")}</p>
    </>}
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      const label = topic.trim();
      const list = listTags(tags.split(/[,、，]/).map((s) => s.trim()).filter(Boolean), 8);
      if ((label && !validTopic(label)) || !list) return setProblem("sort.problem");
      place({ ...value, topic: label || undefined, tags: list.length ? list : undefined });
    }}>
      <label className="block">{tr("sort.name")}
        <input type="text" autoComplete="off" className={field} data-topic="" value={topic} list="chat-topics"
          onChange={(e) => setTopic(e.target.value)} />
      </label>
      <datalist id="chat-topics">{topics.map((name) => <option key={name} value={name} />)}</datalist>
      <label className="block">{tr("sort.labels")}
        <input className={field} type="text" autoComplete="off" data-tags="" value={tags}
          onChange={(e) => setTags(e.target.value)} />
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={control} onClick={close}>{tr("common.cancel")}</button>
        <button type="submit" className={control + " bg-[var(--color-text)] text-[var(--color-surface)]"}>{tr("common.save")}</button>
      </div>
    </form>
  </dialog>, document.body);
}

const watchList = (changed: () => void) => {
  window.addEventListener(listChange, changed);
  return () => window.removeEventListener(listChange, changed);
};

interface Props {
  offices: Office[]; run: OfficeRun; settings: ListSettings; now: number; current: string;
  /** このプロジェクトだけを出す（空＝すべて）。あなたの番の会話と、いま開いている会話は隠さない。 */
  scope?: string;
  query: string; showCurrent: boolean; noResults: boolean; keys: boolean; readOnly?: boolean;
  choose: (id: string) => boolean | void;
  onNew?: (folder?: string, topic?: string) => unknown;
}

export function ConversationList({ offices, run, settings, now, current, scope, query, showCurrent, noResults, keys, readOnly, choose, onNew }: Props) {
  const { t, locale } = useOfficeT();
  const clock = useClock();
  const { t: tr } = useTranslation();
  const [expanded, setExpanded] = useState<string[]>([]);
  const [editing, setEditing] = useState<ConversationRow>();
  const [foldedTopics, setFoldedTopics] = useState(readFoldedTopics);
  const [topicEdit, setTopicEdit] = useState<string>();
  const receipt = useSyncExternalStore(watchList, lastReceipt, () => undefined);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const reload = () => setRefresh((n) => n + 1);
    const watch = (e: StorageEvent) => {
      if (isRunKey(e.key) || e.key?.startsWith(listPrefix)) reload();
    };
    window.addEventListener("storage", watch);
    const unsubscribe = subscribePreferences(reload);
    window.addEventListener(listChange, reload);
    window.addEventListener(RUN_SAVED, reload);
    return () => {
      window.removeEventListener("storage", watch);
      unsubscribe();
      window.removeEventListener(listChange, reload);
      window.removeEventListener(RUN_SAVED, reload);
    };
  }, []);
  // 送信中の文字が増えても、ほかの会話の保存を毎回読み直さない。
  const snapshot = useMemo(() => {
    const entries = new Map(offices.map((office) => [office, {
      revision: arrangement(office),
      overrides: projectPreferences(office),
      label: projectLabel(projectRoot(office)),
      stored: office.id === current ? null : storedActivity(office),
    }]));
    return { entries, refresh };
  }, [offices, current, refresh]);
  const rows = orderChats(offices, (o) => {
    const { stored, revision, overrides } = snapshot.entries.get(o)!;
    return { revision, overrides, activity: stored ?? activity(o, run) };
  }, settings, now, locale);
  const body = useConversationSearch(query ? rows.filter((row) => row.office.id !== current)
    .map(({ office, activity: { latest, messageAt } }) => ({ office, stamp: [office.createdAt, latest, messageAt].join() })) : [], query);
  const details = visibleDetails(settings.chatRowDetails);
  const titles = {
    waiting: t("board.waiting"), working: t("board.working"), pinned: t("board.pinned"),
    later: t("board.later"), archived: t("board.archived"), stored: tr("sort.parked"),
    hidden: tr("sort.hidden"), active: t("crew.listTitle"),
  };
  const matching = rows.filter(({ office: o, project, folder, revision, section }) => {
    // 探しているときは、絞り込みの外からも見つける。
    if (scope && !query && section !== "waiting" && o.id !== current && project !== scope) return false;
    if (!query || section === "waiting" || (o.id === current && showCurrent) || matchesLabels(revision.value, query) || body.hits.has(o.id)) return true;
    const head = leadOf(o);
    return [folder, snapshot.entries.get(o)?.label, o.name, o.workspace, o.worktree?.branch, o.localBranch?.current, head && agentName(o, head)]
      .some((v) => v && nameSearchKey(v).includes(query));
  });
  const folded = (s: string) => !query && !expanded.includes(s) && foldedSections.some((v) => v === s);
  const topicFolded = (key: string) => !query && !!key && foldedTopics.includes(key);
  const setFolds = (next: string[]) => {
    if (String(next) === String(foldedTopics)) return;
    setFoldedTopics(next);
    saveFoldedTopics(next);
  };
  const foldTopic = (key: string) => {
    const rest = foldedTopics.filter((v) => v !== key);
    setFolds(rest.length === foldedTopics.length ? [...rest, key] : rest);
  };
  const keep = (revised: { before: Revision; after: Revision }[]) => {
    const { folded, unfolded } = moveFolds(foldedTopics, rows, revised.map(({ before, after }) => ({ before, value: after.value })));
    setFolds(folded);
    keepReceipt({ changes: revised, unfolded });
  };
  const ids = matching.filter((row) => row.office.id === current || isReminded(row, now) ||
    (!folded(row.section) && !topicFolded(topicOf(row, settings)))).map((row) => row.office.id);
  const numbers = new Map(ids.map((id, i) => [id, i + 1]));
  const open = (id: string) => {
    const entry = rows.find((row) => row.office.id === id);
    if (!entry || choose(id) === false || readOnly) return;
    if (!markRead(entry.office)) showToast(tr("sort.changed"), "error");
  };
  const undo = () => {
    if (!receipt || readOnly) return;
    keepReceipt(undefined);
    const back = receipt.changes.map((r) => ({ before: r.after, value: r.before.value }));
    if (!reviseAll(back)) return showToast(tr("sort.changed"), "error");
    setFolds(Array.from(new Set([...moveFolds(foldedTopics, rows, back).folded, ...receipt.unfolded])));
    showToast(tr("sort.undone"));
  };
  useEffect(() => {
    if (!keys || editing || topicEdit) return;
    const key = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      const shortcut = listShortcut(event);
      if (!shortcut) return;
      if (shortcut === "undo") {
        if (receipt && !readOnly) { event.preventDefault(); undo(); }
        return;
      }
      const id = jumpId(ids, current, shortcut);
      if (id) { event.preventDefault(); open(id); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const focus = editing && rows.find((r) => r.revision.key === editing.revision.key);
  return <nav className="crew-projects" aria-label={t("list.title")}>
    {receipt && !readOnly && <button className="crew-return" type="button" onClick={undo}
      aria-keyshortcuts="Control+Z Meta+Z"><Undo2 size={13} aria-hidden />{tr("sort.afterUndo")}</button>}
    {matching.map((row, i) => {
      const { office: o, folder, section, revision, activity: state } = row;
      const head = leadOf(o);
      const label = agentName(o, head, t("staff.unset"));
      const branch = o.worktree?.branch ?? o.localBranch?.current;
      const active = o.id === current;
      const linked = pullHere(o, revision.value.pull);
      const pullStatus = linked && t(linked.state === "closed" ? "github.prClosed" : `github.${linked.state}`);
      const at = state.latest;
      const { topic, tags, unread, position } = revision.value;
      const prev = matching[i - 1];
      const first = !prev || prev.section !== section;
      const canFold = foldedSections.some((v) => v === section);
      const inTopic = topicOf(row, settings);
      const prevTopic = prev ? topicOf(prev, settings) : "";
      const topicStart = !!topic && !!inTopic && inTopic !== prevTopic;
      // 話題の束が終わった所に見出しが無いと、続きが前の話題の中身に見える。
      const afterTopics = !first && !inTopic && !!prevTopic;
      const number = numbers.get(o.id);
      if (!first && !number && !topicStart) return null;
      const members = topicStart ? matching.filter((r) => topicOf(r, settings) === inTopic) : [];
      const hiddenUnread = members.some((r) => r.revision.value.unread && !numbers.has(r.office.id));
      const labels = [...(topic && !inTopic ? [topic] : []), ...(tags ?? []).map((tag) => "#" + tag)];
      const projectName = snapshot.entries.get(o)?.label;
      const hit = body.hits.get(o.id);
      const hint = [projectName, folder, o.name, branch, label, topic, ...(tags ?? []),
        number && number <= 9 && (shortcutSystem() === "mac" ? "Cmd+" : "Ctrl+") + number].filter(Boolean).join(" · ");
      return <div className="min-w-0" key={revision.key}>
        {first && (section !== "active" || (i > 0 && !topicStart)) && (canFold && !query &&
          matching.some((r) => r.section === section && r.office.id !== current)
          ? <button className="crew-return w-full" type="button" data-folder={section}
              aria-expanded={!folded(section)}
              onClick={() => setExpanded((prev) => prev.includes(section) ? prev.filter((s) => s !== section) : [...prev, section])}>
              <span className="truncate">{titles[section]} · {matching.filter((r) => r.section === section).length}</span>
              <span className="ml-auto">{tr(folded(section) ? "sort.more" : "sort.less")}</span>
            </button>
          : <div className="crew-return">{titles[section]}</div>)}
        {afterTopics && <div className="crew-return">{titles.active}</div>}
        {topicStart && <div className="crew-list-item">
          {query ? <div className="crew-return" data-topic-head={inTopic} title={topic}><bdi className="truncate">{topic}</bdi></div>
            : <button type="button" className="crew-return" data-topic-head={inTopic} title={topic}
              aria-expanded={!topicFolded(inTopic)} onClick={() => foldTopic(inTopic)}>
              {topicFolded(inTopic) ? <ChevronRight size={13} className="shrink-0" aria-hidden /> : <ChevronDown size={13} className="shrink-0" aria-hidden />}
              <bdi className="truncate">{topic}</bdi><span className="shrink-0">· {members.length}</span>
              {hiddenUnread && <span role="img" aria-label={tr("sort.unread")} className="h-2 w-2 shrink-0 rounded-full bg-current" />}
            </button>}
          <ChatButton label={tr("topic.edit", { name: topic })} className="crew-arrange" disabled={readOnly}
            onClick={() => setTopicEdit(topic)}><Ellipsis size={15} aria-hidden /></ChatButton>
        </div>}
        {!!number && <div className="crew-list-item">
          <button type="button" className="crew-project" aria-current={active ? "page" : undefined}
            aria-keyshortcuts={number <= 9 ? `Control+${number} Meta+${number}` : undefined} title={hint} onClick={() => open(o.id)}>
            {(details.includes("folder") || details.includes("date") || unread || position?.mode === "pinned") && <span>
              {unread && <span role="img" aria-label={tr("sort.unread")} className="h-2 w-2 shrink-0 rounded-full bg-current" />}
              {position?.mode === "pinned" && <Pin size={12} aria-label={t("board.pinned")} />}
              {details.includes("folder") && <><FolderClosed size={13} aria-hidden />
                <bdi className="min-w-0 flex-1 truncate">{projectName || folderLabel(folder) || t("company.workspaceNone")}</bdi></>}
              {details.includes("date") && at > 0 && Number.isFinite(at) && <time title={clock.date(at)}>
                {new Date(at).toLocaleDateString(locale, { month: "short", day: "numeric" })}
              </time>}
            </span>}
            <strong className="block truncate"><bdi>{o.name}</bdi></strong>
            {/* 幅が足りないときは前の文を左から隠し、当たった言葉を必ず見せる。 */}
            {hit && <span className="whitespace-pre" data-body-hit="" title={hit.before + hit.hit + hit.after}>
              <span className="shrink-0">{tr("sort.bodyHit")}</span>
              <bdi className="flex min-w-0 flex-1">
                <span className="flex min-w-0 max-w-[45%] shrink-0 justify-end overflow-hidden"><span className="shrink-0">{hit.before}</span></span>
                <b className="min-w-0 overflow-hidden text-ellipsis text-[var(--crew-ink)]">{hit.hit}</b>
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis">{hit.after}</span>
              </bdi>
            </span>}
            <span><bdi className="max-w-[calc(100%-1.5rem)] shrink-0 truncate" title={label}><AgentIcon provider={head?.provider} />{label}</bdi>
              {branch && details.includes("branch") && <><GitBranch size={12} aria-label={t("crew.branch")} /><bdi className="min-w-0 truncate" title={branch}>{branch}</bdi></>}
            </span>
            {linked && <span className="min-w-0" data-list-pull="">
              <bdi>PR #{linked.number}</bdi><span className="truncate" title={t("github.lastState")}>{pullStatus}</span>
            </span>}
            {details.includes("tags") && !!labels.length && <span><bdi className="truncate">{labels.join(" · ")}</bdi></span>}
            {section === "later" && <span>{position?.until ? clock.date(position.until) : t("board.forever")}</span>}
          </button>
          <ChatButton label={tr("sort.for", { title: o.name })} className="crew-arrange" disabled={readOnly}
            onClick={() => {
              if (revision.failed || state.unknown) return showToast(tr("sort.unknown"), "error");
              setEditing(row);
            }}><Ellipsis size={15} aria-hidden /></ChatButton>
        </div>}
      </div>;
    })}
    <div role="status" className="px-2 text-xs">
      {body.searching ? <p className="py-1">{tr("sort.bodySearching")}</p>
        : !matching.length && noResults && <p className="py-1">{tr("sort.bodyNone")}</p>}
      {!body.searching && body.unreadable > 0 && <p className="py-1">{tr("sort.bodyUnreadable", { n: body.unreadable })}</p>}
    </div>
    {editing && focus && !readOnly && <ChatOrganization row={editing} settings={settings}
      topics={Array.from(new Set(rows.map((row) => row.revision.value.topic).filter((v): v is string => !!v)))}
      blocked={!!focus.activity.attention || !!focus.activity.unknown}
      close={() => setEditing(undefined)}
      save={(next) => {
        if (focus.activity.messageAt !== editing.activity.messageAt || focus.activity.unknown) return false;
        const revised = revise(editing.revision, next);
        if (!revised) return false;
        keep([{ before: editing.revision, after: revised }]);
        return true;
      }} />}
    {topicEdit && !readOnly && <TopicDialog name={topicEdit} rows={rows} onNew={onNew}
      labelOf={(o) => snapshot.entries.get(o)?.label} close={() => setTopicEdit(undefined)}
      save={(changes) => {
        const revised = reviseAll(changes);
        if (revised?.length) keep(revised);
        return !!revised;
      }} />}
  </nav>;
}
