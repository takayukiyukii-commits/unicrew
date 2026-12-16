"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Link2, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { agentAddress, agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import { modelTitle, type ModelChoice } from "@/lib/office/model-options";
import { appendPrompt, linkLimit, parsePromptLink, promptIssue, promptLink, promptModel, promptRepository, type PromptContext } from "@/lib/office/prompt-link";
import type { Office, Staff } from "@/lib/office/types";
import { githubProject, isTauri, tryWriteClipboard, workspaceStatus } from "@/lib/tauri";
import { showToast } from "@/lib/toast";
import { AgentIcon } from "./AgentIcon";

type Mode = "copy" | "open";
export type PromptSource = { office: Office; staff?: Staff | null; value: string; choice: ModelChoice | null };

interface Props {
  source: PromptSource;
  input: RefObject<HTMLTextAreaElement | null>;
  name: string;
  setDraft: (text: string) => void;
  disabled?: boolean;
}

// パレットを閉じてから、表示中の主会話か直接依頼の入力欄だけに渡す。
export function openPromptAction(mode: Mode) {
  const active = Array.from(document.querySelectorAll<HTMLElement>("[data-chat-composer]"))
    .filter((host) => host.getClientRects().length && !host.closest("[inert], [aria-hidden=true]"));
  if (active.length !== 1 || document.querySelector("dialog[open]")) return false;
  const button = active[0].querySelector<HTMLButtonElement>(`button[data-prompt-action="${mode}"]:not(:disabled)`);
  if (!button) return false;
  button.click();
  return true;
}

function identity({ office, staff, choice }: PromptSource) {
  return JSON.stringify([office.id, office.createdAt, office.workspace, office.folderVisit, staff?.id,
    staff && agentAddress(staff), promptModel(staff?.provider, choice)]);
}

// Gitの手元の記録だけを読む。origin 自体や資格情報を画面に運ばない。
async function repository(workspace: string) {
  const { history } = await workspaceStatus(workspace);
  const head = history?.commits[0]?.id;
  if (!history?.branch || !head) throw Error("PROMPT_REPO");
  const { repo } = await githubProject({ workspace, branch: history.branch, head });
  if (!promptRepository(repo)) throw Error("PROMPT_REPO");
  return repo;
}

export function PromptLinks(props: Props) {
  const { t: tr } = useTranslation();
  const { source, input, disabled } = props;
  const [pending, setPending] = useState<{ mode: Mode; start: string; original: string; pasted: string } | null>(null);
  const show = useCallback((mode: Mode, pasted = "") => {
    if (!disabled) setPending({ mode, start: identity(source), original: source.value, pasted });
  }, [disabled, source]);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const paste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || event.clipboardData?.files.length || disabled) return;
      const raw = event.clipboardData?.getData("text/plain")?.trim();
      if (!raw || !/^unicrew:\/\/prompt(?:\/|[?#]|$)/i.test(raw)) return;
      event.preventDefault();
      event.stopPropagation();
      show("open", raw.slice(0, linkLimit + 1));
    };
    el.addEventListener("paste", paste);
    return () => el.removeEventListener("paste", paste);
  }, [input, show, disabled]);

  return <>
    {(["copy", "open"] as const).map((mode) =>
      <button key={mode} type="button" className="rounded underline underline-offset-2 disabled:opacity-50"
        data-prompt-action={mode} disabled={disabled} onClick={() => show(mode)}>
        {tr(mode === "copy" ? "prompt.copy" : "prompt.open")}
      </button>)}
    {pending && createPortal(<PromptDialog {...props} {...pending}
      dismiss={() => { setPending(null); input.current?.focus({ preventScroll: true }); }} />, input.current?.ownerDocument.body ?? document.body)}
  </>;
}

function PromptDialog({ source, input, name, setDraft, disabled, mode, start, original, pasted, dismiss }: Props & {
  mode: Mode; start: string; original: string; pasted: string; dismiss: () => void;
}) {
  const { t } = useOfficeT();
  const { t: tr } = useTranslation();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState(pasted);
  const [context, setContext] = useState<PromptContext>();
  const [failure, setFailure] = useState<"repository" | "clipboard" | "changed" | null>(null);
  const [busy, setBusy] = useState(false);
  const copying = mode === "copy";
  const parsed = !copying ? parsePromptLink(url) : null;
  const metadata = copying ? context : parsed?.context;
  const text = copying ? original : parsed?.text;
  const target = promptModel(source.staff?.provider, source.choice);
  const workspace = source.office.workspace;
  const issue = copying ? promptIssue(original) : parsed ? null : url ? "invalid" : "empty";
  const combined = parsed && appendPrompt(original, parsed);
  const changed = disabled || source.value !== original || identity(source) !== start;
  const live = useRef(false);
  const available = () => live.current && dialog.current?.open && input.current?.value === original.replace(/\r\n?/g, "\n") &&
    !!input.current.getClientRects().length;

  useLayoutEffect(() => {
    live.current = !changed;
    return () => { live.current = false; };
  }, [changed]);
  useEffect(() => {
    const el = dialog.current!;
    if (!el.open) el.showModal();
  }, []);
  const close = () => { dialog.current?.close(); dismiss(); };

  async function selectRepository(wanted: boolean) {
    setFailure(null);
    setContext(undefined);
    if (!wanted || !workspace || !target || busy || !available()) return;
    setBusy(true);
    try {
      const repo = await repository(workspace);
      if (available()) setContext({ repo, ...target });
    } catch {
      setFailure("repository");
    } finally { setBusy(false); }
  }

  async function apply() {
    if (busy || issue || !available()) return;
    if (!copying) {
      if (!combined) return;
      setDraft(combined);
      close();
      showToast(t("prompt.added", { agent: name }));
      return;
    }
    const link = promptLink(original, context);
    if (!link) return;
    setBusy(true);
    setFailure(null);
    try {
      if (context && (!workspace || await repository(workspace) !== context.repo)) {
        setContext(undefined);
        setFailure("changed");
        return;
      }
      if (!available()) return;
      if (!await tryWriteClipboard(link)) { setFailure("clipboard"); return; }
      if (!available()) return;
      close();
      showToast(t("prompt.copied"));
    } catch {
      setContext(undefined);
      setFailure("repository");
    } finally { setBusy(false); }
  }

  const help = "text-xs leading-relaxed text-[var(--color-secondary-text)]";
  return <dialog ref={dialog} aria-labelledby={title} data-prompt-dialog={mode}
    className="fixed inset-0 m-auto max-h-[calc(100dvh-16px)] w-[min(30rem,calc(100vw-16px))] max-w-none overflow-hidden rounded-2xl bg-[var(--color-surface)] p-4 text-[13px] text-[var(--color-text)] shadow-xl backdrop:bg-black/20 open:flex open:flex-col"
    onCancel={(e) => { e.preventDefault(); close(); }}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); close(); } }}>
    <div className="flex shrink-0 items-center gap-2 pb-3">
      <Link2 size={16} aria-hidden />
      <h3 id={title} className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">{tr(copying ? "prompt.copy" : "prompt.open")}</h3>
      <button type="button" className="rounded p-1" aria-label={tr("common.close")} onClick={close}><X size={16} aria-hidden /></button>
    </div>
    <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-1 py-1 [overflow-wrap:anywhere]">
      {copying ? <p>{t("prompt.privacy")}</p> : <>
        <label className="block">{t("prompt.paste")}
          <input type="text" data-link-input="" autoComplete="off" spellCheck={false} value={url}
            onChange={(e) => setUrl(e.currentTarget.value.slice(0, linkLimit + 1))}
            className="mt-1 block w-full rounded-lg border border-[var(--color-border)] bg-transparent p-2 text-xs" />
        </label>
        <p>{t("prompt.importNote", { agent: name })}</p>
      </>}
      {text && !issue && <pre dir="auto" data-link-preview="" className="whitespace-pre-wrap rounded-lg bg-black/5 p-3 font-sans leading-relaxed [overflow-wrap:anywhere]">{text}</pre>}
      {copying && isTauri() && workspace && target && !issue && <label className="flex items-center gap-2">
        <input type="checkbox" checked={!!context} disabled={busy || changed}
          onChange={(e) => void selectRepository(e.currentTarget.checked)} />{t("prompt.include")}
      </label>}
      {metadata && <div className="space-y-1" data-link-context="">
        {!copying && <p className={help}>{t("prompt.reference")}</p>}
        <div><bdi>github.com/{metadata.repo}</bdi></div>
        <div><AgentIcon provider={metadata.provider} />{agentTitle(metadata.provider)} · {modelTitle(metadata.model)}</div>
      </div>}
      {copying && <p className={help}>{t("prompt.excluded")}</p>}
      {busy && <p role="status" className={help}>{t("prompt.checking")}</p>}
      {changed ? <p role="alert">{t("prompt.changed")}</p>
        : failure ? <p role="alert">{t(`prompt.${failure}`)} {failure !== "clipboard" &&
          <button type="button" className="underline" onClick={() => void selectRepository(false)}>{t("prompt.justText")}</button>}</p>
        : issue && (copying || url) ? <p role="alert">{t(`prompt.${issue}`)}</p>
        : parsed && !combined ? <p role="alert">{t("prompt.noRoom")}</p> : null}
    </div>
    <div className="mt-3 flex shrink-0 flex-wrap items-center justify-end gap-2 text-xs">
      <button type="button" className="rounded-lg px-3 py-2" onClick={close}>{t("model.cancel")}</button>
      <button type="button" data-prompt-apply="" className="max-w-full rounded-lg [overflow-wrap:anywhere] bg-[var(--color-text)] px-3 py-2 font-semibold text-[var(--color-surface)] disabled:opacity-50"
        disabled={busy || changed || !!issue || (!copying && !combined) || failure === "changed" || failure === "repository"}
        onClick={() => void apply()}>{t(copying ? "prompt.clipboardAction" : "prompt.insert")}</button>
    </div>
  </dialog>;
}
