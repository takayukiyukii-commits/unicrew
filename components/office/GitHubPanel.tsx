"use client";

import { createPortal } from "react-dom";
import { WebLinks } from "./WebLinks";
import { useContext, useEffect, useImperativeHandle, useRef, useState, type MouseEvent, type Ref } from "react";
import { GitHubItemDetails } from "./GitHubItemDetails";
import { isTauri } from "@/lib/tauri";
import { CircleDot, GitPullRequest, X } from "lucide-react";
import type { Office } from "@/lib/office/types";
import { effectiveWriters } from "@/lib/project-writer";
import { prStyleHint, sameWriting, type GitWriting } from "@/lib/git-writing";
import { projectRoot, projectPreferences } from "@/lib/project-preferences";
import { loadSettings } from "@/lib/storage";
import { loadOffices } from "@/lib/office/store";
import { arrangement, revise, listChange, listKey, type Revision } from "@/lib/office/conversation-list";
import { confirmPull, connectPull, pullMatches, type ChatPull } from "@/lib/office/chat-pull";
import { TopicLinks } from "./TopicLinks";
import { SourceGuides } from "./SourceGuides";
import { GitHubReview } from "./GitHubReview";
import { RepositoryPulls } from "./RepositoryPulls";
import { addPullPage, type PullList } from "@/lib/office/pull-list";
import { workspaceStatus, githubPullList, githubPullStatus, githubJobLog, githubProject, githubActivity, type GitHubSource, type GitHubProject } from "@/lib/tauri";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import { reviewSteps, changeView, loadViews, filterIssues, issueChoices, openIssues, markReviewed, readReviewed, reviewKey, type GitHubActivity, type GitHubItem,
  type ActionsJob, type ActionsLog, type GitHubSection, type IssueFilter, type SavedView } from "@/lib/office/github";

const errorKey: Record<string, OfficeKey> = {
  BRANCH_CHANGED: "github.tryAgain", BRANCH_DETACHED: "github.tryAgain", BRANCH_EMPTY: "github.tryAgain",
  GITHUB_ORIGIN: "github.origin", GITHUB_MISSING: "github.missing", GITHUB_FORMAT: "github.format",
  GITHUB_LARGE: "github.large", GITHUB_TIMEOUT: "github.timeout",
  GITHUB_JOB_CHANGED: "github.logChanged", GITHUB_JOB_MISSING: "github.logMissing", GITHUB_JOB_LARGE: "github.logLarge",
};
const button = "rounded-md border border-slate-300 px-2.5 py-1.5 font-semibold hover:bg-slate-50 disabled:opacity-50";
const field = "min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm";

function FailedJob({ source, project, number, job, name }: {
  source: GitHubSource; project: GitHubProject; number: number; job: ActionsJob; name: string;
}) {
  const { t } = useOfficeT();
  const [log, setLog] = useState<ActionsLog | null>(null);
  const [error, setError] = useState<OfficeKey | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const seq = useRef(0);
  useEffect(() => () => { seq.current++; }, []);
  const close = () => {
    seq.current++;
    setLog(null);
    setError(null);
    setFilter("");
    setLoading(false);
  };
  const read = async () => {
    const current = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const result = await githubJobLog(source, project, number, job);
      if (current === seq.current) setLog(result);
    } catch (e) {
      if (current === seq.current) setError(errorKey[e instanceof Error ? e.message : String(e)] ?? "github.logMissing");
    } finally {
      if (current === seq.current) setLoading(false);
    }
  };
  const query = filter.trim().toLowerCase();
  const lines = log?.text.split("\n").filter((line) => !query || line.toLowerCase().includes(query));
  return <div className="mt-1 grid min-w-0 gap-2">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} aria-expanded={!!log || loading}
        aria-label={t(log || loading ? "github.hideLogFor" : "github.logFor", { name })}
        onClick={() => log || loading ? close() : void read()}>
        {t(log || loading ? "github.hideLog" : "github.log")}
      </button>
      {loading && <span role="status">{t("github.loadingLog")}</span>}
    </div>
    {error && <p role="alert" className="text-red-800">{t(error)}</p>}
    {log && <div className="grid min-w-0 gap-2 rounded-md bg-slate-100 p-2">
      <p>{t("github.logNotice")}</p>
      {log.truncated && <p className="text-amber-900">{t("github.logTruncated")}</p>}
      {log.filtered && <p>{t("github.logFiltered")}</p>}
      <input type="search" className={field} value={filter} onChange={(event) => setFilter(event.target.value)}
        aria-label={t("github.searchLog")} placeholder={t("github.searchLog")} />
      {lines?.length ? <pre tabIndex={0} dir="ltr" className="max-h-72 min-w-0 select-text overflow-auto whitespace-pre-wrap break-all rounded bg-slate-950 p-3 font-mono text-xs leading-5 text-slate-100">{lines.join("\n")}</pre>
        : <p role="status">{t("github.logEmpty")}</p>}
    </div>}
  </div>;
}

function ReviewedFiles({ item, allowGuide }: { item: GitHubItem; allowGuide: boolean }) {
  const { t } = useOfficeT();
  const [checked, setChecked] = useState(new Set<string>());
  const [error, setError] = useState(false);
  const [selected, setGuided] = useState(false);
  const guided = allowGuide && selected;
  const key = reviewKey(item);
  const { files, total } = item.changes!;
  useEffect(() => {
    const read = (event?: StorageEvent) => {
      if (event?.key && !event.key.startsWith(key + ":")) return;
      try {
        setChecked(readReviewed(item));
        setError(false);
      } catch {
        setChecked(new Set());
        setError(true);
      }
    };
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, [item, key]);
  const mark = (name: string, done: boolean) => {
    try {
      setChecked(markReviewed(item, name, done));
      setError(false);
    } catch {
      setError(true);
    }
  };
  return <details>
    <summary className="cursor-pointer font-medium">{t("github.files", { count: checked.size, total })}</summary>
    <p className="my-1 text-xs text-slate-600">{t("github.local")}</p>
    {allowGuide && <div role="group" aria-label={t("github.order")} className="my-2 flex flex-wrap gap-1 text-xs">
      {([false, true] as const).map((guide) => <button type="button" key={String(guide)}
        aria-pressed={guided === guide} onClick={() => setGuided(guide)}
        className={button + (guided === guide ? " bg-indigo-50 text-indigo-800" : "")}>
        {t(guide ? "github.guide" : "github.list")}
      </button>)}
    </div>}
    {guided && <p className="text-xs text-slate-600">{t("github.guideHint")}</p>}
    {files.length < total && <p className="text-xs text-amber-800">{t("github.partial", { count: files.length, total })}</p>}
    {error && <p className="text-xs text-red-800" role="alert">{t("github.markError")}</p>}
    <ul className="divide-y text-xs">
      {reviewSteps(files, guided).map(({ file, topic }, index) => <li key={file.path}>
        <label className="flex cursor-pointer items-start gap-2 py-2">
          <input type="checkbox" className="accent-indigo-700" checked={checked.has(file.path)}
            onChange={(e) => mark(file.path, e.target.checked)} />
          <span className="min-w-0 flex-1">
            {guided && <span className="me-1 font-semibold">{index + 1}.</span>}
            <bdi className="whitespace-pre-wrap break-all font-mono">{file.path}</bdi>
            {guided && <span className="mt-1 block text-slate-600">{t(("github.guide." + topic) as OfficeKey)}</span>}
          </span>
          <span className="font-mono text-emerald-800">+{file.additions}</span>
          <span className="font-mono text-red-800">−{file.deletions}</span>
        </label>
      </li>)}
    </ul>
  </details>;
}

type Entry = { source: GitHubSource; shortcuts?: never }
  | { source?: never; shortcuts: Record<GitHubSection, boolean> };

export function GitHubPanel({ office, source: initial, shortcuts, onDraft, onVisit, entryRef, writing, guide, styleSettings }: Entry & {
  styleSettings: GitWriting;
  entryRef?: Ref<(section: GitHubSection) => void>;
  office: Office;
  onVisit?: (id: string) => boolean;
  onDraft: (text: string) => boolean; writing: boolean; guide: boolean;
}) {
  const { t, locale } = useOfficeT();
  const visit = useContext(WebLinks);
  const dialog = useRef<HTMLDialogElement>(null);
  const [checked, setChecked] = useState<GitHubSource | null>(null);
  const source = initial ?? checked;
  const [project, setProject] = useState<GitHubProject | null>(null);
  const repo = project?.repo ?? "";
  const [section, setSection] = useState<GitHubSection | "repository" | null>(null);
  const [directory, setDirectory] = useState<PullList | null>(null);
  const [result, setResult] = useState<GitHubActivity | null>(null);
  const [loading, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const busy = loading || sending;
  function onSending(active: boolean, sent = false) {
    setSending(active);
    if (!sent) return;
    // 反映前のレビュー状態・ラベル・割り当て先を、次の操作の根拠にしない。
    ++generation.current;
    setResult(null);
    setDirectory(null);
    setError(null);
    setNotice("ghAct.ok");
  }
  const [error, setError] = useState<OfficeKey | null>(null);
  const [notice, setNotice] = useState<OfficeKey | null>(null);
  const [filter, setFilter] = useState<IssueFilter>(openIssues);
  const [views, setViews] = useState<SavedView[]>([]);
  const [name, setName] = useState("");
  const generation = useRef(0);
  const writingEnabled = useRef(writing);
  writingEnabled.current = writing;

  const [linked, setLinked] = useState(() => arrangement(office));
  const pull = linked.value.pull;
  const same = pull && source && project && pullMatches(pull, office, source, project);
  useEffect(() => {
    const refresh = () => setLinked(arrangement(office));
    const changed = (ev: StorageEvent) => { if (!ev.key || ev.key === listKey(office)) refresh(); };
    window.addEventListener("storage", changed);
    window.addEventListener(listChange, refresh);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener(listChange, refresh);
    };
  }, [office]);
  useEffect(() => () => { ++generation.current; }, []);

  function saveLink(before: Revision, next?: ChatPull) {
    const saved = loadOffices().filter((o) => listKey(o) === before.key);
    if (saved.length !== 1 || (next && (!source || !project || !pullMatches(next, saved[0], source, project))) ||
      !revise(before, { ...before.value, pull: next })) {
      setNotice("github.savedFail");
      setLinked(arrangement(office));
      return;
    }
    setNotice(null);
  }

  // 入口では端末上のブランチと接続先だけを調べる。外部の一覧は確認後に読み込む。
  const start = async (next: GitHubSection | null, preferred: GitHubSection | null = null) => {
    const current = ++generation.current;
    setBusy(true);
    setSection(next ?? preferred);
    setDirectory(null);
    setResult(null);
    setError(null);
    setNotice(null);
    try {
      if (!next) {
        setLinked(arrangement(office));
        setProject(null);
        setViews([]);
        setFilter(openIssues);
        setName("");
        dialog.current?.showModal();
        let target = initial;
        if (!target) {
          const workspace = office.workspace;
          setChecked(null);
          if (!isTauri()) { setError("github.desktopOnly"); return; }
          if (!workspace) { setError("github.chooseFolder"); return; }
          const status = await workspaceStatus(workspace).catch((e) => {
            if (current === generation.current) setError(String(e).includes("NOT_A_REPO") ? "github.chooseFolder" : "changes.error");
            return null;
          });
          if (!status || current !== generation.current) return;
          const { history } = status;
          if (!history) { setError("github.chooseFolder"); return; }
          if (!history.commits[0]?.id) { setError("changes.noHistory"); return; }
          if (!history.branch) { setError("changes.detached"); return; }
          const expected = office.worktree?.branch ?? office.localBranch?.current;
          if (expected && expected !== history.branch) { setError("github.tryAgain"); return; }
          target = { workspace, branch: history.branch, head: history.commits[0].id };
          setChecked(target);
        }
        const resolved = await githubProject(target);
        if (current === generation.current) setProject(resolved);
      } else {
        if (!source || !project) throw new Error("BRANCH_CHANGED");
        const loaded = await githubActivity(source, project, next);
        if (current !== generation.current) return;
        setResult(loaded);
        // 既に選んだ1件だけを更新。開いている一覧にないことをマージの証拠にしない。
        if (next === "pulls" && pull && same) {
          try {
            const status = await githubPullStatus(source, project, pull.number);
            if (current !== generation.current) return;
            const fresh = confirmPull(pull, status, Date.now());
            if (!fresh) setNotice("github.trackingChanged");
            else if (fresh.state !== pull.state || fresh.mergedAt !== pull.mergedAt) saveLink(linked, fresh);
          } catch (e) {
            if (current === generation.current) setNotice(["GITHUB_PR_CHANGED", "BRANCH_CHANGED"].includes(String(e))
              ? "github.trackingChanged" : "github.outdated");
          }
        }
        if (next === "issues") {
          try { setViews(loadViews(repo)); }
          catch { setViews([]); setError("github.storage"); }
        }
      }
    } catch (e) {
      if (current === generation.current) setError(errorKey[e instanceof Error ? e.message : String(e)] ?? "github.query");
    } finally {
      if (current === generation.current) setBusy(false);
    }
  };

  // こちらは他のブランチやフォークも含む。現在の会話の追跡先・承認・CI の状態には反映しない。
  const readDirectory = async (more = false) => {
    if (!source || !project || busy || (more && !directory?.nextCursor)) return;
    const current = ++generation.current;
    setBusy(true);
    setSection("repository");
    setResult(null);
    setError(null);
    setNotice(null);
    if (!more) setDirectory(null);
    try {
      const page = await githubPullList(source, project, more && directory ? directory.nextCursor : null);
      if (current === generation.current) setDirectory(addPullPage(more ? directory : null, page));
    } catch (e) {
      if (current !== generation.current) return;
      const code = e instanceof Error ? e.message : String(e);
      if (code === "GITHUB_VIEWER_CHANGED" || code === "BRANCH_CHANGED") setDirectory(null);
      setError(code === "GITHUB_VIEWER_CHANGED" ? "pulls.account" : errorKey[code] ?? "github.query");
    } finally {
      if (current === generation.current) setBusy(false);
    }
  };

  const updateViews = (title: string, value?: IssueFilter) => {
    try {
      setViews(changeView(repo, title, value, views.find((v) => v.name === title)));
      if (value) setName("");
      setError(null);
    } catch (e) {
      setError(e instanceof Error && e.message === "GITHUB_DUPLICATE" ? "github.duplicate"
        : e instanceof Error && e.message === "GITHUB_VIEW_CHANGED" ? "github.viewChanged" : "github.storage");
    }
  };

  // 依頼には外部の題名や検査名を貼り付けない。確認済みの番号と参照だけを使う。
  const draft = async (item: GitHubItem, kind: "issue" | "fix" | "review" | "resolve" | "respond" | "describe") => {
    const current = ++generation.current;
    setBusy(true);
    setError(null);
    try {
      if (!source) throw new Error("BRANCH_CHANGED");
      const latest = await githubProject(source);
      if (current !== generation.current || !dialog.current?.open) return;
      if (latest.repo !== repo || latest.searchBranch !== project?.searchBranch || (item.head && item.head !== source.head)) throw new Error("BRANCH_CHANGED");
      if (kind !== "issue" && (!item.head || item.head !== source.head)) throw new Error("BRANCH_CHANGED");
      if ((kind === "review" || kind === "describe") && !writingEnabled.current) throw new Error("BRANCH_CHANGED");
      let text = t(("github." + kind + "Text") as OfficeKey, { url: item.url, head: item.head ?? "" });
      if (kind === "describe") {
        const saved = effectiveWriters({ ...loadSettings(), ...projectPreferences(office) }, projectRoot(office));
        const hint = prStyleHint(saved, locale);
        if (saved.prWriting !== true || !sameWriting(saved, styleSettings) || hint === null) {
          setError("github.styleChanged");
          return;
        }
        if (hint) text += "\n\n" + hint;
      }
      if (!onDraft(text)) { setError("review.lost"); return; }
      dialog.current.close();
    } catch {
      if (current === generation.current) setError("github.tryAgain");
    } finally {
      if (current === generation.current) setBusy(false);
    }
  };

  const act = async (action: "open" | "number" | "link", item: Pick<GitHubItem, "number" | "url">, click?: MouseEvent) => {
    const current = generation.current;
    setNotice(null);
    try {
      if (action === "open") {
        const destination = await visit(item.url, click ?? {}, section === "pulls" || section === "repository");
        if (destination === "side" && current === generation.current) dialog.current?.close();
      } else {
        await navigator.clipboard.writeText(action === "number" ? "#" + item.number : item.url);
        if (current === generation.current) setNotice("github.copied");
      }
    } catch {
      if (current === generation.current) setNotice(action === "open" ? "github.openError" : "github.copyError");
    }
  };

  useImperativeHandle(entryRef, () => (next: GitHubSection) => {
    if (!busy && !dialog.current?.open && shortcuts?.[next]) void start(null, next);
  });
  const issues = section === "issues";
  const itemDetails = (item: { number: number; head?: string | null }) => source && project && (
    <GitHubItemDetails office={office} source={{ ...source, project }} linked={linked} disabled={busy}
      item={{ number: item.number, kind: issues ? "issue" : "pull" }} head={item.head}
      visit={onVisit && (id => {
        if (!dialog.current?.open || busy || !onVisit(id)) return false;
        dialog.current?.close();
        return true;
      })} />
  );
  const rows = result ? (issues ? filterIssues(result.items, filter) : result.items) : [];
  const { labels, assignees } = issueChoices(result?.items ?? [], filter);
  const panel = (
    <dialog ref={dialog} data-github-dialog="" aria-label={t("github.entry")}
      onCancel={(e) => { if (sending) e.preventDefault(); }}
      onClickCapture={(e) => { if (sending) { e.preventDefault(); e.stopPropagation(); } }}
      onClose={() => {
      if (!dialog.current?.open) { generation.current++; setBusy(false); setResult(null); setDirectory(null); }
    }}
      className="m-auto w-[min(94vw,46rem)] max-h-[90vh] overflow-auto rounded-xl bg-white text-sm text-slate-900 shadow-xl backdrop:bg-black/40">
      <div className="flex max-h-[88vh] min-h-[min(10rem,84vh)] flex-col">
        <header className="grid max-h-[56vh] shrink-0 gap-2 overflow-auto border-b p-4 [overflow-wrap:anywhere]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="min-w-0 text-sm font-bold sm:text-base">{t("github.heading")}</h2>
            <button type="button" className={button + " shrink-0 whitespace-nowrap"} disabled={sending} onClick={() => dialog.current?.close()}>{t("staff.close")}</button>
          </div>
          {repo && source && <>
            <p className="break-all font-mono text-xs"><bdi>{repo}</bdi> · <bdi>{source.branch}</bdi> · {source.head.slice(0, 10)}</p>
            {linked.failed && <p role="alert">{t("github.savedFail")}</p>}
            <TopicLinks office={office} repo={repo} linked={linked}
              visit={(url)=>void act("open",{url,number:Number(url.split("/").at(-1))})}/>
            {pull && <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-pr-link="">
              <b>{t("github.tracked", { n: pull.number })}</b>
              {!same && <bdi>{pull.repo} · {pull.head.slice(0, 10)}</bdi>}
              <span>{t("github.lastState")} · {t(pull.state === "closed" ? "github.prClosed" : `github.${pull.state}`)}</span>
              <button type="button" className="px-1 py-1 font-semibold underline" disabled={busy}
                onClick={() => saveLink(linked)}>{t("github.untrack")}</button>
              <p className="w-full">{t(same ? "github.trackHelp" : "github.sourceOther")}</p>
            </div>}
            <p className="text-xs text-slate-600">{t("github.intro", { branch: project?.searchBranch ?? "" })}</p>
            <div className="flex flex-wrap gap-2">
              {(["pulls", "issues"] as const).map((s) => <button type="button" key={s} disabled={busy} aria-pressed={s === section}
                className={button + " aria-pressed:border-indigo-600 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-800"}
                onClick={() => void start(s)}>{shortcuts && !result && s === section
                  ? t(s === "issues" ? "github.loadIssues" : "github.loadPulls")
                  : t(s === "issues" ? "github.issues" : "github.pulls")}</button>)}
              <button type="button" data-pull-list="" disabled={busy} aria-pressed={section === "repository"}
                className={button + " aria-pressed:border-indigo-600 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-800"}
                onClick={() => void readDirectory()}>{t("pulls.repository")}</button>
            </div>
          </>}
          {loading && <p role="status">{t("github.connection")}</p>}
          {error && <p role="alert" className="text-red-800">{t(error)} {error === "github.origin" && t("github.checkOrigin")}</p>}
          {notice && <p role="status">{t(notice)}</p>}
          {!busy && <SourceGuides/>}
        </header>
        {directory && source && project && section === "repository" && <RepositoryPulls repo={repo} list={directory} busy={busy}
          detail={(item) => <>{itemDetails(item)}<GitHubReview sending={sending} onSending={onSending} key={item.head} item={item} source={source} project={project} onDraft={onDraft} /></>}
          onPage={(more) => void readDirectory(more)} onAct={act} />}
        {source && result && <div className="min-h-0 space-y-3 overflow-auto p-4">
          {issues && <div className="grid gap-2 rounded-lg bg-slate-50 p-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_1fr_1fr]">
              <input type="search" aria-label={t("github.search")} placeholder={t("github.search")} className={field + " col-span-2 sm:col-span-1"}
                value={filter.query} maxLength={150} onChange={(e) => setFilter({ ...filter, query: e.target.value })} />
              <select className={field} aria-label={t("github.state")} value={filter.state}
                onChange={(e) => setFilter({ ...filter, state: e.target.value as IssueFilter["state"] })}>
                {(["open", "closed", "all"] as const).map((s) => <option key={s} value={s}>{t(("github." + s) as OfficeKey)}</option>)}
              </select>
              <select className={field} aria-label={t("github.label")} value={filter.label} onChange={(e) => setFilter({ ...filter, label: e.target.value })}>
                <option value="">{t("github.label")} · {t("github.all")}</option>
                {labels.map((label) => <option value={label} key={label}>{label}</option>)}
              </select>
              <select className={field + " col-span-2 sm:col-span-1"} aria-label={t("github.assignee")} title={filter.assignee ? "@" + filter.assignee : undefined}
                value={filter.assignee === null ? "@none" : filter.assignee ?? ""}
                onChange={(e) => setFilter({ ...filter, assignee: e.target.value === "@none" ? null : e.target.value || undefined })}>
                <option value="">{t("github.assignee")} · {t("github.all")}</option>
                <option value="@none">{t("github.unassigned")}</option>
                {assignees.map((login) => <option value={login} key={login}>@{login}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input className={field + " flex-1"} maxLength={48} aria-label={t("github.saveTitle")} placeholder={t("github.saveTitle")}
                value={name} onChange={(e) => setName(e.target.value)} />
              <button type="button" disabled={!name.trim()} className={button} onClick={() => updateViews(name, filter)}>{t("github.save")}</button>
            </div>
            {views.length > 0 && <div className="flex flex-wrap items-center gap-2 text-xs">
              <span>{t("github.saved")}</span>
              {views.map((v) => <div key={v.name} className="flex max-w-full items-center rounded-md border bg-white">
                <button type="button" className="break-all px-2 py-1 font-semibold text-indigo-700 hover:underline" onClick={() => setFilter(v)}>{v.name}</button>
                <button type="button" aria-label={t("github.remove", { name: v.name })} className="p-2" onClick={() => updateViews(v.name)}><X size={13} /></button>
              </div>)}
            </div>}
          </div>}
          {result.limited && <p className="text-xs">{t(issues ? "github.limitIssues" : "github.limitPulls")}</p>}
          {!rows.length && <p role="status">{t(issues ? "github.noIssues" : "github.noPulls")}</p>}
          {rows.length > 0 && <p className="text-xs text-slate-600">{t("github.draftHint")}</p>}
          {rows.map((item) => <article className="grid min-w-0 gap-2 rounded-lg border p-3" key={item.number}>
            <h3 className="break-words font-semibold"><span className="text-indigo-700">#{item.number}</span> <bdi>{item.title}</bdi></h3>
            <p className="break-all text-xs">{t(("github." + item.state) as OfficeKey)} {item.base && <> · → <bdi>{item.base}</bdi> · {item.head?.slice(0, 10)}</>}
              {item.labels.map((label) => <bdi className="ml-2 inline-block rounded bg-slate-100 px-2 py-1" key={label}>{label}</bdi>)}</p>
            {issues && <p className="break-all text-xs">
              {item.assignees ? (item.assignees.length ? <>{t("github.assignee")} · {item.assignees.map((login) =>
                <bdi key={login} className="mr-1">@{login}</bdi>)}</> : t("github.unassigned")) : t("github.noAssignees")}
            </p>}
            {itemDetails(item)}
            {project && <GitHubReview sending={sending} onSending={onSending} key={item.head} item={item} source={source} project={project} onDraft={onDraft} />}
            {item.head && <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
              <span className={item.conflict ? "font-semibold text-red-800" : "text-slate-700"}>
                {t(item.conflict ? "github.conflict" : item.conflict === false ? "github.noConflict" : "github.unknownConflict")}
              </span>
              {item.review && <span className={item.review === "changesRequested" ? "font-semibold text-amber-800" : "text-slate-700"}>
                {t(("github." + item.review) as OfficeKey)}
              </span>}
            </div>}
            {item.head && item.head !== source.head && <p className="text-xs text-amber-800">{t("github.mismatch")}</p>}
            {!issues && project && !pull && connectPull(office, source, project, item) && <p className="flex flex-wrap items-center gap-2 text-xs">
              <button type="button" className={button} disabled={busy || linked.failed} data-pr-track={item.number}
                onClick={() => {
                  const chosen = connectPull(office, source, project, item);
                  if (chosen) saveLink(linked, chosen);
                }}>{t("github.track")}</button>
              {t("github.follow", { n: item.number })}
            </p>}
            {item.head && item.changes && <ReviewedFiles key={reviewKey(item)} item={item} allowGuide={guide} />}
            {!issues && (item.checks.length ? <details open>
              <summary className="cursor-pointer font-medium">{t("github.checks", { count: item.checks.length })}</summary>
              {item.head === source.head && item.checks.some((c) => c.job && c.state === "failed") &&
                <p className="mt-1 text-xs text-slate-600">{t("github.logHint")}</p>}
              <ul className="mt-1 divide-y">{item.checks.map((c, i) => <li key={i} className="min-w-0 py-2 text-xs">
                <div className="flex justify-between gap-2">
                  <bdi className="break-all">{c.name || "—"}</bdi>
                  <span className={c.state === "failed" ? "font-bold text-red-800" : "text-slate-700"}>{t(("github." + c.state) as OfficeKey)}</span>
                </div>
                {c.state === "failed" && c.job && project && item.head === source.head &&
                  <FailedJob key={c.job.id} source={source} project={project} job={c.job} name={c.name || c.job.id} number={item.number} />}
              </li>)}</ul>
            </details> : <p className="text-xs">{t("github.noChecks")}</p>)}
            <div className="flex flex-wrap gap-2 text-xs">
              <button className={button} type="button" onClick={(event) => void act("open", item, event)}
                onAuxClick={(event) => { if (event.button === 1) void act("open", item, event); }}>{t("github.visit")}</button>
              <button className={button} type="button" onClick={() => void act("number", item)}>{t("github.copyNumber")}</button>
              <button className={button} type="button" onClick={() => void act("link", item)}>{t("github.copyLink")}</button>
              {(issues ? ["issue"] as const : item.head && item.head === source.head
                ? ([writing && "review", writing && "describe", item.conflict && "resolve", item.review === "changesRequested" && "respond",
                    item.checks.some((c) => c.state === "failed") && "fix"] as const) : []).map((kind) => kind &&
                <button key={kind} type="button" className={button + " text-indigo-700"} disabled={busy} onClick={() => void draft(item, kind)}>
                  {t(("github." + kind + "Ask") as OfficeKey)}
                </button>)}
            </div>
          </article>)}
        </div>}
      </div>
    </dialog>
  );
  return <>
    {shortcuts ? <nav aria-label="GitHub" className="grid gap-0.5">
      {(["pulls","issues"] as const).map(s => shortcuts[s] &&
        <button key={s} type="button" data-github-entry={s} aria-haspopup="dialog"
          title={t(s === "pulls" ? "github.pullsEntry" : "github.issuesEntry")}
          className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium [overflow-wrap:anywhere] hover:bg-[var(--color-picked)]"
          onClick={() => void start(null, s)}>
          {s === "pulls" ? <GitPullRequest size={15} className="shrink-0" aria-hidden /> : <CircleDot size={15} className="shrink-0" aria-hidden />}
          {t(s === "pulls" ? "github.pullsShortcut" : "github.issuesShortcut")}
        </button>)}
    </nav> : <button type="button" aria-haspopup="dialog" className="flex w-full items-center justify-center gap-1 rounded-md border px-2 py-2 font-semibold hover:bg-slate-50"
      onClick={() => void start(null)}><GitPullRequest size={14} aria-hidden="true" />{t("github.entry")}</button>}
    {/* 左の一覧が小さい画面で閉じても、開いた確認画面を隠さない。 */}
    {shortcuts ? createPortal(panel, document.body) : panel}
  </>;
}
