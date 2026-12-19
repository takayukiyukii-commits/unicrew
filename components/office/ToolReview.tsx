"use client";

import Image from "next/image";
import { fileTypes } from "@/lib/office/attachments";
import { RATING_OPTIONS, type FeedbackRating } from "@/lib/feedback";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import type { ReviewTool, ToolReview } from "@/lib/office/tool-review";
import { grantReview, repeatable, sameReview, type SameReview } from "@/lib/office/same-review";

type Pending = { request: ToolReview; answer: (ok: boolean, repeat?: boolean) => void; sequence: number };
const label = { share: "toolReview.share", change: "toolReview.change", send: "toolReview.send",
  run: "toolReview.run", remove: "toolReview.remove", pick: "toolReview.pick", private: "toolReview.private.confirm" } as const;

function PrivateField({ request, answer }: Pending) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const guard = useRef(false);
  const [phase, setPhase] = useState<"empty"|"filled"|"busy"|"failed">("empty");
  useEffect(() => {
    const input = field.current!;
    return () => { input.value = ""; };
  }, []);
  function cancel() {
    if (field.current) field.current.value = "";
    answer(false);
  }
  async function deliver() {
    if (guard.current || !field.current?.value || !request.entry) return;
    if (!request.current() || Date.now() >= request.expires) return cancel();
    guard.current = true;
    const value = field.current.value;
    field.current.value = "";
    setPhase("busy");
    try {
      if (await request.entry.deliver(value)) { answer(true); return; }
    } catch {
      console.warn("専用欄からの受け渡しを確認できませんでした。値は記録しません。");
    }
    setPhase("failed");
  }
  return <>
    <input ref={field} className="mt-3 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
      type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false} maxLength={512}
      aria-label={request.title} disabled={phase === "busy" || phase === "failed"}
      onChange={(e) => setPhase(e.currentTarget.value ? "filled" : "empty")}
      onPaste={(e) => e.stopPropagation()} onCopy={(e) => e.preventDefault()} onCut={(e) => e.preventDefault()} />
    {phase === "failed" && <p className="mt-2" role="alert">{t("toolReview.private.failed")}</p>}
    <div className="mt-4 flex flex-wrap justify-end gap-3">
      <button type="button" disabled={phase === "busy"} onClick={cancel} className="rounded-lg border px-4 py-2">{t("common.cancel")}</button>
      <button type="button" disabled={phase !== "filled"} data-approve-tool="" onClick={() => void deliver()}
        className="rounded-lg bg-[var(--color-accent)] px-4 py-2 text-[var(--color-accent-text,white)] disabled:opacity-50">
        {t(request.entry?.destination === "pdf" ? "doc.unlock" : "toolReview.private.confirm")}
      </button>
    </div>
  </>;
}

function Decision({ item }: { item: Pending }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const { request, answer } = item;
  const [picked, setPicked] = useState<File | null>(null);
  const [rating, setRating] = useState<FeedbackRating>();
  const [repeat,setRepeat]=useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // マウスや Enter を押し続けているとき、初期選択は取り消し側。
    el.querySelector("button")?.focus();
    const timer = window.setInterval(() => {
      if (!request.current() || Date.now() >= request.expires) answer(false);
    }, 500);
    return () => { window.clearInterval(timer); el.close(); };
  }, [request, answer]);
  return <dialog ref={dialog} aria-labelledby={title} data-tool-review={request.action}
    className="m-auto max-h-[90dvh] w-[min(38rem,94vw)] rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 text-sm text-[var(--color-text)] shadow-xl backdrop:bg-black/40"
    onCancel={(e) => { e.preventDefault(); answer(false); }} onKeyDown={(e) => e.stopPropagation()}>
    <p className="mb-1 break-words text-xs">{request.provider} · {request.action}</p>
    <h2 className="text-base font-semibold" id={title}>{request.title}</h2>
    <p className="my-2">{t("toolReview." + request.purpose + "Hint")}</p>
    <pre dir="ltr" className="max-h-[45dvh] overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--color-border)] p-3 text-sm [overflow-wrap:anywhere] [unicode-bidi:plaintext]">{request.detail}</pre>
    {request.rate && <>
      <p className="my-2 text-xs">{t("toolReview.feedbackPrivacy")}</p>
      <label className="block">{t("feedback.ratingLabel")}
        <select required data-feedback-rating="" value={rating ?? ""} className="m-2 max-w-full rounded border bg-[var(--color-surface)] p-2"
          onChange={(e) => setRating(RATING_OPTIONS.find((opt) => opt.id === e.target.value)?.id)}>
          <option value="">{t("toolReview.feedbackRate")}</option>
          {RATING_OPTIONS.map((opt, i) => <option key={opt.id} value={opt.id}>{i+1} · {t("toolReview.rating."+opt.id)}</option>)}
        </select>
      </label>
    </>}
    {request.choose && <input type="file" className="my-3 max-w-full" aria-label={request.title} accept={fileTypes}
      onChange={(e) => setPicked(e.currentTarget.files?.[0] ?? null)} />}
    {request.files?.map((file, i) => <details key={i} open className="mt-2 rounded-lg border border-[var(--color-border)] p-2">
      <summary className="break-all">{file.name} ({file.size} B)</summary>
      {file.kind === "image" ? <Image unoptimized width={480} height={240} className="h-auto max-w-full object-contain"
        alt={file.name} src={"data:" + file.mime + ";base64," + file.data} /> :
        <pre className="max-h-[35dvh] overflow-auto whitespace-pre-wrap text-xs [overflow-wrap:anywhere] [unicode-bidi:plaintext]">{file.body}</pre>}
    </details>)}
    {repeatable(request) && <label className="mt-3 flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1 shrink-0" checked={repeat} data-same-review=""
        onChange={e=>setRepeat(e.currentTarget.checked)}/>
      <span>{t("toolReview.remember")}<small className="mt-1 block">{t("toolReview.rememberHint")}</small></span>
    </label>}
    {request.entry ? <PrivateField {...item} /> : <div className="mt-4 flex flex-wrap justify-end gap-3">
      <button type="button" onClick={() => answer(false)} className="rounded-lg border border-[var(--color-border)] px-4 py-2">{t("common.cancel")}</button>
      <button type="button" data-approve-tool="" disabled={(!!request.choose && !picked) || (!!request.rate && !rating)}
        onClick={() => { request.choose?.(picked); if (rating) request.rate?.(rating); answer(true,repeat); }}
        className="rounded-lg bg-[var(--color-accent)] px-4 py-2 font-medium text-[var(--color-accent-text,white)]">{t(label[request.purpose])}</button>
    </div>}
  </dialog>;
}

export function useToolReview(active: boolean,officeId?:string|null) {
  const {t}=useTranslation();
  const [pending, setPending] = useState<Pending | null>(null);
  const saved=useRef<SameReview|null>(null);
  const [notice,setNotice]=useState<SameReview|null>(null);
  const clear=useCallback(()=>{
    saved.current=null;
    setNotice(null);
  },[]);
  const held = useRef<Pending | null>(null);
  const sequence = useRef(0);
  const ready = useRef(active);
  ready.current = active;
  useEffect(() => () => { held.current?.answer(false); clear(); }, [active,officeId,clear]);
  useEffect(()=>{
    if (!notice) return;
    const tick=window.setInterval(()=>{
      if (saved.current===notice && (Date.now()>=notice.until || !notice.live())) clear();
    },1500);
    return ()=>window.clearInterval(tick);
  },[notice,clear]);
  const review = useCallback<ReviewTool>((request) => new Promise((resolve) => {
    if (held.current || !ready.current || !request.current() || Date.now() >= request.expires ||
        document.querySelector("dialog[open]")) { resolve(false); return; }
    if (sameReview(saved.current,request)) { resolve(true); return; }
    if (saved.current?.action===request.action) clear();
    const item: Pending = { request, sequence: ++sequence.current, answer: (ok,repeat) => {
      if (held.current !== item) return;
      held.current = null;
      setPending(null);
      const approved=ok && ready.current && Date.now() < request.expires && request.current();
      if (approved && repeat) {
        const grant=grantReview(request);
        saved.current=grant;
        setNotice(grant);
      }
      resolve(approved);
    } };
    held.current = item;
    setPending(item);
  }), [clear]);
  const sharing = notice && active && notice.officeId===officeId &&
    <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs" data-review-active={notice.action}>
      <span>{t(notice.action==="worktree_status"?"toolReview.sameStatus":"toolReview.sameList",{provider:notice.provider})}</span>
      <button type="button" onClick={clear} className="rounded-md px-2 py-1 font-semibold underline">{t("toolReview.stopSharing")}</button>
    </div>;
  return { review, sharing, view: pending && <Decision key={pending.sequence} item={pending} /> };
}
