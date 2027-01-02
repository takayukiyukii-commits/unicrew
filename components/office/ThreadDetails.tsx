"use client";

import { useMemo, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, ChevronRight, RefreshCw, SlidersHorizontal, SquareMenu, Monitor, FolderTree, FolderOpen, FolderPlus, SquareTerminal, Play,
  GitBranch, FileDiff, FolderGit2, GitMerge, GitPullRequest, CircleDot, Globe, ExternalLink,
  CalendarClock, MessagesSquare, PanelRight, Activity, Inbox, Gauge, MessageSquareText, Cpu, MemoryStick,
  type LucideIcon } from "lucide-react";
import type { AppSettings } from "@/lib/types";
import { isTauri, resourceSnapshot, revealInFileManager, workspaceStatus } from "@/lib/tauri";
import { loadSettings } from "@/lib/storage";
import { updateSettings } from "@/lib/settings-store";
import { showToast } from "@/lib/toast";
import { profileKey } from "@/lib/web-address";
import { NEW_SERVICE, places } from "@/lib/preview-places";
import { projectRoot, readProjectRaw } from "@/lib/project-preferences";
import { parseRepositories, repositoryListKey } from "@/lib/project-repositories";
import { useOfficeT } from "@/lib/office/i18n";
import { agentTitle } from "@/lib/office/agents";
import { hiddenSideTabs, type SideTab } from "@/lib/office/side-tabs";
import { relatedConversations } from "@/lib/office/side-history";
import { totalTokens } from "@/lib/office/token-budget";
import { codexPlaceFor } from "@/lib/office/codex-place";
import { changeDetail, detailsLayout, type DetailSection } from "@/lib/office/thread-details";
import { allLinks } from "@/lib/office/topic-links";
import { activity, category, storedActivity, listTitle, arrangement, listChange } from "@/lib/office/conversation-list";
import type { GitHubSection } from "@/lib/office/github";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { placeCard } from "@/lib/office/card-place";
import { keepDetailsCard, useDetailsCardClosed } from "@/lib/office/details-card";
import { ago } from "@/lib/office/github-inbox";
import { openInquiries } from "@/lib/office/inquiries";
import { ChatButton } from "./ChatHint";
import type { ChatNavigation } from "./ChatHeader";
import { UsagePopup } from "./UsagePopup";
import { WebLinks } from "./WebLinks";

import { AgentMark } from "./AgentIcon";
import { useClock } from "../TimeFormat";
import { useTranslation } from "@/lib/i18n";
import { useScheduleText } from "../useScheduleText";
import { loadRoutines, nextRunAt, saveRoutines, sameRoutine, ROUTINES_UPDATED, routinesReadable, type Routine } from "@/lib/routines";
import { sameTarget, targetOf } from "@/lib/routine-target";
import { RUN_SAVED } from "@/lib/office/store";

type Props = {
  visit?: (id: string) => boolean;
  office: Office; offices: Office[]; run: OfficeRun; member?: Staff | null; settings: AppSettings;
  navigation?: ChatNavigation; automation?: () => void; openGit: (section: GitHubSection) => void;
  openTab: (button: HTMLButtonElement, tab: SideTab, jump?: "scripts" | "repositories") => void;
};

// T3 Code ThreadDetails の行構成を調整。Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
/** 会話の欄が広く、カードを右に並べておけるか（境目は chat.css の --details-mode）。 */
const beside = (el: Element) => getComputedStyle(el).getPropertyValue("--details-mode").trim() === "inline";
const sidePanel = (area: Element) => area.parentElement?.querySelector<HTMLElement>(":scope > .unicrew-side");

/**
 * 会話の欄が狭いときは押したボタンの下、広いときは専用の余白の中に置く。
 * 位置は画面に出た箱から決め、置いたあとに測り直す（親の作りや拡大で基準がずれても、窓の外へ出さない）。
 */
function settle(card: HTMLElement, button: HTMLElement) {
  const { style } = card;
  const inline = beside(card);
  card.setAttribute("data-floating","");
  const area = card.closest<HTMLElement>(".crew-main") ?? document.documentElement;
  const bounds = area.getBoundingClientRect();
  // 資料の欄は会話の上に浮いて出る。両方を読めるように、カードはその左に並べる。
  const side = inline ? sidePanel(area) : null;
  const edge = side && side.dataset.overlay !== "true" && side.getClientRects().length ? side.getBoundingClientRect().left + 2 : Infinity;
  const at = placeCard(button.getBoundingClientRect(), {
    left: bounds.left, top: bounds.top, bottom: bounds.bottom, right: Math.min(bounds.right, edge),
  }, {
    width: window.innerWidth, height: inline ? Math.min(window.innerHeight, bounds.bottom) : window.innerHeight,
  }, inline);
  style.width = at.width+"px";
  style.maxHeight = at.height+"px";
  style.left = at.left+"px";
  style.top = at.top+"px";
  const seen = card.getBoundingClientRect();
  // CSS の zoom があると座標だけでなくカード自身も拡大される。
  const scale = at.width > 0 && seen.width > 0 ? seen.width / at.width : 1;
  if (Math.abs(scale-1) > 0.002) {
    style.width = at.width / scale+"px";
    style.maxHeight = at.height / scale+"px";
  }
  if (Math.abs(seen.left-at.left)>1 || Math.abs(seen.top-at.top)>1) {
    style.left = at.left+(at.left-seen.left)/scale+"px";
    style.top = at.top+(at.top-seen.top)/scale+"px";
  }
  // 会話の本文は、カード（と資料の欄）の左までに収める。
  if (inline) area.style.setProperty("--details-room", Math.ceil((bounds.right-at.left+10)/scale)+"px");
  else area.style.removeProperty("--details-room");
}

type Status = Awaited<ReturnType<typeof workspaceStatus>>;
/** 会話を移るたびに「確認中」へ戻さないよう、フォルダごとに最後に見た分を起動中だけ覚える。 */
const lastSeen = new Map<string, Status>();
function remember(folder: string, status: Status) {
  lastSeen.delete(folder);
  lastSeen.set(folder, status);
  if (lastSeen.size > 30) lastSeen.delete(lastSeen.keys().next().value!);
}
/** 会話を次々に移る間や、仕事が終わった直後の書き込みの間は、Git を読み始めない。 */
const READ_AFTER = 600;
/** カードは出したままなので、PCの負荷は見えている間だけ、この間隔で測り直す。 */
const LOAD_EVERY = 30_000;

const icons = {
  environment: Monitor, open: FolderTree, scripts: Play, branch: GitBranch, changes: FileDiff,
  repositories: FolderGit2, github: GitPullRequest, servers: Globe, routines: CalendarClock,
  threads: MessagesSquare, tasks: Activity, usage: Gauge, context: MessageSquareText, resources: Cpu,
} satisfies Record<DetailSection, LucideIcon>;

function Row({icon: Icon, children, end, onClick, title, mark, state, entry}: {
  icon?: LucideIcon; children: ReactNode; end?: ReactNode; onClick?: () => void; title?: string; mark?: ReactNode; state?: string;
  entry?: GitHubSection;
}) {
  const body = <>{Icon ? <Icon size={16} aria-hidden /> : mark}
    <span className="details-label">{children}</span>
    <span className="details-end">{end}{onClick && end === undefined && <ChevronRight size={14} aria-hidden />}</span></>;
  return onClick ? <button type="button" className="details-row" title={title} data-github-entry={entry}
    aria-haspopup={entry && "dialog"} onClick={onClick}>{body}</button> :
    <div className="details-row" data-state={state} title={title}>{body}</div>;
}

function Action({icon: Icon, label, click, busy}: {icon: LucideIcon; label: string; click: () => void; busy?: boolean}) {
  return <button className="details-icon" type="button" aria-label={label} title={label} onClick={click} disabled={busy}>
    <Icon size={15} aria-hidden /></button>;
}

function Meter({icon: Icon, label, percent, value}: {icon: LucideIcon; label: string; percent?: number; value: string}) {
  const n = percent === undefined ? undefined : Math.max(0,Math.min(100,percent));
  return <div className="details-meter"><Icon size={16} aria-hidden />{label}
    {n === undefined ? <span/> : <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(n)} aria-valuetext={value} className="details-bar" data-level={n>=90?"full":n>=70?"high":undefined}>
      <i style={{width:n+"%"}}/></span>}
    <span className="details-end">{value}</span></div>;
}

function Load() {
  const { t } = useOfficeT();
  const [value, setValue] = useState<Awaited<ReturnType<typeof resourceSnapshot>>>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  function check() {
    if (lock.current || document.hidden) return;
    lock.current = true;
    setBusy(true);
    setFailed(false);
    void resourceSnapshot().then(result => {
      if (!result) throw Error("MISSING");
      setValue(result);
    }).catch(() => { setValue(undefined); setFailed(true); }).finally(() => {
      lock.current = false;
      setBusy(false);
    });
  }
  useEffect(() => {
    check();
    const timer = window.setInterval(check, LOAD_EVERY);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  const meter = (icon:LucideIcon,label:string,n?:number|null) => {
    const valid = typeof n==="number" && Number.isInteger(n) && n>=0 && n<=100;
    return <Meter icon={icon} label={label} percent={valid?n:undefined} value={valid?n+"%":"—"}/>;
  };
  return <>
    <h3 className="details-head">{t("threadInfo.resources")}
      <Action icon={RefreshCw} label={t("threadInfo.refresh")} click={check} busy={busy}/></h3>
    <div role="status">{failed ? <Row icon={Cpu}>{t("threadInfo.failed")}</Row> : <>
      {meter(Cpu,"CPU",value?.cpu_percent)}{meter(MemoryStick,t("threadInfo.memory"),value?.memory_percent)}
    </>}</div>
  </>;
}

function Schedule({item,open}: {item: Routine; open: () => void}) {
  const {t} = useTranslation();
  const clock = useClock();
  const next = nextRunAt(item);
  const description = useScheduleText()(item) + (next ? " · "+t("routines.nextRun",{when:clock.date(next,"next")}) : "");
  function toggle() {
    const list = loadRoutines();
    const found = list.find(r=>r.id===item.id);
    if (!found || !sameRoutine(item,found) || found.enabled!==item.enabled) return showToast(t("routines.changed"),"error");
    if (!saveRoutines(list.map(r=>r===found ? {...r,enabled:!r.enabled} : r)))
      showToast(t(routinesReadable()?"routines.saveFailed":"routines.unreadable"),"error");
  }
  return <Row icon={CalendarClock} end={<button type="button" role="switch" className="detail-toggle"
    aria-label={item.label} aria-checked={item.enabled} onClick={toggle}
    disabled={item.schedule.type==="once" && item.schedule.lastFiredAt!==undefined}/>}>
    <button type="button" className="details-main" title={description} onClick={open}>{item.label}
      <span className="details-sub">{description}</span></button></Row>;
}

export function ThreadDetails(props: Props) {
  const { t } = useOfficeT();
  const closed = useDetailsCardClosed();
  const [wide, setWide] = useState(false);
  const [popped, setPopped] = useState(false);
  // 広い画面では会話の横に出したままにする。狭い画面では会話に重なるので、押したときだけ出す。
  const opened = wide ? !closed : popped;
  /** 本人が押して開いたときだけ、操作の位置をカードへ移す */
  const pressed = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const label = useId();
  /** 狭い画面のカードを片づける。横に出したままのカードは、ボタンでだけ閉じる。 */
  function close(focus = false) {
    if (wide) return;
    setPopped(false);
    if (focus) trigger.current?.focus({ preventScroll:true });
  }
  function toggle() {
    pressed.current = !opened;
    if (wide) keepDetailsCard(!opened);
    else setPopped(!opened);
  }
  useLayoutEffect(() => {
    const area = trigger.current?.closest(".crew-main");
    if (!area) return;
    const check = () => {
      // 左の一覧を並べる前の広さで決めると、中くらいの窓で一瞬だけ会話に重なって出る。
      if (area.closest("[data-measuring]")) return;
      const next = !!trigger.current && beside(trigger.current);
      setWide(next);
      if (next) setPopped(false);
    };
    check();
    // 幅が変わったその回の描画までに出し入れを終える。
    const watch = new ResizeObserver(() => flushSync(check));
    watch.observe(area);
    return () => watch.disconnect();
  },[]);
  useLayoutEffect(() => {
    const el = card.current, button = trigger.current;
    if (!opened || !el || !button) return;
    const area = el.closest<HTMLElement>(".crew-main");
    const place = () => settle(el,button);
    place();
    const watch = new ResizeObserver(place);
    for (const box of [area,button.parentElement?.parentElement,area && sidePanel(area)]) if (box) watch.observe(box);
    window.addEventListener("resize",place);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize",place);
      area?.style.removeProperty("--details-room");
    };
  },[opened,wide]);
  useEffect(() => {
    if (!opened) return;
    if (pressed.current) card.current?.focus({ preventScroll:true });
    pressed.current = false;
    if (wide) return;
    const away = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element) || target.closest("dialog[open]") || card.current?.contains(target) ||
        trigger.current?.contains(target)) return;
      setPopped(false);
    };
    document.addEventListener("pointerdown",away,true);
    return () => document.removeEventListener("pointerdown",away,true);
  },[opened,wide]);
  return <>
    <ChatButton ref={trigger} label={t("threadInfo.title")} data-toggle-details="" aria-expanded={opened}
      aria-controls={opened ? label : undefined} onClick={toggle}>
      <SquareMenu size={17} aria-hidden />
    </ChatButton>
    {opened && <div id={label} data-thread-details-card="" ref={card} tabIndex={-1} role="region"
      aria-label={t("threadInfo.title")} onKeyDown={e => {
        if (e.key === "Escape" && !e.defaultPrevented && card.current?.contains(e.target as Node)) {
          e.stopPropagation(); e.preventDefault();
          if (wide) trigger.current?.focus({ preventScroll:true });
          else close(true);
        }
      }}>
      <Contents {...props} close={close} trigger={trigger} />
    </div>}
  </>;
}

function Contents({visit, office, offices, run, member, settings, navigation, openTab, openGit, automation, trigger, close}: Props & {
  trigger: React.RefObject<HTMLButtonElement | null>; close: (focus?: boolean) => void;
}) {
  const {t,locale} = useOfficeT();
  const [edit,changeEdit] = useState(false);
  const editor = useRef<HTMLButtonElement>(null);
  function setEdit(value:boolean) {
    changeEdit(value);
    requestAnimationFrame(()=>editor.current?.focus({preventScroll:true}));
  }
  const folder = office.workspace;
  const desktop = isTauri();
  const [snapshot, setSnapshot] = useState(() => folder ? lastSeen.get(folder) : undefined);
  /** checking = まだ1度も読み終えていない／plain = Git で管理していないフォルダ */
  const [state,setState] = useState<"checking" | "read" | "plain" | "failed">("checking");
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const [revision,refresh] = useState(0);
  const pending = useRef({ version: 0 });
  /** 窓をしまっている間に読まなかった分。戻ったときに1回だけ読む。 */
  const missed = useRef(false);
  const layout = detailsLayout(settings.sideTabs?.details);
  const hidden = hiddenSideTabs(settings.sideTabs);
  const runtime = member && run.staff[member.id];
  const context = runtime?.contextSize;
  const working = office.staff.filter(s => run.staff[s.id]?.status === "working");
  const browse = useContext(WebLinks);
  const servers = folder && desktop && profileKey(settings.browserProfile)!=="private"
    ? places(folder,profileKey(settings.browserProfile)).origins : [];
  // 応答が流れる間は、保存したほかの会話や予定を読み直さない。
  const saved = useMemo(()=>({
    revision,
    items: relatedConversations(office,offices).map(({office:item})=>({
      item, state:item===office ? null : storedActivity(item), meta:arrangement(item).value,
    })),
    routines: loadRoutines().filter(r=>r.target && sameTarget(r.target,targetOf(office))),
  }),[office,offices,revision]);
  const related = saved.items.flatMap(({item,state,meta})=>
    state && category(state,meta,settings,Date.now(),item)==="hidden" ? [] :
      [{item,state:state??activity(office,run)}]);
  const routines = saved.routines;
  const root = projectRoot(office);
  const registered = root && parseRepositories(readProjectRaw(repositoryListKey(root)));
  const attached = snapshot?.history?.branch ?? office.worktree?.branch ?? office.localBranch?.current;
  const links = arrangement(office).value;
  const repos = new Set([...(links.links??[]).map(l=>l.repo), ...(links.pull ? [links.pull.repo] : [])].map(repo=>repo.toLowerCase()));
  const subjects = [...repos].flatMap(repo => allLinks(office, links, repo));
  function read(manual=true) {
    if (!folder || (manual && busy) || !desktop) return;
    missed.current = document.hidden;
    if (missed.current) return;
    const request = pending.current;
    const id = ++request.version;
    setBusy(true);
    setFailed(false);
    void workspaceStatus(folder,true).then(status => {
      if (status) remember(folder,status);
      if (request.version === id) { setSnapshot(status); setState("read"); }
    }).catch(error => {
      const plain = String(error).includes("NOT_A_REPO");
      lastSeen.delete(folder);
      if (request.version === id) { setSnapshot(undefined); setState(plain ? "plain" : "failed"); setFailed(manual && !plain); }
    }).finally(() => { if (request.version === id) setBusy(false); });
  }
  useEffect(() => {
    const update = (event: Event) => {
      if (event.type===RUN_SAVED && (event as CustomEvent).detail===office.id) return;
      refresh(v=>v+1);
    };
    const back = () => { if (missed.current) read(false); };
    const request = pending.current;
    const events = [listChange, RUN_SAVED, NEW_SERVICE, ROUTINES_UPDATED, "storage"];
    events.forEach(key=>window.addEventListener(key,update));
    document.addEventListener("visibilitychange",back);
    // 会話を開いた時と、下の「仕事が終わった時」だけ。表示の更新や並べ替えでは Git を読み直さない。
    const timer = window.setTimeout(()=>read(false),READ_AFTER);
    return () => {
      clearTimeout(timer);
      ++request.version;
      events.forEach(key=>window.removeEventListener(key,update));
      document.removeEventListener("visibilitychange",back);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 出したままのカードに、AI が直す前の行数を残さない。
  const running = run.busy || working.length > 0;
  const wasRunning = useRef(running);
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (!ended) return;
    const timer = window.setTimeout(()=>read(false),READ_AFTER);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);
  function save(key?: DetailSection, action?: 1 | -1 | "show") {
    const {sideTabs} = loadSettings();
    const current = detailsLayout(sideTabs?.details);
    const details = key && action ? changeDetail(current,key,action) : undefined;
    if (!updateSettings({sideTabs:{...sideTabs,details}}).ok) showToast(t("usage.saveFailed"),"error");
  }
  function go(tab: SideTab, jump?: "scripts" | "repositories") {
    if (trigger.current) openTab(trigger.current,tab,jump);
    close();
  }
  function open(section: GitHubSection) {
    close(true);
    openGit(section);
  }
  const allowed = (id: GitHubSection) => !(id === "pulls" ? settings.chatHidePulls : settings.chatHideIssues);
  /** 設定や右の欄の側で隠した項目。カードに出さず、項目を選ぶ所でも「出している」ように見せない。 */
  function off(id: DetailSection) {
    switch(id) {
      case "scripts": case "changes": case "repositories": return hidden.has("changes");
      case "github": return !allowed("pulls") && !allowed("issues");
      case "threads": return hidden.has("threads");
      case "tasks": return hidden.has("assignments") && hidden.has("inbox");
      case "usage": case "context": return !!settings.chatHideUsage;
    }
    return false;
  }
  const arrow = <ChevronRight size={14} aria-hidden/>;
  const count = (n:number,wait=false) => n ? <span className="details-badge" data-tone={wait?"wait":undefined}>{n}</span> : t("threadInfo.none");
  const compact = (n:number)=>n>=1000 ? Math.round(n/1000)+"k" : n.toLocaleString();
  const parts = folder?.replace(/[\\/]+$/,"").split(/[\\/]/);
  const files = snapshot?.paths;
  const lines = files?.flatMap(f=>[f.staged_lines,f.working_lines]).filter(v=>v && !v.binary);
  const scheduled = () => { close(); automation?.(); };
  function content(id: DetailSection): ReactNode {
    if (off(id)) return null;
    switch(id) {
      case "environment": return <Row icon={Monitor} end={folder && desktop &&
        <Action icon={FolderOpen} label={t("threadInfo.showFolder")} click={()=>void revealInFileManager(folder).catch(()=>showToast(t("threadInfo.failed"),"error"))}/>}>
        {t("usagePanel.local")}{member && <small> · {agentTitle(member.provider)}</small>}</Row>;
      case "open": return navigation && <>
        <Row icon={folder?FolderTree:FolderPlus} title={folder || undefined}
          onClick={()=>{close();if(folder) navigation.onExplorer(); else navigation.pickFolder();}}>
          {folder ? <><span className="sr-only">{t("threadInfo.explore")} </span>{parts?.at(-1)||folder}
            <small> {parts?.slice(0,-1).join("/")}</small></> : t("threadInfo.folder")}
        </Row>
        {folder && navigation.onTerminal && (!member || member.lead) &&
          <Row icon={SquareTerminal} title={t("side.terminal")} onClick={()=>{close();if(!navigation.below) navigation.onTerminal?.();}}><span aria-hidden>{t("threadInfo.terminal")}</span><span className="sr-only">{t("side.terminal")}</span></Row>}
      </>;
      case "scripts": return folder && desktop &&
        <Row icon={Play} onClick={()=>go("changes","scripts")}>{t("threadInfo.scripts")}</Row>;
      case "branch": return folder && desktop && <>
        <Row icon={GitBranch} title={attached || undefined} end={<Action icon={RefreshCw} label={t("threadInfo.refresh")} click={()=>read()} busy={busy}/>}>
          {attached ? <bdi>{attached}</bdi> :
            <small>{t(state==="checking" ? "threadInfo.checking" : state==="plain" ? "threadInfo.noGit" : "threadInfo.unreported")}</small>}</Row>
        {failed && <p className="details-error" role="alert">{t("threadInfo.gitFailed")}</p>}</>;
      case "changes": return folder && <Row icon={FileDiff} onClick={()=>go("changes")} end={<>
        {!!lines?.length && <span className="details-lines"><span className="add">+{lines.reduce((n,v)=>n+(v?.added??0),0)}</span>
          <span className="del">−{lines.reduce((n,v)=>n+(v?.deleted??0),0)}</span></span>}
        {files?.length===0 && t("threadInfo.none")}{arrow}</>}>
        {t("changes.title")}{!!files?.length && <small> {t(files.length===1?"threadInfo.one":"threadInfo.count",{n:files.length})}{snapshot?.truncated&&"+"}</small>}</Row>;
      case "repositories": return folder && desktop &&
        <Row icon={FolderGit2} onClick={()=>go("changes","repositories")} end={<>
          {registered && (registered.folders?.length??0)>1 && count(registered.folders!.length)}{arrow}</>}>{t("threadInfo.repositories")}</Row>;
      case "github": return <>
        {subjects.map(l => allowed(l.kind==="pull"?"pulls":"issues") &&
          <Row key={l.kind+l.repo+l.number} state={l.kind==="issue" && l.state==="closed"?"merged":l.state} title={l.repo} icon={l.kind==="issue"?CircleDot:l.state==="merged"?GitMerge:GitPullRequest}
            end={t(l.state==="closed"?"threadInfo.closed":`github.${l.state}`)}>
            #{l.number} <small>{l.repo}</small></Row>)}
        {allowed("pulls") && <Row icon={GitPullRequest} entry="pulls" onClick={()=>open("pulls")}>{t("github.pullsShortcut")}</Row>}
        {allowed("issues") && <Row icon={CircleDot} entry="issues" onClick={()=>open("issues")}>{t("github.issuesShortcut")}</Row>}</>;
      case "servers": return servers.length>0 && <>
        <h3 className="details-head">{t("threadInfo.servers")}</h3>
        {servers.map(url=><button type="button" key={url} className="details-row" title={url+" · "+t("threadInfo.serverHelp")}
          onClick={event=>void browse(url,event).then(()=>close()).catch(()=>showToast(t("threadInfo.failed"),"error"))}>
          <Globe size={16} aria-hidden/><span className="details-label">{url.replace(/^https?:\/\//,"")} <small>{t("threadInfo.check")}</small></span>
          <ExternalLink size={15} aria-hidden/></button>)}</>;
      case "routines": return automation && (routines.length ? <>
        <h3 className="details-head">{t("threadInfo.routines")}<Action icon={SlidersHorizontal} label={t("threadInfo.routines")} click={scheduled}/></h3>
        {routines.slice(0,3).map(r=><Schedule key={r.id} item={r} open={scheduled}/>)}</> :
        <Row icon={CalendarClock} onClick={scheduled}>{t("threadInfo.routines")}</Row>);
      case "threads": return related.length>1 ? <>
        <h3 className="details-head">{t("family.title")} · {related.length}
          <Action icon={PanelRight} label={t("family.title")} click={()=>go("threads")}/></h3>
        {related.slice(0,5).map(({item,state})=>{
          const provider=item.staff.find(s=>s.lead)?.provider;
          const status=state.attention??(state.unknown||!state.messageAt?"idle":"done");
          const name=listTitle(item,state)??t("project.new");
          return <Row key={item.id} title={name+" · "+t(`status.${status}`)} end={item===office?t("threadInfo.current"):ago(state.latest,Date.now(),locale)}
            onClick={visit && item!==office ? ()=>{if(visit(item.id))close();} : undefined}
            mark={<span className="details-mark"><AgentMark provider={provider}/>
              <i data-status={status}/><span className="sr-only">{t(`status.${status}`)}</span></span>}>{name}</Row>;
        })}</> : <Row icon={MessagesSquare} onClick={()=>go("threads")}>{t("family.title")}</Row>;
      case "tasks": return <>
        {!hidden.has("assignments") && <Row icon={Activity} onClick={()=>go("assignments")} end={<>{count(working.length)}{arrow}</>}>{t("threadInfo.active")}</Row>}
        {!hidden.has("inbox") && <Row icon={Inbox} onClick={()=>go("inbox")} end={<>{count(openInquiries(run),true)}{arrow}</>}>{t("threadInfo.waiting")}</Row>}</>;
      case "usage": return <UsagePopup office={office} run={run} spent={settings.usageSpent === true} codexInWsl={!!codexPlaceFor("codex",settings.codexWsl)}>
        <Gauge size={16} aria-hidden/><span className="details-label">{t("threadInfo.usage")}</span>
        <span className="details-end">{t("threadInfo.tokens",{n:totalTokens(run.usage).toLocaleString()})}{arrow}</span></UsagePopup>;
      case "context": return <Meter icon={MessageSquareText} label={t("threadInfo.context")}
        percent={context?.limit?context.used/context.limit*100:undefined}
        value={context ? compact(context.used)+(context.limit?" / "+compact(context.limit):"") :
          runtime?.latestInput?t("threadInfo.scope")+" · "+compact(runtime.latestInput):t("threadInfo.unreported")}/>;
      case "resources": return desktop && <Load/>;
    }
  }
  const groups: DetailSection[][] = [["environment","open","scripts"],["branch","changes","repositories","github"],
    ["routines","threads","tasks"],["usage","context"]];
  let previous = -1;
  return <>
    {edit && <div className="thread-detail-title">
      <strong className="mr-auto">{t("threadInfo.options")}</strong>
      <button type="button" data-details-customize="" ref={editor} onClick={()=>setEdit(false)}>{t("threadInfo.done")}</button>
    </div>}
    <div className="thread-details-items" onContextMenu={e => {
      if (e.target instanceof Element && !e.target.closest("button,input,select,textarea,a") && !window.getSelection()?.toString()) {
        e.preventDefault(); setEdit(true);
      }
    }}>
      {layout.order.map((key,i) => {
        const title = t(`threadInfo.${key}`);
        const visible = !layout.hidden.includes(key);
        const Icon = icons[key];
        if (edit) return <div className="flex items-center gap-1" key={key} data-detail-option={key}>
          <label className="flex min-w-0 flex-1 items-center gap-2">
            <input type="checkbox" checked={visible && !off(key)} onChange={()=>save(key,"show")} disabled={off(key) || visible && layout.hidden.length===layout.order.length-1} className="detail-toggle"/><Icon size={15} aria-hidden/>{title}
            {off(key) && <small>{t("threadInfo.off")}</small>}
          </label>
          <button type="button" aria-label={t("threadInfo.up",{name:title})} disabled={!i} onClick={()=>save(key,-1)}><ArrowUp size={14}/></button>
          <button type="button" aria-label={t("threadInfo.down",{name:title})} disabled={i===layout.order.length-1} onClick={()=>save(key,1)}><ArrowDown size={14}/></button>
        </div>;
        const body = visible && content(key);
        if (!body) return null;
        const heading = (key==="threads" && related.length>1) || (key==="routines" && routines.length>0);
        const group = heading ? -1 : groups.findIndex(g=>g.includes(key));
        const joined = group>=0 && previous===group;
        previous = group;
        return <section key={key} aria-label={title} data-thread-detail={key} data-joined={joined || undefined}>{body}</section>;
      })}
    </div>
    <div className="details-foot">
      {edit ? <button type="button" className="details-row" onClick={()=>save()}><RefreshCw size={15} aria-hidden/>{t("threadInfo.reset")}</button> :
        <button type="button" className="details-row" data-details-customize="" ref={editor} onClick={()=>setEdit(true)}>
          <SlidersHorizontal size={15} aria-hidden/>{t("threadInfo.edit")}</button>}
    </div>
  </>;
}
