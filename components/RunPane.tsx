"use client";

/**
 * RUNner の仕事を映す「読むだけのペイン」。RUNner が依頼を始めたら、オフィスの見張りがターミナルに開く。
 * - AI が何をしているか（文・使った道具）を、記録（.run-runner.log）の末尾から2秒ごとに映す。AI には何も打ち込まない
 * - ［止める］［追加の指示］は、ランナーの受け箱（<作業の置き場>/.run-control/<ゴール8桁>/）に1件1ファイル置く。
 *   ランナーが拾って RUNner に送り、送れたら消す＝消えたら「届けました」
 * - 受け箱を読むのは依頼が動いている間だけ。終わったあとは、RUNner の画面で返事をするよう案内する
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { RUN_LOG_NAME, RUN_SITE_URL, RUN_TAIL_BYTES } from "@/lib/office/run-link";
import { requestResumePane, resumeCommand, RUN_ENTER_MAX_BYTES, sessionFromRunLog } from "@/lib/office/run-resume";
import { controlBody, controlPath, controlTempName, newControlId, noteOutcome, RUN_NOTE_MAX, runLogView, type RunView } from "@/lib/office/run-view";
import { openExternal } from "@/lib/preview-window";
import { fileTail, fsRename, pathExists, writeTextFile } from "@/lib/tauri";
import { showToast } from "@/lib/toast";

interface Sent {
  id: string;
  path: string;
  kind: "stop" | "note";
  text: string;
  /** 受け箱から消えた（届いたかどうかは記録の pc.note で決める＝noteOutcome） */
  gone: boolean;
}

export default function RunPane({ goalKey, folder, title }: { goalKey: string; folder: string; title: string }) {
  const { t } = useTranslation();
  const [view, setView] = useState<RunView | null>(null);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState<Sent[]>([]);
  const [stopArmed, setStopArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const sentRef = useRef(sent);
  sentRef.current = sent;
  const listRef = useRef<HTMLDivElement>(null);
  const log = `${folder}/${RUN_LOG_NAME}`;

  // 記録の末尾と、受け箱に置いた物が消えたか（届いたか）を2秒ごとに見る
  useEffect(() => {
    let alive = true;
    let reading = false;
    const tick = async () => {
      if (reading) return;
      reading = true;
      try {
        const tail = (await fileTail(log, RUN_TAIL_BYTES))?.text ?? "";
        const v = runLogView(tail);
        if (!alive) return;
        setView(v);
        const pending = sentRef.current.filter((s) => !s.gone);
        if (pending.length === 0) return;
        const gone = new Set<string>();
        for (const s of pending) if (!(await pathExists(s.path))) gone.add(s.id);
        if (!alive || gone.size === 0) return;
        setSent((prev) => prev.map((s) => (gone.has(s.id) ? { ...s, gone: true } : s)));
      } catch {
        // 読めなかった：次の回でまた読む
      } finally {
        reading = false;
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 2000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [log]);

  // 新しい行が来たら下へ送る（読み返している最中＝下の端にいないときは動かさない）
  const lineCount = view?.lines.length ?? 0;
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  }, [lineCount]);

  const put = useCallback(
    async (req: { stop: true } | { note: string }): Promise<boolean> => {
      const id = newControlId();
      const path = controlPath(folder, goalKey, id);
      const body = controlBody(req);
      const temp = controlTempName(id);
      if (!path || !body || !temp) return false;
      try {
        // 書き切ってから名前を付け替える（書きかけをランナーに読ませない）
        const tempPath = path.replace(/[^/]+$/, temp);
        await writeTextFile(tempPath, body);
        await fsRename(tempPath, `${id}.json`);
      } catch {
        showToast(t("runPane.putFailed"), "error");
        return false;
      }
      setSent((prev) => [...prev.slice(-9), { id, path, kind: "stop" in req ? "stop" : "note", text: "note" in req ? req.note.trim() : "", gone: false }]);
      return true;
    },
    [folder, goalKey, t],
  );

  const stop = useCallback(async () => {
    if (!stopArmed) {
      setStopArmed(true);
      window.setTimeout(() => setStopArmed(false), 4000);
      return;
    }
    setStopArmed(false);
    setBusy(true);
    await put({ stop: true });
    setBusy(false);
  }, [put, stopArmed]);

  const sendNote = useCallback(async () => {
    const text = note.trim();
    if (!text || busy) return;
    setBusy(true);
    if (await put({ note: text })) setNote("");
    setBusy(false);
  }, [busy, note, put]);

  const enter = useCallback(async () => {
    const found =
      sessionFromRunLog((await fileTail(log, RUN_TAIL_BYTES))?.text ?? "") ??
      sessionFromRunLog((await fileTail(log, RUN_ENTER_MAX_BYTES))?.text ?? "");
    const command = found ? resumeCommand(found) : null;
    if (!command) {
      showToast(t("runPane.enterNoSession"), "error");
      return;
    }
    if (!requestResumePane({ cwd: folder, command, label: goalKey })) showToast(t("runPane.enterNotReady"), "error");
  }, [folder, goalKey, log, t]);

  const running = !!view?.running;
  const stopping = running && sent.some((s) => s.kind === "stop");
  const state = !view ? "loading" : stopping ? "stopping" : view.state;
  const shownTitle = view?.title || title || goalKey;

  return (
    <div className="h-full flex flex-col bg-white text-[13px] text-slate-800">
      <div className="px-3 py-2 border-b border-slate-200 flex items-center gap-2 min-w-0">
        <span className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold bg-indigo-50 text-indigo-700">RUNner</span>
        <span className="truncate font-semibold" title={shownTitle}>{shownTitle}</span>
        <span className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold ${state === "working" || state === "stopping" ? "bg-emerald-50 text-emerald-700" : state === "waiting" ? "bg-amber-50 text-amber-800" : state === "failed" ? "bg-red-50 text-red-700" : "bg-slate-100 text-slate-600"}`}>
          {t(`runPane.state.${state}`)}
        </span>
      </div>

      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-1 font-mono text-[12px] leading-relaxed">
        {!view || view.lines.length === 0 ? (
          <p className="text-slate-500 font-sans">{t("runPane.empty")}</p>
        ) : (
          view.lines.map((l, i) => (
            <p key={i} className={l.kind === "start" ? "font-sans font-semibold text-indigo-700 pt-1" : l.kind === "end" ? "font-sans text-slate-500 pb-1" : l.kind === "tool" ? "text-slate-500" : "text-slate-800 whitespace-pre-wrap"}>
              {l.kind === "start" ? t("runPane.lineStart", { title: l.text || goalKey }) : l.kind === "end" ? (["done", "waiting", "stopped"].includes(l.text) ? t(`runPane.lineEnd.${l.text}`) : t("runPane.lineEnd.failed", { reason: l.text })) : l.kind === "tool" ? `▸ ${l.text}` : l.text}
            </p>
          ))
        )}
      </div>

      {sent.length > 0 && (
        <ul className="px-3 py-1.5 border-t border-slate-100 space-y-0.5 text-[12px]">
          {sent.slice(-3).map((s) => {
            const o = noteOutcome(s.id, s.gone, view);
            const key = o === "missed" ? "runPane.sentMissed" : o === "stopped" ? "runPane.sentDropped" : o === "refused" ? "runPane.sentRefused" : o === "not_sent" ? "runPane.sentNotSent" : o === "delivered" ? (s.kind === "stop" ? "runPane.sentStopDone" : "runPane.sentNoteDone") : "runPane.sentWaiting";
            return (
              <li key={s.id} className={o !== "delivered" && o !== "waiting" ? "text-red-600" : o === "delivered" ? "text-emerald-700" : "text-slate-500"}>
                {t(key, { text: s.text.slice(0, 30) })}
              </li>
            );
          })}
        </ul>
      )}

      <div className="px-3 py-2 border-t border-slate-200 bg-slate-50">
        {running ? (
          <div className="flex items-end gap-2">
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, RUN_NOTE_MAX))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void sendNote();
                }
              }}
              rows={2}
              placeholder={t("runPane.notePlaceholder")}
              aria-label={t("runPane.notePlaceholder")}
              className="flex-1 min-w-0 resize-none rounded border border-slate-300 bg-white px-2 py-1 text-[12.5px] focus:outline-none focus:border-indigo-400"
            />
            <div className="flex flex-col gap-1 shrink-0">
              <button type="button" onClick={() => void sendNote()} disabled={busy || !note.trim()} className="rounded bg-indigo-600 px-3 py-1 text-[12px] font-semibold text-white disabled:opacity-40" title={t("runPane.noteHint")}>
                {t("runPane.noteSend")}
              </button>
              <button type="button" onClick={() => void stop()} disabled={busy || stopping} className={`rounded px-3 py-1 text-[12px] font-semibold border ${stopArmed ? "bg-red-600 border-red-600 text-white" : "bg-white border-red-300 text-red-600"} disabled:opacity-40`} title={t("runPane.stopHint")}>
                {stopArmed ? t("runPane.stopConfirm") : t("runPane.stop")}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-600">
            <span className="flex-1 min-w-[12em]">{t(view?.state === "waiting" ? "runPane.afterWaiting" : "runPane.afterDone")}</span>
            <button type="button" onClick={() => void openExternal(RUN_SITE_URL).catch(() => {})} className="rounded border border-indigo-300 bg-white px-3 py-1 font-semibold text-indigo-700">
              {t("runPane.openRunner")}
            </button>
            {view && view.state !== "idle" && (
              <button type="button" onClick={() => void enter()} className="rounded border border-amber-300 bg-amber-50 px-3 py-1 font-semibold text-amber-800" title={t("runPane.enterHint")}>
                {t("runPane.enter")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
