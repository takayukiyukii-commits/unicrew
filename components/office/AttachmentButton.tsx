"use client";

import { ChatButton } from "./ChatHint";
import { AgentIcon } from "./AgentIcon";
import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";
import { draftLimit } from "@/lib/office/prompt-link";
import Image from "next/image";
import { WindowCrop } from "./WindowCrop";
import { playCaptureCue, type CaptureFeedback } from "@/lib/office/capture-feedback";
import { captureWindow, cropFile, captureError, shrinkImage, type Crop } from "@/lib/office/window-shot";
import { Paperclip, ScanLine, X } from "lucide-react";
import { addFiles, attachmentLimit, attachmentTarget, checkFileCount, fileTypes, pastedTextFile, type Attachment, type AttachmentSend } from "@/lib/office/attachments";
import { showToast } from "@/lib/toast";
import { useAttachmentInput, type Incoming } from "./useAttachmentInput";
import { commandInput } from "@/lib/office/composer-command";
import { useOfficeT } from "@/lib/office/i18n";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { findHiddenChars, stripHiddenChars } from "@/lib/hidden-chars";
import { isTauri } from "@/lib/tauri";
import { agentName, agentTitle } from "@/lib/office/agents";
import { askQuotes, dropAttachment, keptAgent, useKeptAttachment, type KeptAttachment } from "@/lib/office/attach-hold";
import { shownQuestionId } from "@/lib/office/ask-ui";

interface Props {
  office: Office;
  staff: Staff;
  run: OfficeRun;
  text: string;
  setText: (value: string) => void;
  send?: AttachmentSend;
  model?: string;
  windowCapture?: boolean;
  feedback?: CaptureFeedback;
}

export function AttachmentButton(props: Props) {
  const { t } = useOfficeT();
  const { office, staff, run, send, model } = props;
  const dialogId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  // 前に送った添付で、届いたか分からない・送らなかったもの（この会話・この相手の分だけ。アプリを閉じると消える）
  const kept = useKeptAttachment(office.id, staff.id, keptAgent(staff));
  const [preset, setPreset] = useState<KeptAttachment | null>(null);
  const target = attachmentTarget(office, staff.id, "subscription");
  const key = target && send && (!run.limitWait || run.limitWait.claimedAt)
    // 質問の行（現れた・答えた・入れ替わった）は数えない：取りまとめ役あての添付は、送る直前に入力欄の部品が
    // 表示している質問を照合して知らせる（窓の文と添付は残す）。質問以外の会話の進み・宛先・接続が変わったら送るのを止め、
    // 窓の文と添付は残したまま、本人が送信先と添付を確かめ直すまで送らない
    ? JSON.stringify([target, model, props.windowCapture, props.feedback, run.log.findLast((line) => line.kind !== "question")?.id,
      run.staff[staff.id]?.cliSessionId, run.busy]) : null;
  const dragging = useAttachmentInput(button, dialogId, (value) => {
    if (!review) {
      if (!key) return showToast(t(value.from === "long" ? "attach.longBlocked" : "attach.blocked"), "error");
      setPreset(null);
      setReview(key);
    }
    setIncoming(value);
  });
  if (!isTauri()) return null;
  return <>
    {dragging && key && !review && <div data-drop-here="" className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--crew-focus,var(--color-accent))] bg-[var(--crew-compose,var(--color-surface))] p-2 text-center font-semibold">
      {t("attach.drop")}
    </div>}
    <ChatButton ref={button} className={kept ? "relative" : ""} label={t(kept ? "attach.openKept" : "attach.open")}
      hint={!key ? t(kept ? "attach.keptBlocked" : "attach.blocked") : kept ? t("attach.openKept") : undefined} disabled={!key}
      data-attach="" data-attach-kept={kept ? kept.state : undefined} aria-controls={review ? dialogId : undefined} aria-haspopup="dialog"
      onClick={() => { setPreset(kept ?? null); setReview(key); }}>
      <Paperclip size={17} aria-hidden />
      {kept && <span aria-hidden className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-[var(--color-danger,#d33)]" />}
    </ChatButton>
    {review && <Review {...props} dialogId={dialogId} changed={review !== key} incoming={incoming} preset={preset}
      recheck={key ? () => setReview(key) : undefined} close={() => { setReview(null); setIncoming(null); setPreset(null); }} />}
  </>;
}

// 閉じたらファイルは破棄する。読み取りが後から終わっても、次の画面には持ち込まない。
// 会話が進んだ・宛先や接続が変わった・送れなかったときは、窓を開いたまま文と添付を残して送るのを止める。
// 本人が「確かめた」を押すと、その時点の送信先へ送れるようになる（自動では送り直さない）。
// 別の会話・別の相手へ移った、相手が消えたなどで窓を保てないときは、添付を外したことを知らせる。
// 前に送って届いたか分からない添付（preset）から開いたときは、本人が送信先と中身を確かめて「確かめた」を押すまで送らない。
function Review({ office, staff, run, text: draft, setText: setDraft, send, model, windowCapture, feedback, dialogId, changed, incoming, preset, recheck, close }: Props & {
  dialogId: string; changed: boolean; incoming: Incoming | null; preset: KeptAttachment | null; recheck?: () => void; close: () => void;
}) {
  const { t } = useOfficeT();
  const title = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Attachment[]>(() => preset ? [...preset.files] : []);
  // 残した文は、入力欄が空のときだけ入力欄に戻す（書きかけの別の文を上書きしない）
  const [keptText] = useState(() => preset && preset.text !== draft ? preset.text : "");
  const fromKept = useRef(!!preset);
  useEffect(() => { if (keptText && !draft.trim()) setDraft(keptText); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<"attach.file" | "attach.hidden" | ReturnType<typeof captureError> | null>(null);
  // 一度でも止めたら、元の状態に戻っても本人が確かめ直すまで送らない
  const [held, setHeld] = useState(!!preset);
  const home = useRef(office.id + "\n" + staff.id);
  const kept = useRef(0);
  const closing = useRef(false);
  const left = useRef("");
  const [note, setNote] = useState("");
  const pending = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [choosing, setChoosing] = useState(false);
  const [shot, setShot] = useState<HTMLCanvasElement>();
  const original = useRef<HTMLCanvasElement | null>(null);
  // 見えない文字を含む編集中の文は、取り消しても通常の送信欄には移さない。
  const [unchecked, setUnchecked] = useState<string | null>(null);
  const text = unchecked ?? draft;
  const setText = (next: string) => {
    if (findHiddenChars(next).length) return setUnchecked(next);
    setUnchecked(null);
    setDraft(next);
  };
  const command = staff.lead && !!commandInput(text);
  // 控えを送ったときに答えていた質問と、いま表示している質問が違えば、送る前に両方を名指しする（別の仕事の質問へ黙って渡さない）
  const shownAsk = staff.lead ? shownQuestionId(run) ?? null : null;
  const askMoved = !!preset?.ask && preset.ask.id !== shownAsk;
  const quotes = askQuotes(preset?.ask?.text ?? "", (shownAsk && run.asks?.find((a) => a.id === shownAsk)?.text) || "");
  const stopped = changed || held;
  useEffect(() => {
    // 読み込み中の添付も、外したら知らせる対象に数える。手元の控えから開いて中身が控えのままなら、外しても控えに残るので数えない
    const onlyKept = !!preset && !reading && files.length === preset.files.length && files.every((file, i) => file === preset.files[i]);
    kept.current = onlyKept ? 0 : files.length + (reading ? 1 : 0);
    left.current = t("attach.left");
  }, [files, reading, preset, t]);
  const hidden = findHiddenChars(text).length;
  const taking = choosing || !!shot;
  const ready = !hidden && !taking && !reading && !error && !stopped && !command && !!files.length && !!text.trim() && !!send;
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => {
      pending.current?.abort();
      if (original.current) original.current.width = 0;
      dialog.close();
      // 本人が閉じた・送った以外で窓が消えたら（別の会話へ移った・相手が消えたなど）、添付を外したことを知らせる
      if (!closing.current && kept.current) showToast(left.current, "error");
    };
  }, []);
  useLayoutEffect(() => {
    // 別の会話・別の相手の窓に、前の添付を持ち込まない
    if (home.current !== office.id + "\n" + staff.id) close();
  }, [office.id, staff.id, close]);
  useLayoutEffect(() => {
    // 宛先や接続・会話の進みが変わったら、撮影中の画像だけ捨てて送るのを止める。選んだ添付と文は残す。
    if (!changed) return;
    // 撮影した画像の取り込み中なら、その読み込みも終える（残った読み込み中の印で、確かめたあとに送れなくならないように）
    if (pending.current) setReading(false);
    pending.current?.abort();
    pending.current = null;
    if (original.current) original.current.width = 0;
    original.current = null;
    setShot(undefined);
    setChoosing(false);
    setHeld(true);
  }, [changed]);
  const confirm = () => {
    if (!recheck) return;
    recheck();
    setHeld(false);
    fromKept.current = false;
  };
  const forget = () => {
    if (preset) dropAttachment(preset.id);
    fromKept.current = false;
    setFiles([]);
    setHeld(false);
  };
  const stopCapture = () => {
    pending.current?.abort();
    pending.current = null;
    if (original.current) original.current.width = 0;
    original.current = null;
    setShot(undefined);
    setChoosing(false);
    setReading(false);
    setError(null);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const take = async () => {
    if (!windowCapture || stopped || reading || pending.current || files.length >= attachmentLimit) return;
    const controller = new AbortController();
    pending.current = controller;
    setChoosing(true);
    setError(null);
    try {
      const image = await captureWindow(controller.signal);
      if (controller.signal.aborted) { image.width = 0; return; }
      original.current = image;
      setShot(image);
      if (feedback?.sound) playCaptureCue(feedback.sound);
    } catch (e) {
      if (!controller.signal.aborted) {
        pending.current = null;
        setError(captureError(e));
        requestAnimationFrame(() => trigger.current?.focus());
      }
    } finally {
      if (!controller.signal.aborted) setChoosing(false);
    }
  };
  const addShot = async (area: Crop) => {
    const controller = pending.current;
    if (!controller || !shot || reading || stopped) return;
    setReading(true);
    setError(null);
    try {
      const file = await cropFile(shot, area, files.length + 1);
      if (controller.signal.aborted) return;
      const next = await addFiles(files, [file]);
      if (controller.signal.aborted) return;
      setFiles(next);
      stopCapture();
    } catch (e) {
      if (!controller.signal.aborted) setError(captureError(e));
    } finally {
      if (!controller.signal.aborted) setReading(false);
    }
  };
  const select = async (added: File[], message = "") => {
    if (pending.current || reading || !added.length || stopped) return;
    setReading(true);
    setError(null);
    setNote("");
    try {
      checkFileCount(files, added);
      const fitted: File[] = [];
      for (const file of added) fitted.push(await shrinkImage(file));
      setFiles(await addFiles(files, fitted));
      setNote([message, fitted.some((file, i) => file !== added[i]) && t("attach.shrunk")].filter(Boolean).join(" "));
    } catch (err) {
      const reason = err instanceof Error && err.name === "Error" ? err.message : "";
      setError(reason === "hidden" ? "attach.hidden" : reason === "size" ? "attach.size" : "attach.file");
    } finally {
      setReading(false);
    }
  };
  useEffect(() => {
    if (!incoming) return;
    if (incoming.from === "long") {
      void select([pastedTextFile(incoming.text, files)], t("attach.long", { n: incoming.text.length.toLocaleString() }));
    } else void select(incoming.files, t(incoming.from === "drop" ? "attach.dropped" : "attach.pasted"));
    // 受け取ったときに1回だけ読む。書きかけの編集や添付の増減では読み直さない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming]);
  const dismiss = () => {
    // 先に閉じて、呼び出したボタンへフォーカスを戻してから画面を外す。
    closing.current = true;
    pending.current?.abort();
    modal.current?.close();
    close();
  };
  const submit = () => {
    if (!ready) return;
    const result = send(text.trim(), files);
    // 送らずに知らせだけ出す（窓の文と添付は残す。確かめてもう一度押せば送れる）
    if (typeof result === "object") return setNote(result.notice);
    // 送れなかったら、窓の文と添付を残して止める（確かめ直すまで送らない）
    if (!result) return setHeld(true);
    // 残した添付から送り直したら、前の記録は外す（新しい依頼の控えは runner が作る）
    if (preset) dropAttachment(preset.id);
    setText("");
    dismiss();
  };
  const prefix = agentTitle(staff.provider) + " · ";
  const detail = model?.startsWith(prefix) ? model.slice(prefix.length) : model;
  const ai = agentName(office, staff) + (detail ? " · " + detail : "");
  return (
    <dialog ref={modal} id={dialogId} aria-labelledby={title} onCancel={(e) => { e.preventDefault(); if (taking) stopCapture(); else dismiss(); }}
      className="fixed inset-0 m-auto max-h-[92dvh] w-[min(540px,94vw)] max-w-none flex-col overflow-y-auto open:flex rounded-2xl bg-[var(--color-surface)] p-4 text-left text-sm leading-relaxed text-[var(--color-text)] shadow-xl backdrop:bg-black/25">
      <h2 id={title} className="break-words text-base font-semibold">{t(taking ? "attach.capture" : "attach.title")}</h2>
      <p className="my-1 break-words font-medium"><AgentIcon provider={staff.provider} />{t("attach.who", { ai })}</p>
      {!stopped && staff.lead && run.busy && <p data-attach-queue="" className="my-1 text-xs">{t("attach.waitHint")}</p>}
      {!stopped && staff.lead && !run.busy && run.log.some(m=>m.kind==="question"&&!m.answered) &&
        <p className="my-1 text-xs">{t("attach.answerHint")}</p>}
      {note && !taking && !stopped && <p role="status" data-attach-note="" className="my-1 rounded-lg bg-[var(--color-selection)] px-3 py-2">{note}</p>}
      {choosing && <div className="space-y-3 pt-2">
        <p role="status">{t("capture.wait")}</p>
        <button type="button" className="rounded-lg border px-3 py-2" onClick={stopCapture}>{t("setup.cancel")}</button>
      </div>}
      {shot && <WindowCrop image={shot} feedback={feedback} busy={reading} add={addShot} cancel={stopCapture} />}
      {stopped && !taking && <div role="alert" data-attach-held="" className="my-1 rounded-lg border border-[var(--color-border)] px-3 py-2 font-semibold">
        {fromKept.current && preset ? t(preset.state === "unknown" ? "attach.keptUnknown" : "attach.keptUnsent") + " " : ""}
        {fromKept.current && askMoved && preset?.ask ? <span data-attach-ask-moved="" className="block">{t("attach.keptAskMoved", {
          before: preset.ask.id ? preset.ask.text ? t("attach.keptAskAnswer", { question: quotes[0] }) : t("attach.keptAskClosed") : t("attach.keptAskNone"),
          now: shownAsk ? t("attach.keptAskAnswer", { question: quotes[1] }) : t("attach.keptAskNone"),
        })}</span> : null}
        {t(recheck ? "attach.held" : "attach.heldWait")}{" "}
        <button type="button" data-attach-recheck="" className="underline disabled:opacity-50" disabled={!recheck} onClick={confirm}>{t("attach.recheck")}</button>
        {fromKept.current && <>{" "}<button type="button" data-attach-forget="" className="underline" onClick={forget}>{t("attach.forget")}</button></>}
      </div>}
      {!!keptText && draft.trim() !== keptText.trim() && <details className="my-1 text-xs">
        <summary className="cursor-pointer underline">{t("attach.keptText")}</summary>
        <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all">{keptText}</pre>
      </details>}
      {!taking && <div className="min-h-0 overflow-y-auto px-1 pb-1">
        <label className="mt-3 block font-semibold">{t("attach.prompt")}
          <textarea aria-label={t("attach.prompt")} value={text} rows={3} maxLength={draftLimit(text.length)} onChange={(e) => setText(e.currentTarget.value)} disabled={stopped}
            className="mt-1 block w-full resize-y rounded-lg border border-[var(--color-border)] bg-transparent p-2 font-normal" />
        </label>
        {!!hidden && <p role="alert" className="font-semibold">
          {t("attach.invisible", { n: hidden })}{" "}
          <button type="button" className="underline" disabled={stopped}
            onClick={() => setText(stripHiddenChars(text))}>{t("attach.clean")}</button>
        </p>}
        {command && <p role="alert" className="font-semibold">{t("attach.command")}</p>}
        <input ref={picker} type="file" hidden multiple accept={fileTypes}
          onChange={(e) => {
            const added = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
            void select(added);
          }} />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" disabled={reading || stopped || files.length >= attachmentLimit} onClick={() => picker.current?.click()}
            className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 font-medium hover:bg-[var(--color-selection)] disabled:opacity-50">
            {t("attach.select")}
          </button>
          {windowCapture && <button type="button" data-capture="" ref={trigger} disabled={reading || files.length >= attachmentLimit}
            className="inline-flex max-w-full items-center gap-1 rounded-lg px-2 py-1.5 font-medium hover:bg-[var(--color-selection)] disabled:opacity-50"
            onClick={take}><ScanLine size={16} className="shrink-0" aria-hidden /><span className="break-words">{t("attach.capture")}</span>
          </button>}
          <span role="status" className="text-xs">{reading ? t("attach.reading") : files.length + " / " + attachmentLimit}</span>
        </div>
        <p className="mt-2 text-xs">{t("attach.max")}</p>
        {files.map((file, index) => (
          <div key={index + file.name} className="mt-2 rounded-lg border border-[var(--color-border)] px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 break-all font-semibold">{file.name}</span>
              <span className="text-xs">{Math.ceil(file.size / 1000)} KB</span>
              <button type="button" disabled={reading} aria-label={t("attach.remove", { name: file.name })}
                className="rounded p-1 hover:bg-[var(--color-selection)]" onClick={() => setFiles(files.filter((_, i) => i !== index))}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            {file.kind === "image" ? (
              <Image src={"data:" + file.mime + ";base64," + file.data} width={480} height={240} unoptimized
                className="mt-1 max-h-52 w-full object-contain" alt={file.name} />
            ) : (
              <details className="mt-1 text-xs">
                <summary className="cursor-pointer underline">{t("attach.review")}</summary>
                <pre className="mt-1 max-h-44 overflow-auto whitespace-pre-wrap break-all bg-[var(--color-surface)] p-2">{file.body}</pre>
              </details>
            )}
          </div>
        ))}
        <p className="mt-3 text-xs">{t("attach.disclose")} {t("attach.keep")}</p>
      </div>}
      {error && <p role="alert" className="mt-2 text-sm font-semibold">
        {t(error)}{" "}
        <button type="button" className="underline" onClick={() => setError(null)}>{t("attach.dismiss")}</button>
      </p>}
      {!taking && <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className="rounded-lg border px-3 py-2" onClick={dismiss}>{t("setup.cancel")}</button>
        <button type="button" data-attach-submit="" disabled={!ready} onClick={submit}
          className="rounded-lg bg-[var(--color-text)] px-4 py-2 font-semibold text-[var(--color-surface)] disabled:opacity-40">{t(staff.lead && run.busy ? "attach.waitSend" : "attach.send")}</button>
      </div>}
    </dialog>
  );
}
