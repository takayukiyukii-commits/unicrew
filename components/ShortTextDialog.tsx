"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { agentTitle } from "@/lib/office/agents";
import { cancelShortText, shortApi, shortText, validPrompt, writerLabel, type ShortTask, type ShortWriter } from "@/lib/short-text";
import { apiIssue, cancelReviewed, serviceLabel, WRITING, type WriterRoute } from "@/lib/reviewed-api";
import { ApiRegistration } from "./VoiceDestinations";
import { AgentIcon } from "./office/AgentIcon";

type Props = {
  purpose: ShortTask;
  root?: string | null;
  current?: string;
  initial: string;
  prompt: string;
  writer: ShortWriter | null;
  normalize: (value: string) => string | null;
  unchanged: () => boolean;
  verify?: () => Promise<boolean>;
  detail?: string;
  accept: (value: string) => boolean;
  close: () => void;
};

const errorKeys: Record<string, string> = {
  SHORT_LOGIN: "writer.login", SHORT_MODEL: "writer.model", SHORT_INVALID: "writer.promptBad",
  SHORT_CHANGED: "writer.changed", SHORT_CANCEL: "writer.stopped", SHORT_BUSY: "writer.busy",
  SHORT_TIMEOUT: "writer.timeout", SHORT_STOP: "writer.stopFailed",
};
const field = "block w-full min-w-0 rounded-lg bg-[var(--color-surface)] px-3 py-2 text-[var(--color-text)]";
const button = "rounded-lg px-3 py-2 font-medium hover:underline disabled:opacity-50 disabled:no-underline";
type Request = { id: string; controller: AbortController; paid: WriterRoute | "" };
const cancelRequest = (req: Request) => (req.paid ? cancelReviewed : cancelShortText)(req.id);

// 候補の取得と採用は別々。応答が届いても、確認前に保存・操作を進めない。
export function ShortTextDialog({ purpose, root, current, initial, prompt, writer, normalize, unchanged, verify, detail, accept, close }: Props) {
  const { t } = useTranslation();
  const label = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<Request | null>(null);
  const latestCheck = useRef(unchanged);
  useLayoutEffect(() => { latestCheck.current = unchanged; }, [unchanged]);
  const [value, setValue] = useState(initial);
  const [text, setText] = useState(prompt);
  const [paid, setPaid] = useState<WriterRoute | "">("");
  const [phase, setPhase] = useState<"idle" | "waiting" | "stopping">("idle");
  const [notice, setNotice] = useState("");
  const [unrecorded, setUnrecorded] = useState(false);
  const busy = phase !== "idle";
  const candidate = normalize(value);
  const canSend = validPrompt(text);

  useLayoutEffect(() => {
    const root = dialog.current!;
    root.showModal();
    return () => {
      root.close();
      const req = active.current;
      active.current = null;
      if (req) {
        req.controller.abort();
        void cancelRequest(req).catch(() => console.warn("短文作成の停止を確認できませんでした"));
      }
    };
  }, []);

  const ask = async () => {
    if (active.current || (!writer && !paid) || !prompt || !canSend) return;
    if (!unchanged()) { setNotice("writer.changed"); return; }
    const req = { id: crypto.randomUUID(), controller: new AbortController(), paid };
    active.current = req;
    setPhase("waiting");
    setNotice("");
    try {
      if (verify && !(await verify())) {
        if (active.current === req) setNotice(req.controller.signal.aborted ? "writer.stopped" : "commit.changed");
        return;
      }
      if (active.current !== req || req.controller.signal.aborted) return;
      const answer = req.paid
        ? await shortApi(req.id, req.paid, text, () => !req.controller.signal.aborted && latestCheck.current())
        : await shortText(req.id, writer!, text, purpose, req.controller.signal, root, () => latestCheck.current());
      if (active.current !== req) return;
      if (!answer.recorded) setUnrecorded(true);
      if (req.controller.signal.aborted) { setNotice(req.paid ? "paid.uncertain" : "writer.stopped"); return; }
      if (!latestCheck.current()) { setNotice("writer.changed"); return; }
      const next = normalize(answer.text);
      if (next) setValue(next);
      setNotice(next ? "writer.result" : "writer.invalid");
    } catch (error) {
      const key = error instanceof Error ? error.message : String(error);
      if (active.current === req) setNotice(req.paid ? apiIssue(error) : Object.hasOwn(errorKeys, key) ? errorKeys[key] : "writer.failed");
    } finally {
      if (active.current === req) { active.current = null; setPhase("idle"); }
    }
  };
  const stop = () => {
    const req = active.current;
    if (!req || req.controller.signal.aborted) return;
    req.controller.abort();
    setPhase("stopping");
    void cancelRequest(req).catch(() => {
      if (active.current === req) setNotice("writer.stopFailed");
    });
  };
  const apply = () => {
    if (!candidate || active.current) return;
    if (!unchanged()) { setNotice("writer.changed"); return; }
    if (!accept(candidate)) { setNotice("writer.saveFailed"); return; }
    close();
  };

  return <dialog ref={dialog} data-short-dialog={purpose} aria-labelledby={label}
    onCancel={(e) => { e.preventDefault(); if (active.current) stop(); else close(); }}
    className="m-auto max-h-[90dvh] w-[32rem] max-w-[calc(100vw-24px)] space-y-3 overflow-auto rounded-2xl bg-[var(--color-panel)] p-4 text-sm text-[var(--color-text)] shadow-lg backdrop:bg-black/25 [overflow-wrap:anywhere]">
    <h2 id={label} className="text-base font-semibold">{t(purpose + ".regenerate")}</h2>
    {detail && <p className="text-xs">{detail}</p>}
    {current && <p className="text-xs">{t(purpose === "commit" ? "commit.ready" : "writer.current")} · {current}</p>}
    <label className="block space-y-1">
      <span>{t("writer.candidate")}</span>
      <input data-candidate className={field} value={value} disabled={busy} aria-invalid={!!value && !candidate}
        onChange={(e) => { setValue(e.target.value); setNotice(""); }} />
    </label>
    {value && !candidate && <p role="alert" className="text-xs">{t(purpose + ".invalid")}</p>}
    {prompt && <label className="block space-y-1 text-xs">
      <span>{t("paid.writer")}</span>
      <select data-api-writer="" className={field} value={paid} disabled={busy}
        onChange={e => { setPaid(e.target.value as WriterRoute | ""); setNotice(""); }}>
        <option value="">{t(writer ? "paid.configured" : "paid.manual")}</option>
        {(Object.keys(WRITING) as WriterRoute[]).map(key =>
          <option key={key} value={key}>{serviceLabel(key)} · API</option>)}
      </select>
    </label>}
    {!prompt ? <p className="text-xs">{t(purpose + ".noText")}</p>
      : !writer && !paid ? <p className="text-xs">{t("writer.offHint")}</p>
      : <>
        {paid ? <ApiRegistration key={WRITING[paid].slot} slot={WRITING[paid].slot} disabled={busy}/>
          : writer && <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
            <AgentIcon provider={writer.provider} size={16} />{agentTitle(writer.provider)} · {writerLabel(writer)}
          </p>}
        <label className="block space-y-1">
          <span className="text-xs">{t("writer.preview")}</span>
          <textarea data-short-preview className={field + " resize-y text-xs"} rows={6}
            value={text} onChange={(e) => setText(e.target.value)} disabled={busy} aria-invalid={!canSend} />
        </label>
        {!canSend && <p role="alert" className="text-xs">{t("writer.promptBad")}</p>}
        <p className="text-xs">{t(purpose + ".only")} {t(paid ? "paid.writing" : "writer.cost")}</p>
        {busy ? <div className="flex flex-wrap items-center gap-2">
          <span role="status">{t(phase === "stopping" ? "writer.stopping" : "writer.running")}</span>
          <button type="button" data-short-stop className={button} onClick={stop} disabled={phase === "stopping"}>{t("writer.stop")}</button>
        </div> : <button type="button" data-suggest className={button + " bg-[var(--color-surface)]"}
          onClick={() => void ask()} disabled={!canSend}>{t(paid ? "paid.ask" : "writer.ask")}</button>}
      </>}
    {notice && <p role="status" className="text-xs">{t(notice)}</p>}
    {unrecorded && <p role="alert" className="text-xs">{t("writer.unrecorded")}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" data-short-close className={button} disabled={busy} onClick={close}>{t("writer.cancel")}</button>
      <button type="button" data-short-apply className={button + " bg-[var(--color-picked)]"}
        onClick={apply} disabled={busy || !candidate || candidate === current}>{t("writer.use")}</button>
    </div>
  </dialog>;
}
