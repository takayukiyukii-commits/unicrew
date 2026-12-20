"use client";

import { useEffect, useRef, useState } from "react";
import { connectedRows } from "@/lib/office/connected-models";
import { namedModelLevels } from "@/lib/tauri";
import { isModelChoice, isModelProvider, hasRemoteLevels, agyLevels, codexAcpLevels, museLevels, piLevels, namedProvider, type ModelChoice, type ModelRow } from "@/lib/office/model-options";
import type { Office } from "@/lib/office/types";

type Status = "idle" | "loading" | "loaded" | "empty" | "login" | "failed";
type Listing = { scope: string; status: Status; ids: ModelRow[] };

/** 空の会話を作る可能性がある。窓を開いただけでは起動しない。 */
export function useNamedModels(office: Office | undefined, provider: string, member: string | null, editing: boolean, place?: string,
  preview?: { profile?: string }) {
  const workspace = office?.workspace;
  const profile = preview ? preview.profile : office?.staff.find(s => s.id === member && s.provider === provider)?.cliProfile;
  const scope = editing && workspace && member && (namedProvider(provider) || isModelProvider(provider))
    ? JSON.stringify([office.id, office.createdAt, workspace, office.folderVisit, office.worktree?.branch,
      office.localBranch?.current, member, provider, place, profile]) : "";
  const pending = useRef({ generation: 0 }).current;
  const [result, setResult] = useState<Listing | null>(null);
  useEffect(() => {
    setResult(null);
    return () => { pending.generation++; };
  }, [scope, pending]);
  const current = scope && result?.scope === scope ? result : null;
  const read = async () => {
    if (!scope || !workspace || current?.status === "loading") return;
    const ticket = ++pending.generation;
    setResult({ scope, status:"loading", ids:[] });
    try {
      const ids = await connectedRows(provider,workspace,place,profile);
      if (pending.generation !== ticket) return;
      setResult({ scope, status:ids.length ? "loaded" : "empty", ids });
    } catch (error) {
      // 接続先の診断文は表示・保存しない。ログインが必要かだけ知らせる。
      if (pending.generation === ticket) setResult({ scope, status:error === "LOGIN" || error === "CLI_PROFILE_LOGIN" ? "login" : "failed", ids:[] });
    }
  };
  return { available:!!scope, ids:current?.ids ?? [], status:current?.status ?? "idle", read, reset: () => {
    pending.generation++;
    setResult(null);
  } };
}

/** 表示中の場所・相手・モデルの返事だけを使う。問い合わせだけでは選択を変えない。 */
export function useRemoteLevels(provider: string, source: string, workspace: string | null | undefined, pick: ModelChoice | null, editing: boolean, profile?:string) {
  const model = pick?.model;
  const scope = editing && source && workspace && model && hasRemoteLevels(provider) && model !== provider + ":" && isModelChoice({ model }, provider)
    ? JSON.stringify([source, model]) : "";
  const pending = useRef({ generation: 0 }).current;
  const [result, setResult] = useState<{ scope: string; status: Status; row?: ModelRow } | null>(null);
  useEffect(() => {
    setResult(null);
    return () => { pending.generation++; };
  }, [scope, pending]);
  const current = scope && result?.scope === scope ? result : null;
  const read = async () => {
    if (!scope || !workspace || !model || !hasRemoteLevels(provider) || current?.status === "loading") return;
    const ticket = ++pending.generation;
    setResult({ scope, status: "loading" });
    try {
      const raw = await namedModelLevels(provider, workspace, model.slice(provider.length + 1), ...(profile===undefined ? [] : [profile]));
      if (ticket !== pending.generation) return;
      if (!Array.isArray(raw)) throw Error("FAILED");
      const levels = provider === "pi" || provider === "goose" ? piLevels :
        provider === "codex-acp" ? codexAcpLevels : provider === "antigravity" ? agyLevels : museLevels;
      const efforts = levels.filter(effort => raw.includes(effort) && isModelChoice({ model, effort }, provider));
      setResult({ scope, status: efforts.length ? "loaded" : "empty", row: { id: model, efforts } });
    } catch {
      if (ticket === pending.generation) setResult({ scope, status: "failed" });
    }
  };
  return { enabled: !!scope, status: current?.status, row: current?.row, read };
}
