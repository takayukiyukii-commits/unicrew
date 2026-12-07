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
import { clockOf, controlBody, controlPath, controlTempName, latestRunOpen, newControlId, noteOutcome, RUN_NOTE_MAX, runLogView, runTakesNote, type RunView } from "@/lib/office/run-view";
import { enterMark, markEntered } from "@/lib/office/run-done";
import { writeDoneHowto } from "@/lib/office/run-done-io";
import { openExternal, openPreviewWindow } from "@/lib/preview-window";
import { previewLabel, runPreviews, type RunPreview } from "@/lib/office/run-preview";
import { fileTail, fsRename, pathExists, writeTextFile } from "@/lib/tauri";
import { showToast } from "@/lib/toast";
import { registerPttTarget } from "@/lib/push-to-talk";

interface Sent {
  id: string;
  path: string;
  kind: "stop" | "note";
  text: string;
  /** 受け箱から消えた（届いたかどうかは記録の pc.note で決める＝noteOutcome） */
  gone: boolean;
  /** 置いたときに動いていた依頼（止めるの「止めています」は、この依頼の間だけ） */
  runId: string | null;
  /** 置いた時刻（受け取り役がなかなか拾わないときに知らせる） */
  at: number;
}

/** 受け取り役は2秒ごとに受け箱を見る。これだけ待っても残っていたら「拾っていない」と知らせる */
const SENT_SLOW_MS = 30_000;
/** 動いているのに記録がこれだけ書き足されなければ、様子を確かめるよう知らせる */
const STALE_MS = 10 * 60_000;

export default function RunPane({ goalKey, folder, title }: { goalKey: string; folder: string; title: string }) {
  const { t } = useTranslation();
  const [view, setView] = useState<RunView | null>(null);
  const viewRef = useRef<RunView | null>(null);
  /** AI が作ったページ（開発中のサイトの URL・書いた .html）＝［見る］で UNICREW のプレビューの窓に開く */
  const [previews, setPreviews] = useState<RunPreview[]>([]);
  const previewsRef = useRef<RunPreview[]>([]);
  /** 前の回に読んだときの記録の大きさ（あいだの区切りを読み逃したかを見る） */
  const lastSizeRef = useRef(0);
  const [readFailed, setReadFailed] = useState(false);
  const [modifiedMs, setModifiedMs] = useState(0);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState<Sent[]>([]);
  /** ［止める］を1回押した依頼（2回目で止める）。別の依頼に変わったら取り消す */
  const [stopArmed, setStopArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tRef = useRef(t);
  tRef.current = t;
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
        const got = await fileTail(log, RUN_TAIL_BYTES);
        if (!alive) return;
        // 読めなかったときは、空の記録として扱わない（「終わりました」と誤って案内しない）。前の表示のまま知らせる
        setReadFailed(!got);
        if (got) {
          // 前の回から末尾の読み幅より多く書き足された（または記録が切り詰められた）＝あいだの区切りを読み逃したかもしれない。
          // そのときは前の依頼を引き継がない（別の依頼に変わっていたのに前の依頼として止める・映すのを防ぐ）
          const prevSize = lastSizeRef.current;
          const grew = got.size - prevSize;
          // 最初の1回も、記録が末尾の読み幅より長ければ広く読む（RUNner の画面で前の一覧から開き直したとき、
          // 長く動いている仕事の始まりが末尾に無く「終わった」と誤って出していた・監査 第4回）
          const missed = prevSize > 0 ? grew > RUN_TAIL_BYTES || grew < 0 : got.size > RUN_TAIL_BYTES;
          lastSizeRef.current = got.size;
          let v: RunView;
          if (missed) {
            // 依頼の状態は広く読み直して決める（前の依頼を引き継がない）。届いた／断られた指示の結果は持ち越す
            setStopArmed(null);
            const wide = await fileTail(log, RUN_ENTER_MAX_BYTES);
            if (!alive) return;
            // 読み直した範囲に区切りが無ければ、前の依頼のまま（2秒で 4MB を超えて増えない限り、別の依頼は始まっていない）。
            // 記録が作り直された・読み直せなかったときは、前の依頼は引き継がず、指示の結果だけ持ち越す
            const prev = viewRef.current;
            // 🚨 判定は読み直した時点の大きさで（読み直すまでに足された分も含めて、前の回の位置から後ろを全部読めているか）
            const keepRun = !!wide && got.size >= prevSize && wide.size >= got.size && wide.size - prevSize <= new TextEncoder().encode(wide.text).length;
            if (wide) lastSizeRef.current = wide.size;
            const carry: RunView | null = !prev ? null : keepRun ? prev : { title: null, runId: null, state: "idle", running: false, lines: [], notes: prev.notes, reason: null, code: null, target: "pc", given: prev.given };
            v = runLogView(wide?.text ?? got.text, carry);
            previewsRef.current = runPreviews(wide?.text ?? got.text, folder, keepRun ? previewsRef.current : []);
          } else {
            v = runLogView(got.text, viewRef.current);
            previewsRef.current = runPreviews(got.text, folder, previewsRef.current);
          }
          setPreviews(previewsRef.current);
          viewRef.current = v;
          setView(v);
          setModifiedMs(got.modified_ms);
        }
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
  }, [log, folder]);

  // 別の依頼に変わったら、1回目の［止める］を取り消す（前の依頼への確認で次の依頼を止めない）
  const currentRunId = view?.runId ?? null;
  useEffect(() => {
    setStopArmed((armed) => (armed && armed !== currentRunId ? null : armed));
  }, [currentRunId]);

  // 新しい行が来たら下へ送る（読み返している最中＝下の端にいないときは動かさない）
  const lineCount = view?.lines.length ?? 0;
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  }, [lineCount]);

  const put = useCallback(
    async (req: { stop: true } | { note: string; runId?: string | null }): Promise<boolean> => {
      const id = newControlId();
      const path = controlPath(folder, goalKey, id);
      // 追加の指示には、いま見ている回の番号を付ける（右Alt は押したときの回）
      const body = controlBody("note" in req ? { note: req.note, runId: req.runId !== undefined ? req.runId : viewRef.current?.runId ?? null } : req);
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
      setSent((prev) => [...prev.slice(-9), { id, path, kind: "stop" in req ? "stop" : "note", text: "note" in req ? req.note.trim() : "", gone: false, runId: viewRef.current?.runId ?? null, at: Date.now() }]);
      return true;
    },
    [folder, goalKey, t],
  );

  const stop = useCallback(async () => {
    const runId = viewRef.current?.runId ?? null;
    if (!runId || stopArmed !== runId) {
      setStopArmed(runId);
      window.setTimeout(() => setStopArmed((armed) => (armed === runId ? null : armed)), 4000);
      return;
    }
    setStopArmed(null);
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
    const tailGot = await fileTail(log, RUN_TAIL_BYTES);
    const tail = tailGot?.text ?? "";
    // 入る直前に、記録でいちばん新しい依頼が終わっているかを確かめる（動いている会話に入らない）
    let wide: string | null = null;
    let open = latestRunOpen(tail);
    if (open === null) {
      wide = (await fileTail(log, RUN_ENTER_MAX_BYTES))?.text ?? "";
      open = latestRunOpen(wide);
    }
    if (open) {
      showToast(t("runPane.enterBusy"), "error");
      return;
    }
    const found = sessionFromRunLog(tail) ?? sessionFromRunLog(wide ?? (await fileTail(log, RUN_ENTER_MAX_BYTES))?.text ?? "");
    if (!found) {
      showToast(t("runPane.enterNoSession"), "error");
      return;
    }
    // 終わったら RUNner に終了を書き込むための指示を作業フォルダに置き、会話に渡す（置けなければ指示なしで開く）
    const howto = await writeDoneHowto(folder, goalKey);
    const command = resumeCommand(found, howto);
    if (!command) {
      showToast(t("runPane.enterNoSession"), "error");
      return;
    }
    if (!requestResumePane({ cwd: folder, command, label: goalKey })) {
      showToast(t("runPane.enterNotReady"), "error");
      return;
    }
    // 入ったときの記録の大きさを覚える（この後ろに依頼が始まったら、メモは送らない）
    if (howto && tailGot) markEntered(goalKey, enterMark(tailGot.text, tailGot.size), folder);
  }, [folder, goalKey, log, t]);

  const running = !!view?.running;
  // 押して話す（右Alt・2026-12-05）の送り先：動いている仕事へ［追加の指示］として送る（送らない指定なら欄に入れるだけ）。動いていなければ受けない
  const pttRef = useRef({ running, busy, put });
  /** 追加の指示の欄（右Alt を1回押す形で、話した言葉を直接入れる先・2026-12-07） */
  const noteBoxRef = useRef<HTMLTextAreaElement | null>(null);
  pttRef.current = { running, busy, put };
  useEffect(
    () =>
      registerPttTarget(`run:${goalKey}`, "run", async (text, send, mark) => {
        const cur = pttRef.current;
        if (!cur.running) return false;
        // 会話の AI の依頼は、この PC のランナーが読まない＝［追加の指示］のボタンと同じく受けない（監査 r15-1）
        if (!runTakesNote(viewRef.current)) return false;
        // 話している間に仕事の回が変わった（前の回が終わり、次の回が始まった）＝前の回への指示を次の回に渡さない（監査 ptt-r1）
        if ((viewRef.current?.runId ?? null) !== mark) return "changed";
        const v = text.trim().slice(0, RUN_NOTE_MAX);
        if (!send || cur.busy) {
          setNote((prev) => (prev.trim() ? `${prev.trim()} ${v}` : v).slice(0, RUN_NOTE_MAX));
          return "inserted";
        }
        setBusy(true);
        const ok = await cur.put({ note: v, runId: typeof mark === "string" ? mark : null });
        setBusy(false);
        return ok;
      }, () => viewRef.current?.runId ?? null, () => {
        // 送り先の名前に仕事の題を出す（ほかの仕事のペインと区別できるように・利用者のふりの回 F6）
        const name = (viewRef.current?.title || "").trim();
        return name ? tRef.current("ptt.target.runNamed", { title: name.length > 24 ? `${name.slice(0, 24)}…` : name }) : null;
      }, () => pttRef.current.busy, () => {
        // 右Alt を1回押す形（Windows の音声入力）：追加の指示の欄に焦点を当てる。欄が出ていない（仕事が動いていない・会話の AI の依頼）なら当てない
        const box = noteBoxRef.current;
        if (!box || !box.isConnected) return false;
        box.focus();
        return document.activeElement === box;
      }),
    [goalKey],
  );
  // 「止めています」は、いま動いている依頼に［止める］を置いたときだけ（前の依頼の分を持ち越さない）
  const stopping = running && sent.some((s) => s.kind === "stop" && s.runId === view?.runId);
  const now = Date.now();
  const stale = running && modifiedMs > 0 && now - modifiedMs > STALE_MS;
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
            <p key={i} className={l.kind === "start" ? "font-sans font-semibold text-indigo-700 pt-1" : l.kind === "end" ? "font-sans text-slate-500 pb-1" : l.kind === "tool" ? "text-slate-500" : l.kind === "info" ? "font-sans text-sky-800" : "text-slate-800 whitespace-pre-wrap"}>
              {l.kind === "start" ? t("runPane.lineStart", { title: l.text || goalKey }) : l.kind === "end" ? (["done", "waiting", "stopped"].includes(l.text) ? t(`runPane.lineEnd.${l.text}`) : /^code:-?\d+$/.test(l.text) ? t("runPane.lineEnd.failedCode", { code: l.text.slice(5) }) : t("runPane.lineEnd.failed", { reason: l.text })) : l.kind === "tool" ? `▸ ${l.text}` : l.kind === "info" ? `• ${t(`runPane.info.${l.text}`, l.params ?? {})}` : l.text}
            </p>
          ))
        )}
      </div>

      {previews.length > 0 && (
        <div className="px-3 py-1.5 border-t border-slate-200 bg-sky-50 flex flex-wrap items-center gap-1.5 text-[12px]" title={t("runPane.previewHint")}>
          <span className="text-slate-600 shrink-0">{t("runPane.previewTitle")}</span>
          {previews.map((p) => (
            <button
              key={p.kind === "url" ? p.url : p.file}
              type="button"
              onClick={() => void openPreviewWindow(p.kind === "url" ? { url: p.url } : { file: p.file }).catch(() => showToast(t("runPane.previewFailed"), "error"))}
              className="rounded border border-sky-300 bg-white px-2 py-0.5 font-semibold text-sky-800 hover:bg-sky-100 max-w-[18em] truncate"
            >
              {t("runPane.previewOpen", { name: previewLabel(p) })}
            </button>
          ))}
        </div>
      )}

      {(readFailed || stale) && (
        <p className="px-3 py-1.5 border-t border-amber-200 bg-amber-50 text-[12px] text-amber-900">
          {readFailed ? t("runPane.readFailed") : t("runPane.stale", { min: String(Math.floor((now - modifiedMs) / 60_000)) })}
        </p>
      )}

      {sent.length > 0 && (
        <ul className="px-3 py-1.5 border-t border-slate-100 space-y-0.5 text-[12px]">
          {sent.slice(-3).map((s) => {
            const o = noteOutcome(s.id, s.gone, view);
            const slow = o === "waiting" && running && now - s.at > SENT_SLOW_MS;
            // AI が受け取った時刻（ランナー 0.8.8〜の note.given）があれば、それを出す（「RUNner に届けた」と「AI が受け取った」を分ける・段4）
            const gotAt = s.kind === "note" && view?.given[s.id] ? clockOf(view.given[s.id]) : "";
            const key = gotAt ? "runPane.sentNoteGiven" : o === "missed" ? "runPane.sentMissed" : o === "stopped" ? "runPane.sentDropped" : o === "refused" ? "runPane.sentRefused" : o === "not_sent" ? "runPane.sentNotSent" : o === "delivered" ? (s.kind === "stop" ? "runPane.sentStopDone" : "runPane.sentNoteDone") : slow ? "runPane.sentSlow" : "runPane.sentWaiting";
            return (
              <li key={s.id} className={o !== "delivered" && o !== "waiting" ? "text-red-600" : o === "delivered" ? "text-emerald-700" : "text-slate-500"}>
                {t(key, { text: s.text.slice(0, 30), at: gotAt })}
              </li>
            );
          })}
        </ul>
      )}

      <div className="px-3 py-2 border-t border-slate-200 bg-slate-50">
        {running && view?.target === "chat" ? (
          // 会話の AI が開いた依頼：この PC のランナーは進めない＝受け箱は読まれない。指示はその会話か RUNner の画面で（段4）
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-600">
            <span className="flex-1 min-w-[12em]">{t("runPane.chatHint")}</span>
            <button type="button" onClick={() => void openExternal(RUN_SITE_URL).catch(() => {})} className="rounded border border-indigo-300 bg-white px-3 py-1 font-semibold text-indigo-700">
              {t("runPane.openRunner")}
            </button>
          </div>
        ) : running ? (
          <div className="flex items-end gap-2">
            <textarea
              ref={noteBoxRef}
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
              <button type="button" onClick={() => void stop()} disabled={busy || stopping} className={`rounded px-3 py-1 text-[12px] font-semibold border ${stopArmed && stopArmed === view?.runId ? "bg-red-600 border-red-600 text-white" : "bg-white border-red-300 text-red-600"} disabled:opacity-40`} title={t("runPane.stopHint")}>
                {stopArmed && stopArmed === view?.runId ? t("runPane.stopConfirm") : t("runPane.stop")}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-600">
            <span className="flex-1 min-w-[12em]">{t(view?.state === "waiting" ? "runPane.afterWaiting" : view?.state === "failed" ? "runPane.afterFailed" : "runPane.afterDone")}</span>
            <button type="button" onClick={() => void openExternal(RUN_SITE_URL).catch(() => {})} className="rounded border border-indigo-300 bg-white px-3 py-1 font-semibold text-indigo-700">
              {t("runPane.openRunner")}
            </button>
            {view && view.state !== "idle" && view.target !== "chat" && (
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
