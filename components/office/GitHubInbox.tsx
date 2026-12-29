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
type SignIn = { code?: string; opened?: boolean; copied?: boolean; failed?: boolean };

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
  const [reading, setReading] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<OfficeKey | null>(null);
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  /** 一覧ごとに1つだけ頼む。サインインし直したら空にして、前に頼んだ分が届いても使わない。 */
  const flights = useRef(new Map<string, number>());
  const turns = useRef(0);
  /** 最後に確かめた GitHub の持ち主（サインインしていなければ null）と、それを頼んだ順番 */
  const owner = useRef<{ who: string | null; turn: number } | null>(null);
  const attempt = useRef("");
  const desktop = isTauri();
  const place = office.workspace ?? "";
  const nameOf = (v: View) => [v.section, v.closed, place].join("\n");

  async function load(next: View) {
    if (!desktop) return;
    const name = nameOf(next);
    setNotice(null);
    setSignIn((now) => now?.failed ? null : now);
    if (flights.current.has(name)) return;
    const turn = ++turns.current;
    flights.current.set(name, turn);
    setReading([...flights.current.keys()]);
    let inbox: Inbox | undefined;
    let error: string | undefined;
    try {
      inbox = await githubInbox(next.section, next.closed, office.workspace || null, inboxFolders(office, offices));
    } catch (e) { error = e instanceof Error ? e.message : String(e); }
    if (flights.current.get(name) !== turn) return;
    flights.current.delete(name);
    setReading([...flights.current.keys()]);
    const who = inbox ? inbox.viewer : error === "GITHUB_SIGNIN" ? null : undefined;
    const known = owner.current;
    const changed = who !== undefined && known !== null && known.who !== who;
    // 持ち主が替わる前に頼んだ分が、後から届いた。使わない。
    if (changed && turn < known.turn) return;
    if (who !== undefined) owner.current = { who, turn: Math.max(turn, known?.turn ?? 0) };
    const at = Date.now();
    setAnswers((all) => {
      // サインインが切れた・別の人に替わったときは、ほかの種類の側にも、前の人の一覧を残さない。
      const rest: Record<string, Answer> = changed ? {} : all;
      // つながらないだけなら、前に読んだ分を残す。
      return { ...rest, [name]: inbox ? { inbox, at } : { ...rest[name], error } };
    });
  }
  function show(next: View) {
    const before = answers[nameOf(next)];
    setView(next);
    setNotice(null);
    if (!before?.at || before.error || Date.now() - before.at > FRESH) void load(next);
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
  const busy = !!view && reading.includes(nameOf(view));
  const waiting = view !== null && (error === "GITHUB_MISSING" || error === "GITHUB_SIGNIN") && !signIn;
  // GitHub CLI を入れた・別の窓でサインインした人は、戻ってきただけで続きが出る。
  const retry = useRef<() => void>(() => {});
  retry.current = () => { if (view) void load(view); };
  useEffect(() => {
    if (!waiting) return;
    const back = () => retry.current();
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [waiting]);
  // 見ている一覧の答えを捨てたときは、空のままにせず読み直す。
  const lost = view !== null && !answer && !busy;
  useEffect(() => { if (lost) retry.current(); }, [lost]);
  useEffect(() => () => { if (attempt.current) void githubSignInStop(attempt.current).catch(() => {}); }, []);

  async function startSignIn() {
    const id = attempt.current = crypto.randomUUID();
    const mine = () => attempt.current === id;
    setSignIn({});
    try {
      await githubSignIn(id, (code) => { if (mine()) setSignIn({ code }); });
      if (!mine()) return;
      attempt.current = "";
      setSignIn(null);
      flights.current.clear();
      owner.current = null;
      setReading([]);
      setAnswers({});
    } catch (e) {
      if (!mine()) return;
      attempt.current = "";
      const code = e instanceof Error ? e.message : String(e);
      setSignIn(code === "GITHUB_SIGNIN_STOPPED" ? null : { failed: true });
    }
  }
  function stopSignIn() {
    const id = attempt.current;
    attempt.current = "";
    setSignIn(null);
    void githubSignInStop(id).catch(() => {});
  }
  async function openCode(code: string) {
    const copied = await writeClipboardText(code).catch(() => false);
    try {
      await openSystemPage(SIGN_IN_PAGE);
      setSignIn((now) => now?.code === code ? { code, opened: true, copied } : now);
      setNotice(null);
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
  // 会話のリポジトリの分は、その見出しの下で知らせる。
  const unread = inbox?.unread.filter((repo) => repo !== inbox.here) ?? [];
  const again = (label: OfficeKey, Icon: LucideIcon, run: () => void, key?: string) =>
    <button type="button" className="inbox-step" data-inbox-step={key} onClick={run}><Icon size={16} aria-hidden />{t(label)}</button>;

  function step(): ReactNode {
    if (!desktop) return <p>{t("ghList.desktop")}</p>;
    const stop = <button type="button" className="inbox-link" data-inbox-stop="" onClick={stopSignIn}>{t("ghList.stop")}</button>;
    if (signIn?.code) return <>
      <p>{t("ghList.enterCode")}</p>
      <p className="inbox-code" data-inbox-code="">{signIn.code}</p>
      {again(signIn.opened ? "ghList.openAgain" : "ghList.openCode", ExternalLink, () => void openCode(signIn.code!), "code")}
      {signIn.opened && <p role="status">{t(signIn.copied ? "ghList.waiting" : "ghList.waitingTyped")}</p>}
      {stop}
    </>;
    if (signIn && !signIn.failed) return <><p role="status">{t("ghList.preparing")}</p>{stop}</>;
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
    onClose={() => {
      if (dialog.current?.open) return;
      // 番号が出る前に閉じたら、頼むのもやめる。番号が出た後は、ブラウザで続けている人を待つ。
      if (attempt.current && !signIn?.code) stopSignIn();
      setView(null);
      setNotice(null);
    }}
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
            const lost = here && inbox.unread.includes(here);
            if (!list.length && (!here || query.trim())) return null;
            return <section key={group} data-inbox-group={group} aria-label={t(`ghList.${group}`)}>
              <h3><span>{t(`ghList.${group}`)}{here && <bdi>{here}</bdi>}</span>
                {here && !view.closed && <button type="button" className="inbox-link" data-inbox-detail=""
                  onClick={() => { const { section } = view; dialog.current?.close(); onDetail(section); }}>
                  {t(view.section === "pulls" ? "ghList.branch" : "ghList.askIssue")}</button>}</h3>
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
              })}</ul> : lost ? <p className="inbox-note" data-inbox-lost="">{t("ghList.unreadHere", { name: inbox.viewer })}</p>
                : inbox.rows.length > 0 && <p className="inbox-note">{t(view.closed ? "ghList.noneHereClosed" : "ghList.noneHere")}</p>}
            </section>;
          })}
          {!inbox.rows.length && <div className="inbox-state" data-inbox-empty=""><p>{t(inbox.unread.length
            ? view.closed ? "ghList.noneReadClosed" : "ghList.noneRead" : view.closed ? "ghList.noneClosed" : "ghList.none")}</p>
            {!view.closed && <button type="button" className="inbox-step" data-inbox-step="closed"
              onClick={() => show({ ...view, closed: true })}>{t("ghList.showClosed")}</button>}</div>}
          {!!inbox.rows.length && !rows.length && <p className="inbox-state" role="status">{t("ghList.noMatch", { q: query.trim() })}</p>}
          {unread.length > 0 && <p className="inbox-note">{t("ghList.unread")} <bdi>{unread.join(", ")}</bdi></p>}
          <footer>
            <span role="status">{t("ghList.account", { name: inbox.viewer })} · {t("ghList.at", { time: clock.time(answer.at!) })}</span>
            {inbox.more && <span>{t("ghList.more")} <button type="button" className="inbox-link"
              onClick={(e) => void open(inboxPage(view.section, view.closed), e)}>{t("ghList.all")}</button></span>}
          </footer>
        </>}
        {!busy && <div className="inbox-guides"><SourceGuides /></div>}
      </div>
    </div>}
  </dialog>, document.body);
}
