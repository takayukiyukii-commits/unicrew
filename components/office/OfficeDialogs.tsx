"use client";

import { askUser } from "@/lib/ask-user";
import { totalTokens } from "@/lib/office/token-budget";

/**
 * AIオフィスの設定まわり：社員の設定（机を押すと開く）・会社の設定・最初の会社づくり。
 * ここで直したものは全部その場で保存される。「仕事のやり方」は次の仕事から使われる。
 */
import { AgentIcon } from "./AgentIcon";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { RecentWorkspaces } from "../RecentWorkspaces";
import { ProjectHistory } from "./ProjectHistory";
import { FolderOpen, Plus, Trash2, X } from "lucide-react";
import { useOfficeT } from "@/lib/office/i18n";
import { folderName, listProjects, projectAt, projectTitle } from "@/lib/office/project-list";
import { projectLabel } from "@/lib/project-label";
import { createProjectFolder, planProjectFolder } from "@/lib/project-folder";
import { subscribePreferences } from "@/lib/project-preferences";
import { catalogRaw } from "@/lib/project-catalog";
import { agentName, agentTitle, knownAgent, numberAgents } from "@/lib/office/agents";
import { canSeparate, folderProject, type Project } from "@/lib/office/projects";
import { validTitle } from "@/lib/office/thread-title";
import { closedProjects, PROJECTS_KEY } from "@/lib/office/store";
import { newDepartment, newStaff } from "@/lib/office/templates";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { ProviderSelect } from "./ProviderSelect";
import { RepositoryStart } from "./RepositoryStart";
import { loadLastWorkspace, saveLastWorkspace } from "@/lib/storage";
import { isTauri, pickWorkspace, recentWorkspaceAvailable, workspaceMissing } from "@/lib/tauri";
import { showToast } from "@/lib/toast";
import { useTranslation } from "@/lib/i18n";
import { initialAgent, newConversation, startSelection, startSnapshot, type StartAgent, type StartSnapshot } from "@/lib/office/new-chat";
import { isModelProvider, namedProvider, modelLabel, setStaffChoice, staffChoice } from "@/lib/office/model-options";
import { ModelPicker } from "./ModelPicker";
import { useModelCatalog } from "./useModelCatalog";
import { useStartAgent } from "./useStartAgent";
import type { Provider } from "@/lib/types";


const field = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-indigo-500";
const label = "mb-1 block text-[12px] font-bold text-slate-600";

/* ───────── 社員の設定 ───────── */

export function StaffPanel({
  office,
  run,
  staff,
  onReload,
  onSave,
  onDelete,
  onClose,
}: {
  office: Office;
  run: OfficeRun;
  staff: Staff;
  onReload: () => void;
  onSave: (next: Staff) => boolean | undefined;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const { t, names } = useOfficeT();
  const { t: tr } = useTranslation();
  const roleName = staff.lead ? names.lead : names.member;
  const [draft, setDraft] = useState<Staff>(staff);
  const selectedModel = staffChoice(draft);
  const modelCatalog = useModelCatalog(draft.provider, selectedModel, false, false, true, draft.cliProfile);
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => { setDraft(staff); setSaveFailed(false); }, [staff]);
  const rt = run.staff[staff.id];
  const dirty = JSON.stringify(draft) !== JSON.stringify(staff);
  const set = (patch: Partial<Staff>) => setDraft((d) => ({ ...d, ...patch }));
  const busy = !canSeparate(run);
  const preview = numberAgents({ ...office, staff: office.staff.map((m) => m.id === staff.id ? draft : m) });
  const name = agentName(preview, preview.staff.find((s) => s.id === staff.id), t("staff.unset"));

  return (
    <aside className="pointer-events-auto absolute bottom-3 right-3 top-3 z-40 flex w-[400px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 office-shadow-modal" aria-label={[t("staff.title"), roleName].filter(Boolean).join(" · ")}>
      <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-extrabold"><AgentIcon provider={draft.provider} size={20} />{name}</div>
          {roleName && <bdi className="block text-xs text-slate-600 [overflow-wrap:anywhere]">{roleName}</bdi>}
        </div>
        <button type="button" onClick={onClose} title={t("staff.close")} aria-label={t("staff.close")} className="rounded-full p-1.5 text-slate-500 hover:bg-slate-100">
          <X size={18} />
        </button>
      </header>

      <div className="unipilot-scroll flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <div className="rounded-xl bg-slate-50 p-3 text-[12.5px]">
          <div className="font-bold text-slate-600">{t("staff.now")}</div>
          <div className="mt-0.5">{rt?.bubble ?? rt?.task ?? t("staff.nothing")}</div>
          <div className="mt-2 font-bold text-slate-600">{t("staff.thisJob")}</div>
          <div className="mt-0.5 text-slate-600">
            {t("staff.turns", { n: rt?.turns ?? 0 })}・{t("staff.tokens", { n: (rt ? totalTokens(rt) : 0).toLocaleString() })}
          </div>
          {busy ? <div className="mt-2 text-amber-700">{t("staff.busyNote")}</div> : null}
        </div>

        {draft.lead ? (
          <div className="rounded-lg bg-indigo-50 px-3 py-2 text-[12.5px] font-bold text-indigo-700">{t("staff.lead")}</div>
        ) : (
          <label className="block">
            <span className={label}>{t("staff.dept")}</span>
            <select value={draft.deptId ?? ""} onChange={(e) => set({ deptId: e.target.value || null })} className={field}>
              <option value="">{t("staff.noDept")}</option>
              {office.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="grid grid-cols-2 gap-3">
          <label>
            <span className={label}>{t("staff.ai")}</span>
            <ProviderSelect value={draft.provider} onChange={(p) => set({ provider: p, cliProfile: p === staff.provider ? staff.cliProfile : undefined, modelChoice: p === staff.provider ? staff.modelChoice : undefined, model: staff.model })} />
          </label>
          {(isModelProvider(draft.provider) || namedProvider(draft.provider)) && (
            <div className="min-w-0">
              <span className={label}>{t("staff.model")}</span>
              <ModelPicker office={preview} staff={preview.staff.find((s) => s.id === draft.id) ?? draft}
                normal={staffChoice(staff)} value={selectedModel} catalog={modelCatalog} disabled={busy}
                onSelect={(value) => setDraft(setStaffChoice(draft, value))} />
            </div>
          )}
        </div>
        <p className="-mt-2 text-[12px] leading-relaxed text-slate-500">{t("staff.aiHint")}</p>

        <label className="block">
          <span className={label}>{t("staff.manual")}</span>
          <textarea value={draft.manual} onChange={(e) => set({ manual: e.target.value.slice(0, 8000) })} placeholder={t("staff.manualPlaceholder")} rows={9} className={`${field} resize-y leading-relaxed`} />
        </label>
        {isTauri() && knownAgent(staff.provider) && (
          <button type="button" disabled={busy || dirty} onClick={onReload}
            className="max-w-full rounded-lg border border-slate-200 px-3 py-2 text-sm [overflow-wrap:anywhere] hover:bg-slate-50 disabled:opacity-50">
            {tr("reload.action")}
          </button>
        )}
      </div>

      {saveFailed && <p role="alert" className="px-4 py-2 text-xs text-red-700">{t("staff.keep")}</p>}
      <footer className="flex items-center gap-2 border-t border-slate-200 px-4 py-3">
        <button
          type="button"
          disabled={busy || !dirty || !knownAgent(draft.provider) || ((isModelProvider(draft.provider) || namedProvider(draft.provider)) && draft.modelChoice !== staff.modelChoice && !modelCatalog.ready)}
          onClick={async () => {
            if (staff.cliProfile !== draft.cliProfile && !await askUser(t("model.changeProvider", {
              name:office.name, agent:agentName(office,staff), next:agentTitle(draft.provider) + " · " + t("profile.default"),
            }) + "\n" + t("profile.switch"))) return;
            if (!onSave(draft)) { setSaveFailed(true); return; }
            setSaveFailed(false);
            showToast(t("staff.saved"));
          }}
          className="rounded-full bg-indigo-500 px-5 py-2 text-[13px] font-bold text-white shadow disabled:opacity-40"
        >
          {t("staff.save")}
        </button>
        <span className="flex-1" />
        <button
          type="button"
          disabled={staff.lead || busy}
          title={staff.lead ? t("staff.cantDeleteLead") : undefined}
          onClick={async () => {
            if (await askUser(t("staff.deleteConfirm", { name: agentName(office, staff) }))) onDelete(staff.id);
          }}
          className="flex items-center gap-1.5 rounded-full px-3 py-2 text-[12.5px] font-bold text-slate-500 hover:bg-slate-100 disabled:opacity-40"
        >
          <Trash2 size={14} aria-hidden="true" />
          {t("staff.delete")}
        </button>
      </footer>
    </aside>
  );
}

/* ───────── 会社の設定 ───────── */

export function CompanyPanel({
  office,
  onTitle,
  canMove,
  onChange,
  onOpenAutomation,
  onAddStaff,
  onDeleteOffice,
  onRelease,
  onNewOffice,
  onClose,
}: {
  office: Office;
  canMove: boolean;
  onTitle?: () => void;
  onChange: (next: Office) => void;
  onOpenAutomation?: () => void;
  onAddStaff: (deptId: string | null) => void;
  onDeleteOffice: () => void;
  onRelease?: () => void;
  onNewOffice: () => void;
  onClose: () => void;
}) {
  const { t } = useOfficeT();
  const { t: tr } = useTranslation();
  const latest = useRef(office);
  latest.current = office;
  const patch = (p: Partial<Office>) => onChange({ ...office, ...p, updatedAt: Date.now() });
  return (
    <aside className="pointer-events-auto absolute bottom-3 right-3 top-3 z-40 flex w-[400px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 office-shadow-modal" aria-label={t("company.title")}>
      <header className="flex items-center border-b border-slate-200 px-4 py-3">
        <h2 className="flex-1 text-[15px] font-extrabold">{t("company.title")}</h2>
        <button type="button" onClick={onClose} aria-label={t("staff.close")} className="rounded-full p-1.5 text-slate-500 hover:bg-slate-100">
          <X size={18} />
        </button>
      </header>
      <div className="unipilot-scroll flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <label className="block">
          <span className={label}>{t("company.name")}</span>
          <input value={office.name} onChange={(e) => patch({ name: e.target.value.slice(0, 40) })} className={field} />
        </label>
        <button type="button" data-regenerate-title disabled={!onTitle} onClick={onTitle}
          className="block rounded-md text-xs font-medium underline underline-offset-4 disabled:opacity-50">{tr("title.regenerate")}</button>
        <label className="block">
          <span className={label}>{t("company.tagline")}</span>
          <input value={office.tagline} onChange={(e) => patch({ tagline: e.target.value.slice(0, 40) })} className={field} />
        </label>
        <div>
          <span className={label}>{t("company.workspace")}</span>
          {!canMove && <p className="text-xs text-amber-800">{t("split.noMove")}</p>}
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap rounded-lg bg-slate-100 px-3 py-2 text-[12.5px] text-slate-700" title={office.workspace ?? ""}>
              {office.workspace ?? t("company.workspaceNone")}
            </div>
            <button
              type="button"
              disabled={!!office.worktree || !canMove}
              onClick={async () => {
                if (office.worktree || !canMove) return;
                const p = await pickWorkspace({ defaultPath: office.workspace ?? loadLastWorkspace() });
                if (p) {
                  patch({ workspace: p });
                }
              }}
              className="flex shrink-0 items-center gap-1.5 rounded-full border border-slate-300 px-3 py-1.5 text-[12.5px] font-bold text-slate-700 hover:bg-slate-50"
            >
              <FolderOpen size={14} aria-hidden="true" />
              {t("company.change")}
            </button>
          </div>
          {office.parkedWorktree && onRelease && <button type="button" disabled={!canMove}
            className="mt-2 text-xs underline disabled:opacity-50" onClick={async () => {
              if (await askUser(t("company.releaseConfirm", { folder: office.parkedWorktree!.root }))) onRelease();
            }}>{t("company.release")}</button>}
        </div>
        {onOpenAutomation && <button type="button" className="block text-[13px] text-indigo-700 underline" onClick={onOpenAutomation}>
          {t("auto.openSettings")}
        </button>}
        <div>
          <span className={label}>{t("company.depts")}</span>
          <ul className="space-y-2">
            {office.departments.map((d) => (
              <li key={d.id} className="flex items-center gap-2">
                <input type="color" value={d.color} aria-label={d.name} onChange={(e) => patch({ departments: office.departments.map((x) => (x.id === d.id ? { ...x, color: e.target.value } : x)) })} className="h-8 w-9 shrink-0 cursor-pointer rounded border border-slate-300 bg-white p-0.5" />
                <input value={d.name} onChange={(e) => patch({ departments: office.departments.map((x) => (x.id === d.id ? { ...x, name: e.target.value.slice(0, 16) } : x)) })} className={field} />
                <button type="button" onClick={() => onAddStaff(d.id)} title={t("company.addStaff")} aria-label={`${d.name} ${t("company.addStaff")}`} className="shrink-0 rounded-full border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-50">
                  <Plus size={15} />
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!await askUser(t("company.removeDeptConfirm", { name: d.name }))) return;
                    // 答えを待つ間に変わった内容を、古い値で上書きしない。
                    const now = latest.current;
                    if (now.id !== office.id) return;
                    onChange({ ...now, departments: now.departments.filter((x) => x.id !== d.id), staff: now.staff.map((s) => (s.deptId === d.id ? { ...s, deptId: null } : s)), updatedAt: Date.now() });
                  }}
                  title={t("company.removeDept")}
                  aria-label={`${d.name} ${t("company.removeDept")}`}
                  className="shrink-0 rounded-full p-1.5 text-slate-400 hover:bg-slate-100"
                >
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button type="button" onClick={() => patch({ departments: [...office.departments, newDepartment(office)] })} className="flex items-center gap-1.5 rounded-full border border-slate-300 px-3.5 py-1.5 text-[12.5px] font-bold text-slate-700 hover:bg-slate-50">
              <Plus size={14} aria-hidden="true" />
              {t("company.addDept")}
            </button>
            <button type="button" onClick={() => onAddStaff(null)} className="flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-[12.5px] font-bold text-slate-700">
              <Plus size={14} aria-hidden="true" />
              {t("company.addStaff")}
            </button>
          </div>
        </div>
        <button type="button" onClick={onNewOffice} className="flex items-center gap-1.5 rounded-full border border-slate-300 px-3.5 py-1.5 text-[12.5px] font-bold text-slate-700 hover:bg-slate-50">
          <Plus size={14} aria-hidden="true" />
          {t("list.new")}
        </button>
      </div>
      <footer className="flex items-center gap-2 border-t border-slate-200 px-4 py-3">
        <button type="button" onClick={onClose} className="rounded-full bg-indigo-500 px-5 py-2 text-[13px] font-bold text-white shadow">
          {t("company.done")}
        </button>
        <span className="flex-1" />
        <button
          type="button"
          onClick={async () => {
            if (await askUser(t("company.deleteConfirm", { name: office.name }))) onDeleteOffice();
          }}
          className="flex items-center gap-1.5 rounded-full px-3 py-2 text-[12.5px] font-bold text-slate-500 hover:bg-slate-100"
        >
          <Trash2 size={14} aria-hidden="true" />
          {t("company.delete")}
        </button>
      </footer>
    </aside>
  );
}

/* ───────── 最初の会社づくり ───────── */

export function ClosedProjects({ restore }: { restore: (project: Project) => boolean }) {
  const { t } = useOfficeT();
  const [list, setList] = useState(closedProjects);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const refresh = (e: StorageEvent) => {
      if (!e.key || e.key === PROJECTS_KEY) setList(closedProjects());
    };
    const changed = () => setList(closedProjects());
    window.addEventListener("storage", refresh);
    window.addEventListener("unicrew:roster", changed);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("unicrew:roster", changed);
    };
  }, []);
  if (!list?.length) return null;
  return <details className="my-3 text-sm [overflow-wrap:anywhere]">
    <summary className="cursor-pointer font-semibold">{t("projectOffer.restoreList")}</summary>
    {list.map((project) => <div className="my-2 flex flex-wrap items-center gap-3" key={project.conversations[0].id}>
      <div className="min-w-0 flex-1">
        {projectLabel(project.workspace) && <bdi className="block font-semibold">{projectLabel(project.workspace)}</bdi>}
        <bdi className="block select-text">{project.workspace}</bdi>
        <span className="text-xs">{t("projectOffer.count", { n: project.conversations.length })} · <bdi>{project.conversations[0].name}</bdi></span>
      </div>
      <button type="button" className="shrink-0 underline" onClick={() => {
        if (!restore(project)) { setFailed(true); setList(closedProjects()); }
      }}>{t("projectOffer.restore")}</button>
    </div>)}
    {failed && <p role="alert">{t("projectOffer.stale")}</p>}
  </details>;
}

const noOffices: Office[] = [];

export function OfficeSetup({ firstProvider, canCancel, offices = noOffices, onCreate, onCancel, restore, folder, topic, covered, onPrepareAi, onFreeAi }: {
  restore?: (project: Project) => boolean; canCancel: boolean; folder?: string; topic?: string; offices?: Office[];
  /** projectName は、新しいプロジェクトに付けた名前（付けなければフォルダ名で表示する） */
  onCreate: (office: Office, projectName?: string) => void; onCancel: () => void;
  /** 設定などの窓が上に重なっているか、ほかの画面を見ている。戻ったら、使えなかった AI だけ調べ直す。 */
  firstProvider?: Provider;
  covered?: boolean; onPrepareAi?: (provider?: Provider) => void; onFreeAi?: () => void;
}) {
  const { t, names } = useOfficeT();
  const [name, setName] = useState("");
  const { t: tr } = useTranslation();
  const [chosen, setSnapshot] = useState(() => startSnapshot(folder ?? (isTauri() ? null : "C:/demo-workspace")));
  const [picked, select] = useState<StartAgent>();
  // 初回案内で本人が選んだものだけ、この会話の作成欄に反映する。
  useEffect(() => {
    if (firstProvider && knownAgent(firstProvider)) select(initialAgent(firstProvider));
  }, [firstProvider]);
  const [ask, setAsk] = useState(false);
  const [changed, setChanged] = useState(false);
  // 端末から渡されたフォルダは、作る直前にもう一度あるか確かめる（最近の作業場所と同じ扱い）。
  // 候補から選んだ物は候補と同じ決まりで、プロジェクトなどの場所は「無くなった」と言い切れるときだけ止める。
  // つないだドライブやリンクの先は、候補には出さなくても作業場所には使える。
  const [unchecked, setUnchecked] = useState<"" | "place" | "recent">(folder ? "place" : "");
  const [checking, setChecking] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [missingFolder, setMissingFolder] = useState(false);
  const lookup = useRef(0);
  useEffect(() => () => { lookup.current++; }, []);
  const workspace = chosen.folder;
  useSyncExternalStore(subscribePreferences, catalogRaw, () => null);
  const projects = listProjects(offices, closedProjects());
  // どのプロジェクトに入るかはフォルダで決まる。同じフォルダを二重に登録しない。
  const known = projectAt(projects, workspace);
  const [joined, setJoined] = useState(false);
  const title = name.trim();
  const badName = !known && !!title && !validTitle(title);
  // 一覧から外したプロジェクトの場所で始めると、前の会話は外れたまま、新しい名前で並ぶ。
  const removed = known || !workspace ? undefined :
    closedProjects()?.find((p) => p.workspace && folderProject(p.workspace) === folderProject(workspace));
  // フォルダを選ばなければ、名前から新しいフォルダを作る。作る場所は先に見せる。
  const [plan, setPlan] = useState<{ name: string; snapshot: StartSnapshot }>();
  const [tries, setTries] = useState(0);
  const [planFailed, setPlanFailed] = useState(false);
  useEffect(() => {
    if (workspace || !title || badName || !isTauri()) return;
    let alive = true;
    const timer = setTimeout(() => {
      planProjectFolder(title).then((path) => { if (alive) { setPlan({ name: title, snapshot: startSnapshot(path) }); setPlanFailed(false); } },
        () => { if (alive) { setPlan(undefined); setPlanFailed(true); } });
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [workspace, title, badName, tries]);
  const ahead = !workspace && plan?.name === title ? plan.snapshot : null;
  const planned = ahead?.folder;
  const snapshot = ahead ?? chosen;
  const start = useStartAgent(snapshot, picked, !!covered);
  const once = start.once;
  const selection = startSelection(snapshot, once, ask ? "ask" : undefined);
  const agent = selection?.agent;
  const catalog = useModelCatalog(agent?.provider, agent?.choice ?? null);
  const ready = !badName && !!(workspace || planned) && !!agent && (!agent.choice || catalog.ready) && !changed;
  const reload = (folder: string | null) => {
    setMissingFolder(false);
    setSnapshot(startSnapshot(folder));
    setChanged(false);
    setJoined(false);
    if (!folder) setTries((n) => n + 1);
  };
  /** 新しいプロジェクトとして選んだフォルダ。もう登録してあれば、そのプロジェクトの会話になると知らせる。 */
  const choose = (folder: string, checked: boolean) => {
    if (checked) saveLastWorkspace(folder);
    setUnchecked(checked ? "" : "recent");
    reload(folder);
    setJoined(!known && !!projectAt(projects, folder));
  };
  const create = async () => {
    const place = workspace ?? planned;
    if (!ready || checking || choosing || !place) return;
    // 共有フォルダは、止まっていると長く待たされるので調べない。
    if (workspace && unchecked && !/^[\\/]{2}/.test(workspace)) {
      const n = ++lookup.current;
      setChecking(true);
      const present = unchecked === "recent" ? await recentWorkspaceAvailable(workspace).catch(() => false) : !await workspaceMissing(workspace);
      if (lookup.current !== n) return;
      setChecking(false);
      setMissingFolder(!present);
      if (!present) return;
    }
    const conversation = title || (known?.name ?? place.split(/[\\/]/).filter(Boolean).at(-1)) || t("project.new");
    const result = await newConversation({
      name: conversation, snapshot, once, rows: catalog.rows, ceiling: ask ? "ask" : undefined,
      confirm: (mode, selected) => askUser([
        tr("start.check", { name: conversation, level: t(`auto.level.${mode}`) }),
        place, [agentTitle(selected.provider), selected.choice && modelLabel(selected.choice)].filter(Boolean).join(" · "),
        t(`auto.desc.${mode}`), t("auto.warn"),
      ].join("\n\n")),
    });
    if (result === "cancelled") return;
    if (result === "model") return showToast(tr("start.unavailable"), "error");
    if (typeof result === "string") return setChanged(true);
    if (!workspace) {
      setChecking(true);
      try {
        await createProjectFolder(title, place);
      } catch (error) {
        // 見せた後に同じ名前のフォルダができていたら、新しい場所を見せてもう一度押してもらう。
        console.warn("プロジェクトのフォルダを作れませんでした", error);
        setPlan(undefined);
        setTries((n) => n + 1);
        return showToast(t(String(error).includes("PROJECT_CHANGED") ? "setup.planChanged" : "setup.planFailed"), "error");
      } finally { setChecking(false); }
      // この後の保存に失敗しても、作ったフォルダのまま続けられる。
      reload(place);
      setUnchecked("");
    }
    onCreate(result, known ? undefined : title || undefined);
  };
  return (
    <div role="dialog" data-office-setup="" aria-label={t("setup.title")} className="absolute inset-0 z-30 flex items-center justify-center overflow-y-auto bg-slate-100/80 p-4 backdrop-blur-sm">
      <fieldset disabled={checking} className="my-auto min-w-0 w-full max-w-[720px] rounded-xl border border-slate-200 bg-white p-6 text-slate-900 office-shadow-modal">
        <h1 className="text-[22px] font-black">{t("setup.title")}</h1>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-slate-600">{t("setup.lead")}</p>

        {start.none && <div role="status" data-prepare-first="" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-[13px]">
          <strong>{t("setup.prepareFirst")}</strong>
          {onPrepareAi && <button type="button" onClick={() => onPrepareAi()} className="rounded-full bg-slate-900 px-4 py-1.5 font-bold text-white">{t("setup.prepareAi")}</button>}
          {onFreeAi && <button type="button" onClick={onFreeAi} className="underline">{tr("officeDelivery.freeSetup")}</button>}
        </div>}
        {restore && <ClosedProjects restore={restore} />}
        {!!projects.length && <label className="mt-5 block">
          <span className="mb-1.5 block text-[13px] font-extrabold">{t("setup.project")}</span>
          <select data-setup-project="" className={field} value={known?.key ?? ""} onChange={(e) => {
            const next = projects.find((p) => p.key === e.target.value);
            setUnchecked(next ? "place" : "");
            reload(next?.root ?? null);
          }}>
            <option value="">{t("setup.newProject")}</option>
            {projects.map((p) => <option key={p.key} value={p.key}>{projectTitle(p, projects)}</option>)}
          </select>
        </label>}
        <label className="mt-5 block">
          <span className="mb-1.5 block text-[13px] font-extrabold">{t(known ? "setup.step1" : "setup.projectName")}</span>
          <input value={name} onChange={(e) => setName(e.target.value.slice(0, 40))}
            placeholder={t(known ? "setup.chatPlaceholder" : "setup.projectPlaceholder")} className={field} autoFocus />
        </label>
        {badName && <p role="alert" className="mt-1.5 text-[12.5px]">{t("projects.badName")}</p>}

        <div className="mt-5">
          <span className="mb-1.5 block text-[13px] font-extrabold">{t("setup.step3")}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={choosing}
              onClick={async () => {
                const p = await pickWorkspace({ defaultPath: workspace ?? loadLastWorkspace() });
                if (p) choose(p, true);
              }}
              className="flex shrink-0 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 py-2 text-[13px] font-bold text-slate-700"
            >
              <FolderOpen size={15} aria-hidden="true" />
              {t("setup.pick")}
            </button>
            <bdi dir="ltr" data-selected-folder="" className="max-h-20 min-w-0 flex-1 select-text overflow-auto text-[12.5px] text-slate-700 [overflow-wrap:anywhere]" title={workspace ?? ""}>
              {workspace ?? ""}
            </bdi>
          </div>
          {planned && <p data-planned-folder="" role="status" className="mt-1.5 text-[12.5px] text-slate-700 [overflow-wrap:anywhere]">
            {t("setup.planned")} <bdi dir="ltr" className="select-text">{planned}</bdi>
          </p>}
          {!workspace && planFailed && <p role="alert" className="mt-1.5 text-[12.5px]">{t("setup.planFailed")}</p>}
          {joined && known && <p role="status" data-joined-project="" className="mt-1.5 text-[12.5px] font-semibold [overflow-wrap:anywhere]">{t("setup.joined", { name: known.name })}</p>}
          {removed && <p role="status" data-removed-project="" className="mt-1.5 text-[12.5px] font-semibold [overflow-wrap:anywhere]">
            {t("setup.removed", { name: projectLabel(workspace) ?? folderName(workspace!) })}</p>}
          {workspace && !known && isTauri() && <button type="button" data-use-new-folder="" className="mt-1.5 text-[12.5px] underline"
            onClick={() => { setUnchecked(""); reload(null); }}>{t("setup.useNewFolder")}</button>}
          <p className="mt-1.5 text-[12px] leading-relaxed text-slate-500">{t("setup.pickHint")}</p>
          {isTauri() && <RepositoryStart current={workspace} disabled={checking || choosing} onReady={(folder) => {
            setAsk(true);
            choose(folder, true);
          }} />}
          {isTauri() && <RecentWorkspaces onChoosing={setChoosing} select={(path) => choose(path, false)} />}
        </div>

        {agent && <div className="mt-5 flex min-w-0 flex-wrap items-end gap-2">
          <label className="min-w-0 max-w-full">
            <span className="mb-1.5 block text-[13px] font-extrabold">{t("setup.step4")}{names.lead && <bdi className="ml-2 font-normal text-slate-600 [overflow-wrap:anywhere]">{names.lead}</bdi>}</span>
            <ProviderSelect value={agent.provider} onChange={(id) => select(initialAgent(id))} />
          </label>
          {agent.choice && <ModelPicker key={JSON.stringify([workspace, agent.provider])} provider={agent.provider} normal={agent.choice}
            value={agent.choice} catalog={catalog} onSelect={(choice) => select({ provider: agent.provider, choice })} />}
        </div>}
        {agent && start.trouble && <p role="status" data-agent-trouble="" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] font-semibold">
          <span>{t("setup.agentState", { name: agentTitle(agent.provider), state: tr(`providerOverview.state.${start.trouble}`) })}</span>
          {onPrepareAi && <button type="button" onClick={() => onPrepareAi(agent.provider)} className="underline">{t("setup.prepare")}</button>}
        </p>}
        {(workspace || planned) && selection && startSelection(snapshot)?.level !== "ask" && <div className="mt-3 space-y-1 text-[13px]">
          {!ask && <p className="font-semibold">{t(`auto.level.${selection.level}`)} · {tr("start.automatic")}</p>}
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" data-start-ask="" checked={ask} onChange={(e) => setAsk(e.target.checked)} />
            {tr("start.askOnce")}
          </label>
        </div>}
        {(!selection || changed) && <div className="mt-2 text-[13px]" role="alert">
          {tr(!selection ? "start.invalid" : "start.changed")}{" "}
          <button type="button" className="underline" onClick={() => reload(workspace)}>{tr("start.read")}</button>
        </div>}

        <ProjectHistory />
        {missingFolder && <p role="alert" className="mt-2 text-[13px] font-semibold">{tr("recent.missing")}</p>}
        {topic && <p data-setup-topic="" className="mt-4 text-[13px] text-slate-700 [overflow-wrap:anywhere]">{tr("topic.join", { name: topic })}</p>}
        <div className="mt-6 flex items-center gap-3">
          <button
            type="button"
            disabled={!ready || choosing}
            onClick={create}
            className="rounded-full bg-indigo-500 px-6 py-2.5 text-[14px] font-extrabold text-white office-shadow-floating disabled:opacity-40"
          >
            {checking ? tr("recent.check") : t("setup.create")}
          </button>
          {!workspace && !planned ? <span className="text-[12.5px] text-slate-500">{t("setup.needFolder")}</span> : null}
          <span className="flex-1" />
          {canCancel ? (
            <button type="button" onClick={onCancel} className="rounded-full px-4 py-2 text-[13px] font-bold text-slate-500 hover:bg-slate-100">
              {t("setup.cancel")}
            </button>
          ) : null}
        </div>
      </fieldset>
    </div>
  );
}

export { newStaff };


