"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { agentTitle } from "@/lib/office/agents";
import { cancelShortText, shortText, validPrompt, writerLabel, type ShortTask, type ShortWriter } from "@/lib/short-text";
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
type Request = { id: string; controller: AbortController };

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
        void cancelShortText(req.id).catch(() => console.warn("短文作成の停止を確認できませんでした"));
      }
    };
  }, []);

  const ask = async () => {
    if (active.current || !writer || !prompt || !canSend) return;
    if (!unchanged()) { setNotice("writer.changed"); return; }
    const req = { id: crypto.randomUUID(), controller: new AbortController() };
    active.current = req;
    setPhase("waiting");
    setNotice("");
    try {
      if (verify && !(await verify())) {
        if (active.current === req) setNotice(req.controller.signal.aborted ? "writer.stopped" : "commit.changed");
        return;
      }
      const answer = await shortText(req.id, writer, text, purpose, req.controller.signal, root, () => latestCheck.current());
      if (active.current !== req) return;
      if (!answer.recorded) setUnrecorded(true);
      if (req.controller.signal.aborted) { setNotice("writer.stopped"); return; }
      if (!latestCheck.current()) { setNotice("writer.changed"); return; }
      const next = normalize(answer.text);
      if (next) setValue(next);
      setNotice(next ? "writer.result" : "writer.invalid");
    } catch (error) {
      const key = error instanceof Error ? error.message : String(error);
      if (active.current === req) setNotice(Object.hasOwn(errorKeys, key) ? errorKeys[key] : "writer.failed");
    } finally {
      if (active.current === req) { active.current = null; setPhase("idle"); }
    }
  };
  const stop = () => {
    const req = active.current;
    if (!req || req.controller.signal.aborted) return;
    req.controller.abort();
    setPhase("stopping");
    void cancelShortText(req.id).catch(() => {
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
    {!prompt ? <p className="text-xs">{t(purpose + ".noText")}</p>
      : !writer ? <p className="text-xs">{t("writer.offHint")}</p>
      : <>
        <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
          <AgentIcon provider={writer.provider} size={16} />{agentTitle(writer.provider)} · {writerLabel(writer)}
        </p>
        <label className="block space-y-1">
          <span className="text-xs">{t("writer.preview")}</span>
          <textarea data-short-preview className={field + " resize-y text-xs"} rows={6}
            value={text} onChange={(e) => setText(e.target.value)} disabled={busy} aria-invalid={!canSend} />
        </label>
        {!canSend && <p role="alert" className="text-xs">{t("writer.promptBad")}</p>}
        <p className="text-xs">{t(purpose + ".only")} {t("writer.cost")}</p>
        {busy ? <div className="flex flex-wrap items-center gap-2">
          <span role="status">{t(phase === "stopping" ? "writer.stopping" : "writer.running")}</span>
          <button type="button" data-short-stop className={button} onClick={stop} disabled={phase === "stopping"}>{t("writer.stop")}</button>
        </div> : <button type="button" data-suggest className={button + " bg-[var(--color-surface)]"}
          onClick={() => void ask()} disabled={!canSend}>{t("writer.ask")}</button>}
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
