"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useEffect, useImperativeHandle, useState, useSyncExternalStore, type Ref } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import { modelLabel } from "@/lib/office/model-options";
import {
  changeStart, initialAgent, permissions, projectStartKey, repairStart, sharedStartKey, startDefaults, startSelection,
  type StartAgent,
} from "@/lib/office/new-chat";
import { loadOffices, PROJECTS_KEY } from "@/lib/office/store";
import type { AutoLevel } from "@/lib/office/types";
import { readProjectRaw, sameProjectTarget, subscribePreferences, type ProjectTarget } from "@/lib/project-preferences";
import { OfficialMark } from "./office/AgentIcon";
import { ModelPicker } from "./office/ModelPicker";
import { ProviderSelect } from "./office/ProviderSelect";
import { useModelCatalog } from "./office/useModelCatalog";

const row = "flex flex-wrap items-center gap-2";
const button = "rounded-lg bg-[var(--color-surface)] px-2.5 py-2 text-xs text-[var(--color-text)] hover:underline aria-pressed:bg-[var(--color-text)] aria-pressed:text-[var(--color-surface)]";
const action = "text-xs underline underline-offset-4";

function AgentOptions({ agent, save }: { agent: StartAgent; save: (value: StartAgent) => void }) {
  const { t } = useTranslation();
  const { provider, choice } = agent;
  const catalog = useModelCatalog(provider, choice ?? null, false, false, false);
  return <div className={row}>
    <ProviderSelect label={t("start.agent")} value={provider} onChange={(id) => save(initialAgent(id))} />
    {choice && <ModelPicker key={provider} provider={provider} normal={choice} value={choice} catalog={catalog}
      onSelect={(value) => save({ provider, choice: value })} />}
  </div>;
}

type Part = "agent" | "permission";

export function NewChatSettings({ part, target, projectRef }: { part: Part; target?: ProjectTarget; projectRef: Ref<() => void> }) {
  const { t } = useTranslation();
  const { t: chat } = useOfficeT();
  const [show, setShow] = useState(false);
  const [initial] = useState(target);
  const [local, setLocal] = useState(false);
  const [fromOtherWindow, refresh] = useState(0);
  const [notice, setNotice] = useState<string>();
  useImperativeHandle(projectRef, () => () => { setLocal(true); setNotice(undefined); }, []);
  const [available, setAvailable] = useState(!!initial);
  const shared = useSyncExternalStore(subscribePreferences, () => readProjectRaw(sharedStartKey), () => null);
  const id = projectStartKey(initial?.root);
  const project = useSyncExternalStore(subscribePreferences, () => readProjectRaw(id), () => null);
  const snapshot = { folder: local && initial ? initial.root : null, shared, project: local ? project : null };
  const selection = startSelection(snapshot);
  const isAgent = part === "agent";
  const section = isAgent ? "startAgent" : "startPermission";
  const changed = startDefaults(local ? project : shared)?.[part] !== undefined;
  const missing = local && (!initial || !target || !available || target.root !== initial.root || target.id !== initial.id ||
    target.createdAt !== initial.createdAt || target.workspace !== initial.workspace || target.folderVisit !== initial.folderVisit);
  const name = (level: AutoLevel) => chat(`auto.level.${level}`);
  const description = (level: AutoLevel) => chat(`auto.desc.${level}`);

  useEffect(() => {
    if (!show) return;
    const check = () => setAvailable(!!initial && sameProjectTarget(initial, loadOffices()));
    const storage = (e: StorageEvent) => {
      if (!e.key || e.key === PROJECTS_KEY || e.key === "unicrew.offices.v1") check();
      if (!e.key || e.key === sharedStartKey || e.key === id) {
        // 別窓で対象が変わったら選びかけのモデル表を閉じる。自分で選んだ後はボタンにフォーカスを戻す。
        refresh((n) => n + 1);
        setNotice("conflict");
      }
    };
    check();
    window.addEventListener("storage", storage);
    window.addEventListener("unicrew:roster", check);
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener("unicrew:roster", check);
    };
  }, [initial, id, show]);

  async function repair() {
    if (missing || !isAgent || (local && !initial)) return;
    if (await askUser(t("start.repairConfirm", { scope: snapshot.folder ?? t("start.allFolders") })) !== true) return;
    const status = repairStart(snapshot, local && initial ? { target: initial, offices: loadOffices() } : { shared: true });
    if (status === "missing") setAvailable(false);
    setNotice(status);
  }

  async function save(value?: AutoLevel | StartAgent) {
    if (!selection || missing || (local && !initial)) return;
    const scope = () => local && initial ? { target: initial, offices: loadOffices() } : { shared: true as const };
    const plan = typeof value === "object" ? { key: "agent" as const, value }
      : value ? { key: "permission" as const, value: permissions[value] } : { key: part };
    setNotice(undefined);
    let status = changeStart(snapshot, scope(), plan);
    if (status === "confirm") {
      const level = typeof value === "string" ? value : startSelection({ ...snapshot, project: null })?.level;
      if (!level || await askUser([
        t("start.confirm", { scope: snapshot.folder ?? t("start.allFolders"), level: name(level) }),
        description(level), chat("auto.warn"), t("start.automatic"),
      ].join("\n\n")) !== true) return;
      status = changeStart(snapshot, scope(), plan, level);
    }
    if (status === "missing") setAvailable(false);
    setNotice(status);
  }

  return <details className="text-[13px] text-[var(--color-text)] [overflow-wrap:anywhere]"
    onToggle={(e) => setShow(e.currentTarget.open)}>
    <summary tabIndex={0} data-testid={"setting-" + section} className="cursor-pointer py-2 font-semibold"><SettingTile item={section} />
      <span>{t("settingsItem." + section)}</span>
      {selection && !missing && <span className="set-value">
        {isAgent ? agentTitle(selection.agent.provider)+(selection.agent.choice ? " · "+modelLabel(selection.agent.choice) : "") : name(selection.level)}
      </span>}
    </summary>
    {show && <div className="space-y-3 pb-3">
      {initial && <div role="group" aria-label={t("start.scope")} className={row}>
        {[false, true].map((flag) => <button type="button" key={String(flag)} data-start-scope={flag ? "project" : "shared"}
          className={button} aria-pressed={local === flag} onClick={() => { setLocal(flag); setNotice(undefined); }}>
          {t(flag ? "start.local" : "start.shared")}</button>)}
        <bdi dir="ltr" className="max-w-full select-text text-xs">{initial.root}</bdi>
      </div>}
      {missing || !selection ? <div role="alert">
        <p>{t(missing ? "projectPrefs.missing" : "start.invalid")}</p>
        {!missing && isAgent && typeof (local ? project : shared) === "string" && !startDefaults(local ? project : shared) &&
          <button type="button" className={action} data-start-repair="" onClick={repair}>{t("start.repair")}</button>}
        {notice && notice !== "saved" && <p>{t(notice === "repairFailed" ? "start.repairFailed" : "projectPrefs." + notice)}</p>}
      </div> : <>
        <p className="text-xs">{t("start.unchanged")}{local ? " · " + t(changed ? "settingsNav.scopeProject" : "start.inherit")
          : startDefaults(project)?.[part] !== undefined ? " · " + t("start.localValue") : ""}</p>
        {isAgent ? <AgentOptions key={String(local) + fromOtherWindow} agent={selection.agent} save={save} /> : <>
          <div role="group" aria-label={t("settingsItem.startPermission")} className="set-choices">
            {(["ask", "tools", "full"] as const).map((mode) => <button type="button" className={button}
              data-start-level={mode} aria-pressed={selection.level === mode} title={description(mode)} key={mode}
              onClick={() => { if (mode !== selection.level || !changed) save(mode); }}>{name(mode)}</button>)}
          </div>
          <p className="text-xs">{description(selection.level)}</p>
          {selection.level !== "ask" && <p className="text-xs font-semibold">{chat("auto.warn")} {t("start.automatic")}</p>}
        </>}
        {changed ? <button type="button" className={action} data-start-reset="" onClick={() => save()}>
          {t(local ? "projectPrefs.reset" : "start.back")}</button> : local && isAgent &&
          <button type="button" className={action} onClick={() => save(selection.agent)}>{t("start.useLocal")}</button>}
        {notice && <p className="text-xs" role={notice === "saved" ? "status" : "alert"}>{t("projectPrefs." + notice)}</p>}
      </>}
    </div>}
  </details>;
}

export function ProjectStartSummary({ root, open }: { root: string; open: (part: Part) => void }) {
  const { t } = useTranslation();
  const { t: chat } = useOfficeT();
  const project = useSyncExternalStore(subscribePreferences, () => readProjectRaw(projectStartKey(root)), () => null);
  const shared = useSyncExternalStore(subscribePreferences, () => readProjectRaw(sharedStartKey), () => null);
  const result = startSelection({ shared, project, folder: root });
  const overrides = startDefaults(project);
  if (!result || !overrides) return <p role="alert">{t("start.invalid")}</p>;
  const { provider, choice } = result.agent;
  return <div className="space-y-1">
    <p className="font-medium">{t("start.count")}</p>
    <div className={row}>
      <button type="button" className={action} onClick={() => open("agent")}><OfficialMark inline provider={provider} />
        {agentTitle(provider)}{choice && " · " + modelLabel(choice)} · {t(overrides.agent ? "projectPrefs.local" : "projectPrefs.shared")}
      </button>
      <button type="button" className={action} onClick={() => open("permission")}>
        {chat(`auto.level.${result.level}`)} · {t(overrides.permission ? "projectPrefs.local" : "projectPrefs.shared")}
      </button>
    </div>
  </div>;
}
