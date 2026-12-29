"use client";

import { useContext, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type MouseEvent, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { CircleCheck, CircleDot, Download, ExternalLink, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft,
  LogIn, RefreshCw, Search, X, type LucideIcon } from "lucide-react";
import { githubInbox, githubSignIn, githubSignInStop, isTauri, writeClipboardText } from "@/lib/tauri";
import { ago, findInbox, inboxFolders, inboxGroups, inboxPage, type Inbox, type InboxRow } from "@/lib/office/github-inbox";
import type { GitHubSection } from "@/lib/office/github";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import type { Office } from "@/lib/office/types";
import { openSystemPage } from "@/lib/web-view";
import { useClock } from "../TimeFormat";
import { SourceGuides } from "./SourceGuides";
import { WebLinks } from "./WebLinks";

const GET_GH = "https://cli.github.com/";
const SIGN_IN_PAGE = "https://github.com/login/device";
/** 種類や「閉じた物」を行き来するだけのときに、読んだばかりの一覧を読み直さない。 */
const FRESH = 60_000;

const failures: Record<string, OfficeKey> = {
  GITHUB_MISSING: "ghList.missing", GITHUB_SIGNIN: "ghList.signIn", GITHUB_OFFLINE: "ghList.offline", GITHUB_TIMEOUT: "ghList.timeout",
};
const icons = {
  pulls: { open: GitPullRequest, draft: GitPullRequestDraft, merged: GitMerge, closed: GitPullRequestClosed },
  issues: { open: CircleDot, draft: CircleDot, merged: CircleCheck, closed: CircleCheck },
} satisfies Record<GitHubSection, Record<InboxRow["state"], LucideIcon>>;

type View = { section: GitHubSection; closed: boolean };
type Answer = { inbox?: Inbox; at?: number; error?: string };
type SignIn = { code?: string; opened?: boolean; failed?: boolean };

/**
 * 会話の右上のカードで「プルリクエスト」「課題」を押したときの一覧。
 * フォルダを選ばせず、つながっている GitHub から、本人に関わる物と登録したプロジェクトの物を集めて出す。
 * 読んだ物は画面に出すだけで、保存も、ほかへの送信もしない。
 */
export function GitHubInbox({ office, offices, sections, entryRef, onDetail }: {
  office: Office; offices: Office[]; sections: Record<GitHubSection, boolean>;
  entryRef: Ref<(section: GitHubSection) => void>;
  /** 会話のリポジトリの、ブランチの検査・レビュー・AI への依頼まで扱う画面 */
  onDetail: (section: GitHubSection) => void;
}) {
  const { t, locale } = useOfficeT();
  const clock = useClock();
  const visit = useContext(WebLinks);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [view, setView] = useState<View | null>(null);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [reading, setReading] = useState("");
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<OfficeKey | null>(null);
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  const turn = useRef(0);
  const attempt = useRef("");
  const desktop = isTauri();
  const place = office.workspace ?? "";
  const nameOf = (v: View) => [v.section, v.closed, place].join("\n");

  async function load(next: View) {
    if (!desktop) return;
    const current = ++turn.current;
    const name = nameOf(next);
    setReading(name);
    setNotice(null);
    let answer: (before?: Answer) => Answer;
    try {
      const inbox = await githubInbox(next.section, next.closed, office.workspace || null, inboxFolders(office, offices));
      const at = Date.now();
      answer = () => ({ inbox, at });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      // つながらないだけなら、前に読んだ分を残す。サインインが切れたときは、だれの一覧か分からない物を出さない。
      answer = (before) => ({ ...(error === "GITHUB_SIGNIN" ? {} : before), error });
    }
    setAnswers((all) => ({ ...all, [name]: answer(all[name]) }));
    if (current === turn.current) setReading("");
  }
  function show(next: View) {
    const before = answers[nameOf(next)];
    setView(next);
    setNotice(null);
    if (!before?.at || before.error || Date.now() - before.at > FRESH) void load(next);
    else { ++turn.current; setReading(""); }
  }
  useImperativeHandle(entryRef, () => (section: GitHubSection) => {
    if (dialog.current?.open || !sections[section]) return;
    const next = { section, closed: false };
    setQuery("");
    setView(next);
    dialog.current?.showModal();
    void load(next);
  });

  const answer = view ? answers[nameOf(view)] : undefined;
  const error = answer?.error;
  const waiting = view !== null && (error === "GITHUB_MISSING" || error === "GITHUB_SIGNIN") && !signIn;
  // GitHub CLI を入れた・別の窓でサインインした人は、戻ってきただけで続きが出る。
  const retry = useRef<() => void>(() => {});
  retry.current = () => { if (view && !reading) void load(view); };
  useEffect(() => {
    if (!waiting) return;
    const back = () => retry.current();
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [waiting]);
  useEffect(() => () => { if (attempt.current) void githubSignInStop().catch(() => {}); }, []);

  async function startSignIn() {
    const id = attempt.current = crypto.randomUUID();
    const mine = () => attempt.current === id;
    setSignIn({});
    try {
      await githubSignIn(id, (code) => { if (mine()) setSignIn({ code }); });
      if (!mine()) return;
      attempt.current = "";
      setSignIn(null);
      setAnswers({});
      retryAfterSignIn.current();
    } catch (e) {
      if (!mine()) return;
      attempt.current = "";
      const code = e instanceof Error ? e.message : String(e);
      setSignIn(code === "GITHUB_SIGNIN_STOPPED" ? null : { failed: true });
    }
  }
  const retryAfterSignIn = useRef<() => void>(() => {});
  retryAfterSignIn.current = () => { if (view) void load(view); };
  function stopSignIn() {
    attempt.current = "";
    setSignIn(null);
    void githubSignInStop().catch(() => {});
  }
  async function openCode(code: string) {
    const copied = await writeClipboardText(code).catch(() => false);
    try {
      await openSystemPage(SIGN_IN_PAGE);
      setSignIn((now) => now?.code === code ? { code, opened: true } : now);
      setNotice(copied ? null : "github.copyError");
    } catch { setNotice("ghList.openError"); }
  }
  async function open(url: string, event: MouseEvent) {
    setNotice(null);
    try {
      // 右の欄に開いたときは、読めるように一覧を閉じる。
      if (await visit(url, event) === "side") dialog.current?.close();
    } catch { setNotice("ghList.openError"); }
  }

  const inbox = answer?.inbox;
  const rows = useMemo(() => findInbox(inbox?.rows ?? [], query), [inbox, query]);
  const busy = !!view && reading === nameOf(view);
  const again = (label: OfficeKey, Icon: LucideIcon, run: () => void, key?: string) =>
    <button type="button" className="inbox-step" data-inbox-step={key} onClick={run}><Icon size={16} aria-hidden />{t(label)}</button>;

  function step(): ReactNode {
    if (!desktop) return <p>{t("ghList.desktop")}</p>;
    if (signIn?.code) return <>
      <p>{t("ghList.enterCode")}</p>
      <p className="inbox-code" data-inbox-code="">{signIn.code}</p>
      {again(signIn.opened ? "ghList.openAgain" : "ghList.openCode", ExternalLink, () => void openCode(signIn.code!), "code")}
      {signIn.opened && <p role="status">{t("ghList.waiting")}</p>}
      <button type="button" className="inbox-link" onClick={stopSignIn}>{t("ghList.stop")}</button>
    </>;
    if (signIn && !signIn.failed) return <p role="status">{t("ghList.preparing")}</p>;
    if (!error) return null;
    return <>
      <p role="alert">{t(signIn?.failed ? "ghList.signInFailed" : failures[error] ?? "ghList.failed")}</p>
      {error === "GITHUB_MISSING" ? again("ghList.getGh", Download, () => void openSystemPage(GET_GH).catch(() => setNotice("ghList.openError")), "missing")
        : error === "GITHUB_SIGNIN" ? again("ghList.signInButton", LogIn, () => void startSignIn(), "signin")
        : again("ghList.refresh", RefreshCw, () => { if (view) void load(view); }, "retry")}
    </>;
  }
  const blocked = view && !inbox && (busy && !signIn ? null : step());

  return createPortal(<dialog ref={dialog} data-github-inbox="" aria-labelledby={title}
    onClose={() => { if (!dialog.current?.open) { ++turn.current; setReading(""); setView(null); setNotice(null); } }}
    onKeyDown={(e) => e.stopPropagation()}
    onClick={(e) => { e.stopPropagation(); if (e.target === dialog.current) dialog.current.close(); }}>
    {view && <div className="inbox">
      <header>
        <h2 id={title} className="sr-only">{t("ghList.title")}</h2>
        <div className="inbox-tabs" role="group" aria-label={t("ghList.title")}>
          {(["pulls", "issues"] as const).map((section) => {
            const Icon = icons[section].open;
            return sections[section] && <button type="button" key={section} data-inbox-section={section} aria-pressed={view.section === section}
              onClick={() => show({ ...view, section })}><Icon size={15} aria-hidden />
              {t(section === "pulls" ? "github.pullsShortcut" : "github.issuesShortcut")}</button>;
          })}
        </div>
        <button type="button" className="inbox-icon" aria-label={t("ghList.refresh")} title={t("ghList.refresh")} data-inbox-refresh=""
          disabled={busy || !desktop} onClick={() => void load(view)}><RefreshCw size={16} aria-hidden data-turning={busy || undefined} /></button>
        <button type="button" className="inbox-icon" aria-label={t("staff.close")} title={t("staff.close")}
          onClick={() => dialog.current?.close()}><X size={17} aria-hidden /></button>
      </header>
      {/* 次にすることが1つだけのとき（サインインなど）は、まだ使えない絞り込みを出さない。 */}
      {!blocked && <div className="inbox-filter">
        <div className="inbox-tabs" role="group" aria-label={t("github.state")}>
          {[false, true].map((closed) => <button type="button" key={String(closed)} data-inbox-closed={closed} aria-pressed={view.closed === closed}
            onClick={() => show({ ...view, closed })}>{t(closed ? "ghList.closed" : "ghList.open")}</button>)}
        </div>
        <label><Search size={14} aria-hidden /><input type="search" value={query} maxLength={160} aria-label={t("ghList.search")}
          placeholder={t("ghList.search")} onChange={(e) => setQuery(e.target.value)} /></label>
      </div>}
      <div className="inbox-body" aria-busy={busy}>
        {notice && <p role="alert" className="inbox-note">{t(notice)}</p>}
        {!inbox && busy && !signIn && <p role="status" className="inbox-state">{t("ghList.loading")}</p>}
        {blocked && <div className="inbox-state">{blocked}</div>}
        {inbox && <>
          {error && <div className="inbox-note" role="alert">{t(failures[error] ?? "ghList.failed")} {t("ghList.old")}</div>}
          {inboxGroups.map((group) => {
            const list = rows.filter((row) => row.group === group);
            const here = group === "here" && inbox.here;
            if (!list.length && (!here || query.trim())) return null;
            return <section key={group} data-inbox-group={group} aria-label={t(`ghList.${group}`)}>
              <h3><span>{t(`ghList.${group}`)}{here && <bdi>{here}</bdi>}</span>
                {here && <button type="button" className="inbox-link" data-inbox-detail=""
                  onClick={() => { const { section } = view; dialog.current?.close(); onDetail(section); }}>{t("ghList.detail")}</button>}</h3>
              {list.length ? <ul>{list.map((row) => {
                const Icon = icons[view.section][row.state];
                const state = t(row.state === "closed" && view.section === "pulls" ? "github.prClosed" : `github.${row.state}`);
                return <li key={row.url}><button type="button" data-inbox-row={row.repo + "#" + row.number} title={row.title}
                  onClick={(e) => void open(row.url, e)} onAuxClick={(e) => { if (e.button === 1) void open(row.url, e); }}>
                  <Icon size={16} aria-hidden data-state={view.section === "issues" && row.state === "closed" ? "merged" : row.state} />
                  <span className="inbox-main"><bdi className="inbox-name">{row.title}</bdi>
                    <small><bdi>{row.repo}</bdi> #{row.number}{row.author && <> · <bdi>{row.author}</bdi></>} · {ago(Date.parse(row.updated), answer.at!, locale)}</small></span>
                  <span className="inbox-end">{row.state === "open" ? <span className="sr-only">{state}</span> : state}</span>
                </button></li>;
              })}</ul> : inbox.rows.length > 0 && <p className="inbox-note">{t(view.closed ? "ghList.noneHereClosed" : "ghList.noneHere")}</p>}
            </section>;
          })}
          {!inbox.rows.length && <div className="inbox-state" data-inbox-empty=""><p>{t(view.closed ? "ghList.noneClosed" : "ghList.none")}</p>
            {!view.closed && <button type="button" className="inbox-step" data-inbox-step="closed"
              onClick={() => show({ ...view, closed: true })}>{t("ghList.showClosed")}</button>}</div>}
          {!!inbox.rows.length && !rows.length && <p className="inbox-state" role="status">{t("ghList.noMatch", { q: query.trim() })}</p>}
          {inbox.unread.length > 0 && <p className="inbox-note">{t("ghList.unread")} <bdi>{inbox.unread.join(", ")}</bdi></p>}
          <footer>
            <span role="status">{t("ghList.account", { name: inbox.viewer })} · {t("ghList.at", { time: clock.time(answer.at!) })}</span>
            {inbox.more && <span>{t("ghList.more")} <button type="button" className="inbox-link"
              onClick={(e) => void open(inboxPage(view.section), e)}>{t("ghList.all")}</button></span>}
          </footer>
        </>}
        {!busy && <div className="inbox-guides"><SourceGuides /></div>}
      </div>
    </div>}
  </dialog>, document.body);
}
