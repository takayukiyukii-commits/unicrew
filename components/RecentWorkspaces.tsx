"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "@/lib/i18n";
import { agentTitle } from "@/lib/office/agents";
import { preferenceKey } from "@/lib/project-preferences";
import { changeFolders, folderSuggestions, savedFolders, savedFoldersRaw, watchFolders, type Suggestions } from "@/lib/recent-workspaces";
import { isTauri, recentWorkspaceAvailable, recentWorkspaces } from "@/lib/tauri";
import { AgentIcon } from "./office/AgentIcon";

const line = "flex min-w-0 flex-wrap items-center gap-2";
const button = "max-w-full rounded-lg px-2 py-1.5 underline underline-offset-4 disabled:opacity-60";
const agents = ["claude", "codex"] as const;

function SourceLabel({ agent }: { agent: typeof agents[number] }) {
  return <span className="inline-flex items-center gap-1"><AgentIcon provider={agent} />{agentTitle(agent)}</span>;
}

export function RecentWorkspaces({ select, onChoosing }: { select?: (path: string) => void; onChoosing?: (pending: boolean) => void }) {
  const { t } = useTranslation();
  const raw = useSyncExternalStore(watchFolders, savedFoldersRaw, () => null);
  const saved = savedFolders(raw);
  const el = useRef<HTMLDetailsElement>(null);
  const revision = useRef(0);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Suggestions>();
  const [pending, setPending] = useState<"scan" | "folder">();
  const [notice, setNotice] = useState<string>();
  useEffect(() => () => { revision.current++; }, []);
  const current = (n: number) => revision.current === n && el.current?.open;
  const savedKeys = new Set(saved?.map(preferenceKey));
  const others = result?.folders.filter((f) => !savedKeys.has(preferenceKey(f.path)));
  const matches = (path: string) => path.normalize("NFKC").toLowerCase().replaceAll("\\", "/")
    .includes(query.trim().normalize("NFKC").toLowerCase().replaceAll("\\", "/"));
  const showSaved = saved?.filter(matches);
  const showOthers = others?.filter((f) => matches(f.path));
  const note = (status: ReturnType<typeof changeFolders>) => setNotice(
    (status === "failed" || status === "invalid" || status === "conflict" ? "projectPrefs." : "recent.") + status);
  async function scan() {
    if (pending) return;
    const n = ++revision.current;
    setPending("scan");
    setNotice(undefined);
    setResult(undefined);
    try {
      const entries = folderSuggestions(await recentWorkspaces());
      if (current(n)) setResult(entries);
    } catch {
      if (current(n)) setNotice("recent.error");
    } finally {
      if (current(n)) setPending(undefined);
    }
  }

  async function pick(path: string) {
    if (pending) return;
    const n = ++revision.current;
    setNotice(undefined);
    setPending("folder");
    onChoosing?.(true);
    let available = false;
    try { available = await recentWorkspaceAvailable(path); }
    catch { available = false; }
    if (!current(n)) return;
    setPending(undefined);
    onChoosing?.(false);
    if (!available) return setNotice("recent.missing");
    if (select) {
      if (el.current) {
        el.current.open = false;
        el.current.querySelector("summary")?.focus();
      }
      select(path);
    } else note(changeFolders(raw, path, true));
  }

  return <details ref={el} className="min-w-0 space-y-2 text-[13px] text-[var(--color-text)] [overflow-wrap:anywhere]"
    data-recent={select ? "setup" : "settings"}
    onToggle={(e) => {
      if (e.currentTarget.open) return;
      revision.current++;
      onChoosing?.(false);
      setResult(undefined);
      setQuery("");
      setNotice(undefined);
      setPending(undefined);
    }}>
    <summary className="cursor-pointer py-2 font-semibold" data-testid={select ? undefined : "setting-recentWorkspaces"}
      tabIndex={0}><SettingTile item="recentWorkspaces" />{t("settingsItem.recentWorkspaces")}{saved?.length ? " (" + saved.length + ")" : ""}</summary>
    {!isTauri() ? <p>{t("recent.desktop")}</p> : <>
      <p className="text-xs">{t("recent.hint")} {!select && t("recent.help")}</p>
      <div className={line}>
        {agents.map((agent) => <SourceLabel key={agent} agent={agent} />)}
        <button type="button" data-find-folders="" className="rounded-lg bg-[var(--color-text)] px-3 py-2 text-[var(--color-surface)] disabled:opacity-70"
          disabled={!!pending} onClick={() => void scan()}>{t(pending === "scan" ? "recent.wait" : result ? "recent.again" : "recent.find")}</button>
      </div>
      {!saved && <p role="alert">{t("recent.unreadable")}</p>}
      {pending && <p role="status" className="sr-only">{t(pending === "scan" ? "recent.wait" : "recent.check")}</p>}
      {notice && <p role={notice === "recent.added" || notice === "recent.removed" ? "status" : "alert"}>{t(notice)}</p>}
      {result?.partial && <p className="text-xs">{t("recent.partial")}</p>}
      {!!(result?.folders.length || saved?.length || query) && <input type="search" value={query} autoComplete="off"
        aria-label={t("recent.filter")} placeholder={t("recent.filter")} onChange={(e) => setQuery(e.target.value)}
        className="w-full min-w-0 rounded-lg bg-[var(--color-panel,var(--color-bg))] p-2 text-[var(--color-text)]" />}
      {!!query && !showSaved?.length && !showOthers?.length && <p role="status">{t("recent.empty")}</p>}
      <div className="max-h-60 space-y-1 overflow-y-auto overscroll-contain px-1">
        {!!showSaved?.length && <h5 className="font-medium">{t("recent.saved")}</h5>}
        {!select && !!showSaved?.length && <p className="text-xs">{t("recent.loaded")}</p>}
        {showSaved?.map((path) => <div key={path} data-saved-folder="" className={line}>
          <bdi className="min-w-0 flex-[1_1_12rem] select-text" dir="ltr">{path}</bdi>
          <button type="button" className={button} disabled={!!pending} aria-label={t(select ? "recent.select" : "recent.forget") + " · " + path}
            onClick={() => select ? void pick(path) : note(changeFolders(raw, path, false))}>{t(select ? "recent.select" : "recent.forget")}</button>
        </div>)}
        {showOthers?.map((item) => <div key={item.path} data-found-folder="" className={line}>
          <div className="min-w-0 flex-[1_1_12rem]">
            <bdi className="block select-text" dir="ltr">{item.path}</bdi>
            <div className={line + " text-xs"}>{agents.map((agent) => item[agent] && <SourceLabel key={agent} agent={agent} />)}</div>
          </div>
          <button type="button" className={button} disabled={!!pending || (!saved && !select)}
            aria-label={t(select ? "recent.select" : "recent.remember") + " · " + item.path}
            onClick={() => void pick(item.path)}>{t(select ? "recent.select" : "recent.remember")}</button>
        </div>)}
        {others?.length === 0 && !query && <p role="status">{t("recent.none")}</p>}
      </div>
    </>}
  </details>;
}
