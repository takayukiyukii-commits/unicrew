"use client";

import { askUser } from "@/lib/ask-user";
import { changeTopic, uniqueTopic } from "@/lib/office/topic-group";
import { movePrompt } from "@/lib/office/close-confirm";
import { ThreadMenu, threadAnchor } from "../ThreadMenu";
import { useClock } from "@/components/TimeFormat";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ARCHIVE_JUMP, finishArchive, reportArchived, takeArchiveRequest } from "@/lib/office/archive-jump";
import { createPortal } from "react-dom";
import { ArchiveRestore, Check, ChevronDown, ChevronRight, CircleCheck, Clock3, Ellipsis, FolderClosed, GitBranch, ListChecks, Pencil, Pin, Trash2, Undo2, X } from "lucide-react";
import { nearby, placeRows, readyForListChange, selectable, type ListAction } from "@/lib/office/list-actions";
import { MAX_SELECTION } from "@/lib/office/list-delete";
import { ListTitleDialog } from "./ListTitleDialog";
import {
  activity, arrangement, foldedSections, isReminded, jumpId, keepReceipt, lastReceipt, listChange, listPrefix, listShortcut,
  listTags, listTitle, markRead, matchesLabels, tagKey, moveFolds, orderChats, positionFor, readFoldedTopics, revise, reviseAll, saveFoldedTopics, storedActivity, topicOf, validTopic, visibleDetails,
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
import { hereLinks } from "@/lib/office/topic-links";
import { topicName } from "@/lib/office/github-topic";
import { leadOf } from "@/lib/office/engine";
import { jobTitle } from "@/lib/office/job-name";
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
  row: ConversationRow; settings: ListSettings; topics: Arrangement[]; blocked: boolean;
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
  const latestSave = useRef(save);
  latestSave.current = save;
  const place = async (v: Arrangement) => {
    const prompt = movePrompt(settings,[value.position?.mode],v.position?.mode);
    if (prompt && !await askUser(tr(`check.${prompt}`,{names: row.office.name}))) return;
    if (!dialog.current?.open) return;
    if (latestSave.current(v)) close();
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
      const group=label===value.topic ? value.group : uniqueTopic(topics,label);
      if (group===null) return setProblem("topic.ambiguous");
      place({ ...changeTopic(value,label,group), tags: list.length ? list : undefined });
    }}>
      <label className="block">{tr("sort.name")}
        <input type="text" autoComplete="off" className={field} data-topic="" value={topic} list="chat-topics"
          onChange={(e) => setTopic(e.target.value)} />
      </label>
      <datalist id="chat-topics">{Array.from(new Set(topics.flatMap(v=>v.topic?[v.topic]:[]))).map((name) => <option key={name} value={name} />)}</datalist>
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
  onDelete?: (office: Office, next?: string) => void;
  onDeleteMany?: (offices: Office[], next?: string) => Promise<boolean>;
  onRename?: (office: Office, name: string) => Promise<boolean>;
  draftIds?: ReadonlySet<string>;
  onNew?: (folder?: string, topic?: string, fresh?:boolean, source?:string) => unknown;
}

export function ConversationList({ offices, run, settings, now, current, scope, query, showCurrent, noResults, keys, readOnly, choose, onNew, onDelete, onDeleteMany, onRename, draftIds }: Props) {
  const { t, locale } = useOfficeT();
  const clock = useClock();
  const { t: tr } = useTranslation();
  const [expanded, setExpanded] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const [editing, setEditing] = useState<ConversationRow>();
  const [renaming, setRenaming] = useState<ConversationRow>();
  const [selection, setSelection] = useState<ConversationRow[]>();
  const [removing, setRemoving] = useState(false);
  const currentList = useRef({offices,current,run,readOnly,scope,query,selection});
  currentList.current = {offices,current,run,readOnly,scope,query,selection};
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const choice = useChoiceLabel(settings.chatReminders);
  useEffect(() => {
    setSelection(undefined);
    setMenu(undefined);
  }, [scope, query, current, readOnly]);
  const [foldedTopics, setFoldedTopics] = useState(readFoldedTopics);
  const [topicEdit, setTopicEdit] = useState<{name:string; identity:string}>();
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
  const matching = rows.filter(({ office: o, project, folder, revision, section, activity: state }) => {
    // 探しているときは、絞り込みの外からも見つける。
    if (scope && !query && section !== "waiting" && o.id !== current && project !== scope) return false;
    if (!query || section === "waiting" || (o.id === current && showCurrent) || matchesLabels(revision.value, query) || body.hits.has(o.id)) return true;
    const head = leadOf(o);
    return [folder, snapshot.entries.get(o)?.label, o.name, o.userTitle, state.job, o.workspace, o.worktree?.branch, o.localBranch?.current, head && agentName(o, head)]
      .some((v) => v && nameSearchKey(v).includes(query));
  });
  const folded = (s: string) => !query && !expanded.includes(s) && foldedSections.some((v) => v === s);
  // 設定の「対応済みの会話」に件数を渡し、そこからの合図で束を開いて見出しへ移る
  const handledCount = query ? null : matching.filter((r) => r.section === "archived").length;
  useEffect(() => { reportArchived(handledCount); }, [handledCount]);
  useEffect(() => () => reportArchived(null), []);
  const listRoot = useRef<HTMLElement>(null);
  const currentHandled = useRef(false);
  currentHandled.current = matching.some((r) => r.office.id === current && r.section === "archived");
  const [handledJump, setHandledJump] = useState(0);
  useEffect(() => {
    const take = () => {
      if (!takeArchiveRequest("list")) return;
      setExpanded((prev) => prev.includes("archived") ? prev : [...prev, "archived"]);
      setHandledJump((n) => n + 1);
    };
    take();
    window.addEventListener(ARCHIVE_JUMP, take);
    return () => window.removeEventListener(ARCHIVE_JUMP, take);
  }, []);
  useEffect(() => {
    if (!handledJump) return;
    // 設定を閉じて元の場所へフォーカスが戻ったあとで移る。一覧がまだ隠れていれば（重ねた欄を閉じている途中など）少し待って試し直す
    let timer = 0;
    const started = Date.now();
    // 試し直しの間に本人が操作したら、そこでやめる（フォーカスを取り上げない）
    const stop = () => { window.clearTimeout(timer); finishArchive(); };
    const user = (e: Event) => { if (e.isTrusted) stop(); };
    window.addEventListener("pointerdown", user, true);
    window.addEventListener("keydown", user, true);
    const attempt = () => {
      // 対応済みがいま開いている会話だけのときは、束の見出しが出ないので、その会話の行へ
      const head = listRoot.current?.querySelector<HTMLElement>('[data-folder="archived"]') ??
        (currentHandled.current ? listRoot.current?.querySelector<HTMLElement>('.crew-project[aria-current="page"]') : null);
      const usable = (el: HTMLElement | null | undefined) => !!el && el.getClientRects().length > 0 && !el.closest("[inert]");
      if (head && usable(head)) {
        head.scrollIntoView({ block: "nearest" });
        head.focus({ preventScroll: true });
        if (document.activeElement === head) return stop();
      }
      // 一覧が見えていて移る先が無い（対応済みが無い）なら、そこで終える。一覧を出し直し続けない
      if (!head && usable(listRoot.current)) return stop();
      if (Date.now() - started < 3000) timer = window.setTimeout(attempt, 100);
      else stop();
    };
    timer = window.setTimeout(attempt, 50);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", user, true);
      window.removeEventListener("keydown", user, true);
    };
  }, [handledJump]);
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
  const sameRow = (before: ConversationRow) => {
    const after = matching.find((row) => row.office === before.office);
    return !!after && numbers.has(before.office.id) && selectable(after) &&
      before.activity.messageAt === after.activity.messageAt && before.revision.raw === after.revision.raw;
  };
  const stale = selection?.some((row) => !sameRow(row));
  const toggleRow = (row: ConversationRow) => {
    if (!selection || readOnly || removing || !selectable(row)) return;
    const rest = selection.filter((v) => v.office.id !== row.office.id);
    if (rest.length < selection.length) return setSelection(rest);
    if (rest.length >= MAX_SELECTION) return showToast(tr("sort.maxSelection"), "error");
    setSelection([...rest, row]);
  };
  const follow = (target: ConversationRow[], removed = false) =>
    nearby(rows, ids, current, target.map((row) => row.office.id), removed);
  const place = async (target: ConversationRow[], action: ListAction) => {
    if (readOnly || removing) return;
    const prompt = movePrompt(settings,target.map(row=>row.revision.value.position?.mode),action);
    if (prompt) {
      const names = target.map(row=>row.office.name).join("\n");
      if (!await askUser(tr(`check.${prompt}`,{names}))) return;
      const latest=currentList.current;
      if (!alive.current || latest.offices!==offices || latest.current!==current || latest.run!==run || latest.readOnly ||
          latest.selection!==selection || latest.scope!==scope || latest.query!==query) return;
    }
    const revised = target.every(sameRow) && placeRows(target, action, settings, current, run);
    if (!revised) return showToast(tr("sort.changed"), "error");
    const next = action !== "normal" && follow(target);
    setSelection(undefined);
    keep(revised);
    if (next) open(next);
  };
  const removeMany = async () => {
    if (!onDeleteMany || readOnly || removing || !selection?.length || stale) return;
    if (!readyForListChange(selection, current, run)) return showToast(tr("sort.changed"), "error");
    setRemoving(true);
    try {
      if (await onDeleteMany(selection.map((row) => row.office), follow(selection, true))) setSelection(undefined);
    } finally { setRemoving(false); }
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
    if (!keys || editing || topicEdit || renaming) return;
    const key = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      if (selection) {
        if (event.key === "Escape" && !removing) { event.preventDefault(); setSelection(undefined); }
        return;
      }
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
  return <nav ref={listRoot} className="crew-projects" aria-label={t("list.title")}>
    {selection && !readOnly && <div className="crew-bulk" data-bulk="">
      <div className="flex w-full items-center justify-between">
        <span role="status">{tr("sort.selectedCount", { n: selection.length })}</span>
        <button type="button" disabled={removing} className={control} onClick={() => setSelection(undefined)}>{tr("common.cancel")}</button>
      </div>
      {stale ? <p role="alert">{tr("sort.selectedChange")}</p> : <>
        {(["archived", "tomorrow", "normal"] as const).map((action) =>
          <button type="button" disabled={removing || !selection.length} data-bulk-place={action} key={action}
            className={control} onClick={() => place(selection, action)}>{choice(action)}</button>)}
        {onDeleteMany && <button type="button" disabled={removing || !selection.length} data-bulk-delete=""
          className={control + " text-red-600"} onClick={() => void removeMany()}>
          <Trash2 size={13} className="mr-1 inline" aria-hidden />{tr("sidebar.deleteThread")}
        </button>}
      </>}
    </div>}
    {receipt && !readOnly && !selection && <button className="crew-return" type="button" onClick={undo}
      aria-keyshortcuts="Control+Z Meta+Z"><Undo2 size={13} aria-hidden />{tr("sort.afterUndo")}</button>}
    {matching.map((row, i) => {
      const { office: o, folder, section, revision, activity: state } = row;
      const head = leadOf(o);
      const label = agentName(o, head, t("staff.unset"));
      // 1行目：本人が付けた題 > いまの仕事の題 > 前からの題。2行目：作業中なら先頭の担当と仕事名（ほかの担当は人数）
      const shownTitle = listTitle(o, state) ?? t("project.new");
      const crew = (state.crew ?? []).flatMap((c) => { const s = o.staff.find((x) => x.id === c.id); return s ? [{ staff: s, job: c.job }] : []; });
      const runner = crew[0];
      const role = runner && (runner.job && !runner.staff.lead ? jobTitle(runner.job, locale) : agentName(o, runner.staff, t("staff.unset")));
      const running = runner && t(crew.length > 1 ? "list.runningMore" : "list.running", { role, n: crew.length - 1 });
      const crewNames = crew.map((c) => c.job && !c.staff.lead ? `${jobTitle(c.job, locale)} (${agentName(o, c.staff)})` : agentName(o, c.staff)).join(", ");
      const branch = o.worktree?.branch ?? o.localBranch?.current;
      const active = o.id === current;
      const restorable = section === "archived" || section === "later" || section === "stored";
      const linked = pullHere(o, revision.value.pull);
      const moreLinks=hereLinks(o,revision.value).filter((v)=>v.kind!=="pull" || v.repo!==linked?.repo || v.number!==linked.number);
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
      const duplicate=topicStart&&matching.some(r=>tagKey(r.revision.value.topic??"")===tagKey(topic)&&
        topicOf(r,settings)!==inTopic&&r.revision.value.group?.id!==revision.value.group?.id);
      const pcs = [...new Set(members.flatMap(r=>r.revision.value.group?.pcs??[]))];
      const hiddenUnread = members.some((r) => r.revision.value.unread && !numbers.has(r.office.id));
      const labels = [...(topic && !inTopic ? [topic] : []), ...(tags ?? []).map((tag) => "#" + tag)];
      const projectName = snapshot.entries.get(o)?.label;
      const hit = body.hits.get(o.id);
      const hint = [projectName, folder, shownTitle, branch, running ? crewNames : label, topic, ...(tags ?? []),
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
              <bdi className="truncate">{topic}</bdi>
              {duplicate&&revision.value.group&&<span className="shrink-0">{revision.value.group.id.slice(0,8)}</span>}
              <span className="shrink-0">· {members.length}</span>
              {!!pcs.length && <span className="max-w-[42%] truncate" data-topic-pcs="" title={pcs.join(", ")}><bdi>{pcs.join(", ")}</bdi></span>}
              {hiddenUnread && <span role="img" aria-label={tr("sort.unread")} className="h-2 w-2 shrink-0 rounded-full bg-current" />}
            </button>}
          <ChatButton label={tr("topic.edit", { name: topic })} className="crew-arrange" disabled={readOnly}
            onClick={() => setTopicEdit({name:topic,identity:inTopic})}><Ellipsis size={15} aria-hidden /></ChatButton>
        </div>}
        {!!number && <div className="crew-list-item" data-selecting={selection ? "" : undefined} onContextMenu={(event) => {
          if (!readOnly && !selection) setMenu({ id: o.id, ...threadAnchor(event) });
        }}>
          {selection && <input type="checkbox" className="crew-bulk-check" aria-label={tr("sort.selectChat", { name: o.name })}
            disabled={!selectable(row) || removing} checked={selection.some((r) => r.office.id === o.id)} onChange={() => toggleRow(row)} />}
          <button type="button" className="crew-project" aria-current={active ? "page" : undefined}
            disabled={!!selection && (!selectable(row) || removing)}
            aria-keyshortcuts={!selection && number <= 9 ? `Control+${number} Meta+${number}` : undefined}
            title={hint} onClick={() => selection ? toggleRow(row) : open(o.id)}>
            <span className="crew-thread-title">
              <strong className="flex min-w-0 flex-1 items-center gap-1.5">
                {state.attention && <i role="img" aria-label={titles[state.attention]} data-attention={state.attention} />}
                {unread && <span role="img" aria-label={tr("sort.unread")} className="h-2 w-2 shrink-0 rounded-full bg-current" />}
                {position?.mode === "pinned" && <Pin className="shrink-0" size={12} aria-label={t("board.pinned")} />}
                <bdi data-row-title="" className="min-w-0 flex-1 truncate">{shownTitle}</bdi>
              </strong>
              {draftIds?.has(o.id)&&<small data-has-draft="" className="shrink-0 rounded border border-current px-1 text-[10px] font-medium text-[var(--crew-muted)]">{t("draft.available")}</small>}
              {details.includes("date") && at > 0 && Number.isFinite(at) && <time className="shrink-0 text-[11px] font-normal tabular-nums text-[var(--crew-muted)]" title={clock.date(at)}>
                {new Date(at).toLocaleDateString(locale, { month: "short", day: "numeric" })}
              </time>}
            </span>
            {/* 幅が足りないときは前の文を左から隠し、当たった言葉を必ず見せる。 */}
            {hit && <span className="whitespace-pre" data-body-hit="" title={hit.before + hit.hit + hit.after}>
              <span className="shrink-0">{tr("sort.bodyHit")}</span>
              <bdi className="flex min-w-0 flex-1">
                <span className="flex min-w-0 max-w-[45%] shrink-0 justify-end overflow-hidden"><span className="shrink-0">{hit.before}</span></span>
                <b className="min-w-0 overflow-hidden text-ellipsis text-[var(--crew-ink)]">{hit.hit}</b>
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis">{hit.after}</span>
              </bdi>
            </span>}
            <span>
              {details.includes("folder") && <><FolderClosed size={12} aria-hidden />
                <bdi className="min-w-0 truncate">{projectName || folderLabel(folder) || t("company.workspaceNone")}</bdi></>}
              {running
                ? <bdi data-list-running="" className="ml-auto max-w-[70%] shrink-0 truncate" title={crewNames}>
                  <AgentIcon provider={runner.staff.provider} />{running}</bdi>
                : <bdi className="ml-auto max-w-[60%] shrink-0 truncate" title={label}><AgentIcon provider={head?.provider} />{label}</bdi>}
            </span>
            {branch && details.includes("branch") && <span><GitBranch size={12} aria-label={t("crew.branch")} /><bdi className="min-w-0 truncate" title={branch}>{branch}</bdi></span>}
            {linked && <span className="min-w-0" data-list-pull="">
              <bdi>PR #{linked.number}</bdi><span className="truncate" title={t("github.lastState")}>{pullStatus}</span>
            </span>}
            {moreLinks.length>0 && <span className="min-w-0" data-list-topics="">
              <bdi className="truncate" title={moreLinks.map(topicName).join(", ")}>{moreLinks.slice(0,2).map(topicName).join(" · ")}
                {moreLinks.length>2?" +"+(moreLinks.length-2):""}</bdi>
            </span>}
            {details.includes("tags") && !!labels.length && <span><bdi className="truncate">{labels.join(" · ")}</bdi></span>}
            {section === "later" && <span>{position?.until ? clock.date(position.until) : t("board.forever")}</span>}
          </button>
          {!selection && !readOnly && selectable(row) && <div className="crew-quick">
            <ChatButton label={tr(restorable ? "sort.restoreChat" : "sort.doneChat", { name: o.name })}
              data-quick-place={restorable ? "normal" : "archived"}
              className="crew-arrange" onClick={() => place([row], restorable ? "normal" : "archived")}>
              {restorable ? <ArchiveRestore size={15} aria-hidden /> : <CircleCheck size={15} aria-hidden />}
            </ChatButton>
            <ChatButton label={tr("sort.laterChat", { name: o.name, when: choice("tomorrow") })}
              data-quick-place="tomorrow" className="crew-arrange" onClick={() => place([row], "tomorrow")}>
              <Clock3 size={15} aria-hidden />
            </ChatButton>
          </div>}
          {!selection && <ChatButton label={tr("sidebar.actions", { title: o.name })} className="crew-arrange" disabled={readOnly}
            aria-haspopup="dialog" aria-expanded={menu?.id === o.id}
            onClick={(event) => setMenu({ id: o.id, ...threadAnchor(event) })}><Ellipsis size={15} aria-hidden /></ChatButton>}
          {menu?.id === o.id && !readOnly && <ThreadMenu anchor={menu} title={o.name} close={() => setMenu(undefined)}
            remove={onDelete && (() => onDelete(o, follow([row], true)))}
            reason={state.attention ? t("list.deleteBusy") : state.unknown ? tr("sort.unknown") : undefined}>
            <button type="button" onClick={() => {
              if (revision.failed || state.unknown) return showToast(tr("sort.unknown"), "error");
              setEditing(row);
            }}><FolderClosed size={14} aria-hidden /><span className="truncate">{tr("sort.for", { title: o.name })}</span></button>
            {onRename && <button type="button" disabled={!selectable(row)} data-rename-list="" onClick={() => setRenaming(row)}>
              <Pencil size={14} aria-hidden />{tr("sidebar.renameThread")}</button>}
            <button type="button" data-select-many="" disabled={!selectable(row)} onClick={() => setSelection([row])}>
              <ListChecks size={14} aria-hidden />{tr("sort.selectMany")}</button>
          </ThreadMenu>}
        </div>}
      </div>;
    })}
    <div role="status" className="px-2 text-xs">
      {body.searching ? <p className="py-1">{tr("sort.bodySearching")}</p>
        : !matching.length && noResults && <p className="py-1">{tr("sort.bodyNone")}</p>}
      {!body.searching && body.unreadable > 0 && <p className="py-1">{tr("sort.bodyUnreadable", { n: body.unreadable })}</p>}
    </div>
    {renaming && onRename && !readOnly && <ListTitleDialog initial={renaming.office.userTitle ?? renaming.office.name} close={() => setRenaming(undefined)}
      save={async (name) => sameRow(renaming) && readyForListChange([renaming], current, run) && onRename(renaming.office, name)} />}
    {editing && focus && !readOnly && <ChatOrganization row={editing} settings={settings}
      topics={rows.map(row=>row.revision.value)}
      blocked={!!focus.activity.attention || !!focus.activity.unknown}
      close={() => setEditing(undefined)}
      save={(next) => {
        if (focus.activity.messageAt !== editing.activity.messageAt || focus.activity.unknown ||
            (focus.activity.attention && next.position !== editing.revision.value.position &&
              next.position?.mode !== "pinned" && next.position?.mode !== "normal")) return false;
        const revised = revise(editing.revision, next);
        if (!revised) return false;
        keep([{ before: editing.revision, after: revised }]);
        if (next.position !== editing.revision.value.position && next.position &&
          ["archived", "later", "stored"].includes(next.position.mode)) {
          const id = follow([editing]);
          if (id) open(id);
        }
        return true;
      }} />}
    {topicEdit && !readOnly && <TopicDialog name={topicEdit.name} identity={topicEdit.identity} rows={rows} onNew={onNew}
      labelOf={(o) => snapshot.entries.get(o)?.label} close={() => setTopicEdit(undefined)}
      save={(changes) => {
        const revised = reviseAll(changes);
        if (revised?.length) keep(revised);
        return !!revised;
      }} />}
  </nav>;
}
