"use client";

/**
 * AIオフィスの画面全体。会社を選ぶ・作る → 部屋を出す → 指示を送る、までをまとめる。
 *
 * 状態の持ち方:
 * - 会社の名簿（offices）と、選んでいる会社の「いま」（run）をここで持ち、変わるたびに保存する
 * - AI とのやり取りは OfficeRunner に任せる（ここは画面だけ）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OfficeAvatarContext } from "./OfficeCrew";
import OfficeScene from "@/components/office/OfficeScene";
import { CompanyPanel, OfficeSetup, StaffPanel, newStaff } from "@/components/office/OfficeDialogs";
import { BossDesk, OfficeBoard, OfficeSide, OfficeTopBar } from "@/components/office/OfficePanels";
import { autoLevelOf, emptyRun, reconcileRun, canTakeInstruction } from "@/lib/office/engine";
import { registerBossReceiver } from "@/lib/office/boss-bus";
import { useOfficeT } from "@/lib/office/i18n";
import { layoutOffice } from "@/lib/office/layout";
import { OfficeRunner } from "@/lib/office/runner";
import { brokenStores, deleteRun, loadActiveOfficeId, loadOffices, loadRun, saveActiveOfficeId, saveOffices, saveRun } from "@/lib/office/store";
import { officeTheme } from "@/lib/office/themes";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import { openExternal, openPreviewWindow } from "@/lib/preview-window";
import { loadLastWorkspace, saveLastWorkspace } from "@/lib/storage";
import { avatarSrc, fileTail, isTauri, listDirectory, pathExists, pickWorkspace, revealInFileManager } from "@/lib/tauri";
import type { AppSettings } from "@/lib/types";
import { describeOfficeTool } from "@/lib/office/tool-text";
import { nextTerminalActivity, publishTerminal, subscribeTerminal, type TerminalActivity } from "@/lib/office/terminal-link";
import { chooseRunDir, RUN_DIR_CANDIDATES, RUN_LOG_NAME, RUN_PANE_BASE, RUN_SITE_URL, RUN_TAIL_BYTES, RunWatcher } from "@/lib/office/run-link";
import { canEnter, isGoalKey, requestResumePane, resumeCommand, RUN_ENTER_MAX_BYTES, sessionFromRunLog } from "@/lib/office/run-resume";
import { showToast } from "@/lib/toast";
import { latestRunOpen, requestRunPane, RunStartSeen } from "@/lib/office/run-view";
import { enterMark, folderId, forgetEntered, getRunBase, taskQueueUnsaved, hasPendingDone, loadEntered, markEntered, runBaseOf, setRunBase, settleDone, trackDone } from "@/lib/office/run-done";
import { readDoneResults, sendQueuedTasks, takeDoneNote, writeDoneHowto } from "@/lib/office/run-done-io";


// 保存済みの表示設定を、静かな待機モーションの設定として引き継ぐ。
const CHATTER_KEY = "unicrew.office.chatter.v1";


interface Props {
  /** いまこの画面が表に出ているか（隠れている間は部屋の描画を止める） */
  active: boolean;
  settings: AppSettings;
  /** 選んでいる会社の作業フォルダが変わったら知らせる（ターミナルの作業フォルダに使う） */
  onWorkspaceChange?: (workspace: string | null) => void;
}

function absPath(file: string, workspace: string | null): string {
  if (/^[a-zA-Z]:[\\/]|^[\\/]|^https?:/.test(file) || !workspace) return file;
  return `${workspace.replace(/[\\/]+$/, "")}/${file.replace(/^\.[\\/]/, "")}`;
}

/** ターミナルの道具の行（Read(src/a.ts) の括弧の中）を、進捗の文づくりが読める形にする */
function toolInput(detail: string): Record<string, unknown> {
  return { file_path: detail, command: detail, pattern: detail, query: detail, url: detail };
}

export default function OfficeView({ active, settings, onWorkspaceChange }: Props) {
  const { t, locale } = useOfficeT();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const [hydrated, setHydrated] = useState(false);
  const [offices, setOffices] = useState<Office[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [run, setRun] = useState<OfficeRun | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [panel, setPanel] = useState<"none" | "company" | "setup">("none");
  const [avatarUrls, setAvatarUrls] = useState<Record<string, string>>({});
  const [chatter, setChatter] = useState(true);
  /** 保存に失敗している物（画面で知らせて、自動でやり直す） */
  const [saveFailed, setSaveFailed] = useState({ run: false, offices: false });
  const [saveTick, setSaveTick] = useState(0);
  const [brokenKeys, setBrokenKeys] = useState<string[]>([]);

  const office = useMemo(() => offices.find((o) => o.id === activeId) ?? null, [offices, activeId]);
  const officeRef = useRef(office);
  officeRef.current = office;
  const officesRef = useRef(offices);
  officesRef.current = offices;
  const runRef = useRef(run);
  runRef.current = run;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const runnerRef = useRef<OfficeRunner | null>(null);

  // 読み込み
  useEffect(() => {
    const list = loadOffices();
    const id = loadActiveOfficeId();
    const cur = list.find((o) => o.id === id) ?? list[0] ?? null;
    setOffices(list);
    setActiveId(cur?.id ?? null);
    setRun(cur ? loadRun(cur, localeRef.current) : null);
    if (list.length === 0) setPanel("setup");
    setBrokenKeys(brokenStores());
    try {
      setChatter(window.localStorage.getItem(CHATTER_KEY) !== "0");
    } catch {
      /* 読めなければ既定のまま */
    }
    setHydrated(true);
  }, []);

  // AI とつなぐ係
  useEffect(() => {
    const runner = new OfficeRunner({
      getOffice: () => officeRef.current,
      getRun: () => runRef.current,
      setRun: (next) => {
        runRef.current = next;
        setRun(next);
      },
      getSettings: () => settingsRef.current,
      getLocale: () => localeRef.current,
    });
    runnerRef.current = runner;
    void runner.attach();
    return () => {
      runner.dispose();
      runnerRef.current = null;
    };
  }, []);

  // 保存（「いま」は細かく変わるので、少しまとめて書く）
  useEffect(() => {
    if (!hydrated || !run) return;
    const id = setTimeout(() => setSaveFailed((cur) => ({ ...cur, run: !saveRun(run) })), 400);
    return () => clearTimeout(id);
  }, [run, hydrated, saveTick]);
  useEffect(() => {
    if (hydrated) setSaveFailed((cur) => ({ ...cur, offices: !saveOffices(offices) }));
  }, [offices, hydrated, saveTick]);
  // 保存できていない間は、ときどき自動でやり直す（空きができたら、何もしなくても保存される）
  useEffect(() => {
    if (!saveFailed.run && !saveFailed.offices) return;
    const id = window.setInterval(() => setSaveTick((n) => n + 1), 15000);
    return () => window.clearInterval(id);
  }, [saveFailed.run, saveFailed.offices]);
  useEffect(() => {
    if (hydrated) saveActiveOfficeId(activeId);
  }, [activeId, hydrated]);
  useEffect(() => {
    onWorkspaceChange?.(office?.workspace ?? null);
  }, [office?.workspace, onWorkspaceChange]);

  // 差し替えた絵を表示できる形にする
  const lookKey = office ? office.staff.map((s) => (s.look.kind === "image" ? `${s.id}=${s.look.path}` : "")).join("|") : "";
  useEffect(() => {
    let alive = true;
    const cur = officeRef.current;
    if (!cur) return;
    void Promise.all(
      cur.staff
        .filter((s) => s.look.kind === "image")
        .map(async (s) => {
          try {
            return [s.id, await avatarSrc((s.look as { path: string }).path)] as const;
          } catch {
            return [s.id, ""] as const;
          }
        }),
    ).then((pairs) => {
      if (alive) setAvatarUrls(Object.fromEntries(pairs.filter(([, url]) => !!url)));
    });
    return () => {
      alive = false;
    };
  }, [lookKey]);

  useEffect(() => {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== "unicrew.offices.v1" || ev.newValue === null) return;
      const list = loadOffices();
      if (list.length === 0) {
        // 別の窓で最後の会社が消された（保存が「空の一覧」のときだけ。読めなかったときは何もしない）
        let emptied = false;
        try { const v: unknown = JSON.parse(ev.newValue); emptied = Array.isArray(v) && v.length === 0; } catch { /* 読めない */ }
        if (!emptied) return;
        if (officeRef.current) runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
        officeRef.current = null;
        runRef.current = null;
        setRun(null);
        setOffices([]);
        setActiveId(null);
        setSelected(null);
        setPanel("setup");
        return;
      }
      setOffices(list);
      const cur = officeRef.current;
      const same = cur ? list.find((o) => o.id === cur.id) : undefined;
      if (same) {
        // 開いている会社が書き換わった（社員が消えた等）：待ち合わせをそろえ直す
        // （「最後まで自動で進める」が別の窓で切り替えられたときも、ここでは表示をそろえるだけ。
        //   待っている確認・質問をこの窓からも進めると、切り替えた窓と二重に返事を送ってしまう）
        officeRef.current = same;
        runnerRef.current?.dispatch({ t: "sync", at: Date.now() });
        return;
      }
      // 開いている会社が、別の窓で消された：動いている AI を止めて、残っている会社へ移る
      if (cur) runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
      const next = list[0];
      officeRef.current = next;
      const r = loadRun(next, localeRef.current);
      runRef.current = r;
      setRun(r);
      setActiveId(next.id);
      setSelected(null);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const updateOffice = useCallback((next: Office) => {
    setOffices((list) => list.map((o) => (o.id === next.id ? next : o)));
    officeRef.current = next;
    const r = runRef.current;
    if (r && r.officeId === next.id) {
      const rec = reconcileRun(r, next, { locale: localeRef.current });
      runRef.current = rec;
      setRun(rec);
    }
  }, []);

  /** 会社の設定を変える。自動で進める度合いが変わったときは、記録に残し、いま待っている物もその度合いで進める */
  const changeOffice = useCallback((next: Office) => {
    const before = officeRef.current;
    updateOffice(next);
    if (before && before.id === next.id && autoLevelOf(before) !== autoLevelOf(next)) runnerRef.current?.dispatch({ t: "auto", at: Date.now() });
  }, [updateOffice]);

  const switchOffice = useCallback((id: string) => {
    // 切り替え先は、画面が持っている一覧から選ぶ（保存に失敗していても、会社と「いま」を必ず一組で替える）
    const next = officesRef.current.find((o) => o.id === id);
    if (!next) return;
    if (runRef.current) runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
    // いまの会社を保存できないまま切り替えると、最後の変更を失う。保存できるまで切り替えない（知らせを出す）
    if (runRef.current && !saveRun(runRef.current)) { setSaveFailed((cur) => ({ ...cur, run: true })); return; }
    officeRef.current = next;
    const r = loadRun(next, localeRef.current);
    runRef.current = r;
    setRun(r);
    setActiveId(id);
    setSelected(null);
    setPanel("none");
  }, []);

  const createOffice = useCallback((o: Office) => {
    if (runRef.current) runnerRef.current?.dispatch({ t: "suspend", at: Date.now() });
    if (runRef.current && !saveRun(runRef.current)) { setSaveFailed((cur) => ({ ...cur, run: true })); return; }
    setOffices((list) => [...list, o]);
    officeRef.current = o;
    const r = emptyRun(o);
    runRef.current = r;
    setRun(r);
    setActiveId(o.id);
    setSelected(null);
    setPanel("none");
  }, []);

  const dispatch = useCallback((input: Parameters<OfficeRunner["dispatch"]>[0]) => runnerRef.current?.dispatch(input), []);

  useEffect(() => registerBossReceiver((text) => {
    if (!hydrated || !runnerRef.current) return "notReady";
    const cur = officeRef.current;
    if (!cur) return "noOffice";
    if (!cur.workspace?.trim()) return "noWorkspace";
    if (!cur.staff.some((s) => s.lead)) return "noLead";
    if (runRef.current?.officeId !== cur.id) return "notReady";
    // 預かりがいっぱいのときは受け取らない（送り手の側に残してもらい、あとで送り直せるように）
    if (!canTakeInstruction(runRef.current, cur)) return "notReady";
    dispatch({ t: "boss", text, at: Date.now() });
    return "accepted";
  }), [hydrated, dispatch]);

  const openFile = useCallback((file: string) => {
    const target = absPath(file, officeRef.current?.workspace ?? null);
    void openPreviewWindow(/^https?:/.test(target) ? { url: target } : { file: target }).catch(() => {});
  }, []);

  const pickFolder = useCallback(async () => {
    const cur = officeRef.current;
    if (!cur) return;
    const p = await pickWorkspace({ defaultPath: cur.workspace ?? loadLastWorkspace() });
    if (p) {
      saveLastWorkspace(p);
      updateOffice({ ...cur, workspace: p, updatedAt: Date.now() });
    }
  }, [updateOffice]);

  const layout = useMemo(() => (office ? layoutOffice(office) : null), [office]);
  const theme = officeTheme(office?.theme ?? "day");
  // ── ターミナルとの連動：ターミナルの AI の作業を、席順で対応する社員の動きに重ねる（仕事の進行には書き込まない）
  const [terminal, setTerminal] = useState<Record<string, TerminalActivity>>({});
  useEffect(() => {
    const timers = new Map<string, number>();
    const off = subscribeTerminal((ev) => {
      // 持ち主の印：ペインごとの名前（別のページの同じ番号と混ぜない）。無ければ番号
      const id = `${ev.source ?? "terminal"}:${ev.key ?? ev.pane}`;
      // 始まっていない物の「終わり」は持たない（閉じたペインの後始末など）
      setTerminal((cur) => (ev.kind === "stop" && !cur[id] ? cur : { ...cur, [id]: nextTerminalActivity(cur[id], ev) }));
      window.clearTimeout(timers.get(id));
      // 終わったら、報告に行って戻るまでのあいだ「完了」を見せてから消す
      if (ev.kind === "stop") timers.set(id, window.setTimeout(() => { timers.delete(id); setTerminal((cur) => { const next = { ...cur }; delete next[id]; return next; }); }, 14000));
    });
    // ブラウザで開いたとき（見本の動き）だけ、ターミナルの知らせを手で流して動きを確かめられるようにする
    if (!isTauri()) (window as unknown as { __officeTerminal?: typeof publishTerminal }).__officeTerminal = publishTerminal;
    return () => { off(); timers.forEach((id) => window.clearTimeout(id)); };
  }, []);
  /** RUNner のゴールごとの作業フォルダ（一覧で取れた本当の場所。「~」は使わない＝ターミナルの起動場所では展開されない） */
  const runFoldersRef = useRef(new Map<string, string>());
  /** 見張り（一度だけ作る）の中で、いまの表示言語の文言を使う */
  const tRef = useRef(t);
  tRef.current = t;
  // ── RUNner との連動：RUNner の作業フォルダの記録（末尾だけ）を数秒おきに読み、動いているゴールを社員の動きにする。読むだけ
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let dir: string | null = null;
    /** いまの置き場でゴールを1つでも見たか（見た所からは動かない＝chooseRunDir） */
    let dirUsed = false;
    /** 終了を置いた置き場（結果はその置き場の _done.log に書かれる。いまの置き場が変わっても読み続ける） */
    const sentBases = new Set<string>();
    let watcher = new RunWatcher();
    // 依頼が始まった（run.started）のを見たら、その仕事を映すペインをターミナルに1回だけ開く（ランナー 0.8.4〜）
    const started = new RunStartSeen();
    let reading = false;
    let round = 0;
    let unsavedWarned = false;
    /** 前に調べたときの、フォルダごとの記録の場所 */
    let known: { name: string; log: string }[] = [];
    const tick = async () => {
      // 前の読み込みが終わっていなければ、今回は見送る（重なって、古い結果が新しい状態を上書きしないように）
      if (reading) return;
      reading = true;
      const now = Date.now();
      try {
        // 送り待ちを端末に覚えられなかった（容量不足など）：アプリを閉じると消えるので1回だけ知らせる（RUNner の置き場が無い PC でも）
        if (taskQueueUnsaved() && !unsavedWarned && alive) {
          unsavedWarned = true;
          showToast(tRef.current("run.doneUnsaved"), "error");
        } else if (!taskQueueUnsaved()) unsavedWarned = false;
        // フォルダの一覧は30秒に1回だけ取り直す（数に上限は付けない）。あいだの回は、追っているゴールだけ見る
        let full = round++ % 6 === 0;
        // RUNner の作業フォルダは、ゴールのフォルダが実際に入っている候補を選ぶ（30秒ごとに見直す。いま見ている所が空でない限り動かない）
        if (!dir || full) {
          const found: { dir: string; goals: number | null }[] = [];
          for (const candidate of RUN_DIR_CANDIDATES) {
            if (!(await pathExists(candidate))) continue;
            const listed = await listDirectory(candidate).catch(() => null);
            found.push({ dir: candidate, goals: listed ? listed.filter((entry) => entry.is_dir && isGoalKey(entry.name)).length : null });
          }
          // 送った終了の結果を待っている間も動かない（結果はいまの置き場の _done.log にしか書かれない）
          const chosen = chooseRunDir(found, dir, dirUsed || hasPendingDone());
          // 置き場が決まった・変わった回は、その場で一覧を取る（次の30秒を待たない）
          if (chosen && chosen !== dir) {
            full = true;
            dirUsed = false;
            // 前の置き場で追っていた仕事は閉じ、控え（更新時刻など）は作り直す＝別の置き場の同じ番号と混ぜない
            if (alive) for (const ev of watcher.feed([], now, { partial: false })) publishTerminal(ev);
            watcher = new RunWatcher();
          }
          dir = chosen;
          if (!dir) {
            // RUNner を使っていないPC。前に追っていた仕事があれば（フォルダごと無くなった）、時間が経った物から終わりにする
            if (alive) for (const ev of watcher.expire(now)) publishTerminal(ev);
            return;
          }
        }
        if (full) {
          const entries = (await listDirectory(dir)).filter((entry) => entry.is_dir && !entry.name.startsWith("_"));
          if (entries.some((entry) => isGoalKey(entry.name))) dirUsed = true;
          known = entries.map((entry) => ({ name: entry.name, log: `${entry.path.replace(/[\\/]+$/, "")}/${RUN_LOG_NAME}` }));
          runFoldersRef.current = new Map(entries.map((entry) => [entry.name, entry.path.replace(/[\\/]+$/, "")]));
          // 作業の置き場（一覧で取れた本当の場所）。仕事の完了を RUNner に書き込むときに使う（run-done）
          setRunBase(entries.map((entry) => runBaseOf(entry.path, entry.name)).find((b): b is string => !!b) ?? dir);
          // 「この仕事に入る」で仕上げたゴール：AI が書いた終わりのメモを拾って、RUNner に終了を書き込む
          const entered = loadEntered(now);
          for (const [key, e] of Object.entries(entered)) {
            const folder = runFoldersRef.current.get(key);
            // 入ったのと同じフォルダのメモだけ（別の置き場の同じ番号のフォルダは使わない。記録も消さない）
            if (!folder || folderId(folder) !== e.folder) continue;
            const got = await takeDoneNote(folder, key, e, latestRunOpen, RUN_LOG_NAME);
            if (!got || !alive) continue;
            // 入った後に RUNner の依頼が始まった＝入った記録は無効（人のいない依頼のメモで終了にしない）
            if ("error" in got && got.error === "stale") { forgetEntered(key); continue; }
            if ("error" in got) { showToast(tRef.current("run.doneUnreadable"), "error"); continue; }
            forgetEntered(key);
            const label = (got.title ?? "").slice(0, 30) || key;
            const placedAt = runBaseOf(folder, key);
            if (placedAt) sentBases.add(placedAt);
            trackDone(got.id, label);
            showToast(tRef.current("run.doneSent", { title: label }));
          }
        }
        // AI オフィスで終えた仕事の送り待ちを置く（置き場が分かってから・置けるまで毎回）
        const base = getRunBase();
        if (base) for (const sent of await sendQueuedTasks(base, now)) {
          sentBases.add(base);
          trackDone(sent.id, sent.title.slice(0, 30));
        }
        // 置いた終了の行方（ランナーが RUNner に書けたか）を知らせる
        if (hasPendingDone()) {
          // 置いたすべての置き場の結果を読む（読めない置き場は飛ばす＝待ちのまま。30分で「返事なし」）
          const results: Awaited<ReturnType<typeof readDoneResults>> = {};
          for (const b of sentBases) Object.assign(results, await readDoneResults(b).catch(() => ({})));
          for (const d of settleDone(results, now)) {
            if (!alive) break;
            if (d.result?.ok) showToast(tRef.current("run.doneOk", { title: d.label }));
            else if (!d.result) showToast(tRef.current("run.doneNoAnswer", { title: d.label }), "error");
            else {
              // 断られた理由（ランナー 0.8.5 の pc.done の reason）。知らない理由はそのまま添える
              const why = d.result.reason;
              const known = why === "running" || why === "not_yours" || why === "not_pc_key" || why === "not_found" ? why : null;
              showToast(known ? tRef.current(`run.doneWhy.${known}`, { title: d.label }) : tRef.current("run.doneFailed", { title: d.label, reason: why ?? "" }), "error");
            }
          }
        } else sentBases.clear();
        const active = new Set(watcher.active().map((g) => g.key));
        const readings = [];
        for (const folder of known) {
          if (!full && !active.has(folder.name)) continue;
          const meta = await fileTail(folder.log, 0);
          if (!meta) continue;
          // 最近書かれた記録・前回から書き足された記録だけ、末尾を読む
          const tail = watcher.wantsTail(folder.name, meta.modified_ms, now) ? (await fileTail(folder.log, RUN_TAIL_BYTES))?.text ?? null : null;
          readings.push({ key: folder.name, modifiedMs: meta.modified_ms, tail });
        }
        if (!alive) return;
        for (const ev of watcher.feed(readings, now, { partial: !full })) publishTerminal(ev);
        for (const r of readings) {
          if (!r.tail) continue;
          const v = started.check(r.key, r.tail);
          const folder = runFoldersRef.current.get(r.key);
          if (v && folder) requestRunPane({ key: r.key, folder, title: v.title ?? "" });
        }
      } catch {
        // 読めなかった（一時的かもしれない）：追っている仕事は忘れずに、次の回で場所から探し直す。長く動きが無い物だけ終わりにする
        // 置き場は忘れない（忘れると、仕事が残っている所から別の候補へ移ってしまう）。一覧だけ次の回で取り直す
        known = [];
        round = 0;
        if (alive) for (const ev of watcher.expire(now)) publishTerminal(ev);
      } finally {
        reading = false;
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 5000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);
  /** 動いている・返事を待っている RUNner の仕事の数（UNIHUB を開く入口に出す） */
  const runGoals = useMemo(() => Object.values(terminal).filter((act) => act.source === "runner" && act.status !== "done").length, [terminal]);
  /** 人が入れる RUNner の仕事（返事待ち・終わったばかり）。AI が作業中の物は入れない（同じ会話を2か所で動かさない） */
  const runEnterable = useMemo(() => Object.values(terminal).filter((act) => act.source === "runner" && !!act.key && isGoalKey(act.key) && canEnter(act.status)), [terminal]);
  /** 「この仕事に入る」：記録から会話の番号を読み、その作業フォルダで同じ会話の続きをターミナルに開く */
  const enterRun = useCallback(async (key: string) => {
    const cwd = runFoldersRef.current.get(key);
    if (!cwd || !isGoalKey(key)) { showToast(t("run.enterNoFolder"), "error"); return; }
    const log = `${cwd}/${RUN_LOG_NAME}`;
    try {
      // 末尾に無ければ（Codex は会話の番号が最初の方にしか出ない）、もっと前まで読む
      const tailGot = await fileTail(log, RUN_TAIL_BYTES);
      const tail = tailGot?.text ?? "";
      // 🚨 オフィスの表示だけを頼りにしない：入る直前に記録で「いちばん新しい依頼が終わっているか」を確かめる（動いている会話に入らない）
      let wide: string | null = null;
      let open = latestRunOpen(tail);
      if (open === null) { wide = (await fileTail(log, RUN_ENTER_MAX_BYTES))?.text ?? ""; open = latestRunOpen(wide); }
      if (open) { showToast(t("run.enterBusy"), "error"); return; }
      let found = sessionFromRunLog(tail);
      if (!found) found = sessionFromRunLog(wide ?? (await fileTail(log, RUN_ENTER_MAX_BYTES))?.text ?? "");
      if (!found) { showToast(t("run.enterNoSession"), "error"); return; }
      // 終わったら RUNner に終了を書き込むための指示を作業フォルダに置き、会話に渡す（置けなければ指示なしで開く）
      const howto = await writeDoneHowto(cwd, key);
      const command = resumeCommand(found, howto);
      if (!command) { showToast(t("run.enterNoSession"), "error"); return; }
      if (!requestResumePane({ cwd, command, label: key })) { showToast(t("run.enterNotReady"), "error"); return; }
      // 入ったときの記録の大きさを覚える（この後ろに依頼が始まったら、メモは送らない）
      if (howto && tailGot) markEntered(key, enterMark(tailGot.text, tailGot.size), cwd);
    } catch {
      showToast(t("run.enterNoFolder"), "error");
    }
  }, [t]);
  /** RUNner の仕事ごとの、映す社員（仕事が終わるまで同じ人） */
  const seatsRef = useRef(new Map<string, string>());
  /** 表示用の「いま」：オフィスの仕事で手が空いている社員に、ターミナルの作業を重ねる */
  const viewRun = useMemo(() => {
    if (!run || !office) return run;
    const members = office.staff.filter((member) => !member.lead);
    // ターミナルを先に席に着ける（番号どおりの席）。RUNner の仕事は、そのあと空いている人へ
    const panes = Object.entries(terminal).sort(([, a], [, b]) => Number(a.source === "runner") - Number(b.source === "runner"));
    const seats = seatsRef.current;
    for (const id of [...seats.keys()]) if (!terminal[id]) seats.delete(id);
    if (members.length === 0 || panes.length === 0) return run;
    const staff = { ...run.staff };
    const permissions = [...run.permissions];
    const taken = new Set<string>();
    for (const [id, act] of panes) {
      const runner = act.source === "runner";
      // ターミナルは番号どおりの席（1番＝1人目）。RUNner の仕事は後ろの席から、空いている人に割り当てる。
      // 一度決めた人は、その仕事が終わるまで変えない（途中で別の人に飛ばない）
      let who = runner ? members.find((m) => m.id === seats.get(id) && !taken.has(m.id)) : members[(act.pane - 1) % members.length];
      if (runner && !who) {
        const start = (act.pane - RUN_PANE_BASE) % members.length;
        for (let i = 0; i < members.length && !who; i++) {
          const m = members[members.length - 1 - ((start + i) % members.length)];
          const busyHere = run.staff[m.id]?.status === "working" || run.staff[m.id]?.status === "waiting";
          if (!taken.has(m.id) && ![...seats.entries()].some(([other, staffId]) => other !== id && staffId === m.id) && !busyHere) who = m;
        }
        if (who) seats.set(id, who.id);
      }
      if (!who || taken.has(who.id)) continue;
      const k = runner ? "run" : "term";
      const rt = staff[who.id];
      if (!rt || run.staff[who.id]?.status === "working" || run.staff[who.id]?.status === "waiting") continue; // オフィスの仕事の最中は、そちらを優先
      taken.add(who.id);
      const doing = act.tool ? describeOfficeTool(act.tool.name, toolInput(act.tool.detail), locale) : null;
      const what = act.instruction ? act.instruction.replace(/\s+/g, " ").slice(0, 26) : "";
      const tools: OfficeRun["staff"][string]["tools"] = {};
      if (act.finished) tools[act.finished.id] = { name: act.finished.name, input: {}, done: true, error: false };
      if (act.tool) tools[act.tool.id] = { name: act.tool.name, input: {}, done: false, error: false };
      staff[who.id] = {
        ...rt,
        status: act.status === "done" ? "done" : act.status === "waiting" ? "waiting" : "working",
        task: what || t(`${k}.working`, { n: act.pane }),
        arrive: runner ? act.startedAt : rt.arrive,
        bubble: act.status === "waiting" ? t(`${k}.waiting`, { n: act.pane }) : act.status === "done" ? t(`${k}.done`, { n: act.pane }) : runner && what ? t("run.instruction", { text: what }) : doing ?? (what ? t(`${k}.instruction`, { n: act.pane, text: what }) : t(`${k}.working`, { n: act.pane })),
        said: act.status === "done" ? t(`${k}.done`, { n: act.pane }) : rt.said,
        tools,
      };
      if (act.status === "waiting") permissions.push({ id: `term-${act.pane}`, staffId: who.id, requestId: "", toolName: "terminal", text: t(`${k}.waiting`, { n: act.pane }), at: act.at });
    }
    return { ...run, staff, permissions };
  }, [run, office, terminal, t, locale]);

  const needsBoss = useMemo(() => {
    const s = new Set<string>();
    if (!run) return s;
    for (const p of viewRun?.permissions ?? []) s.add(p.staffId);
    if (run.approval) s.add(run.approval.staffId);
    for (const p of run.permissions) s.add(p.staffId);
    for (const m of run.log) if (m.kind === "question" && !m.answered && m.staffId) s.add(m.staffId);
    return s;
  }, [run, viewRun]);

  if (!hydrated) return <div className="absolute inset-0" style={{ background: theme.sky }} />;

  const selectedStaff: Staff | null = office && selected ? office.staff.find((s) => s.id === selected) ?? null : null;
  const sidePanelOpen = !!selectedStaff || panel === "company";

  return (
    <OfficeAvatarContext.Provider value={avatarUrls}>
    <div className="office-root relative h-full w-full overflow-hidden" style={{ background: theme.sky }} data-office-theme={theme.id} data-companies={offices.length > 1}>
      {office && run && layout ? (
        <>
          <OfficeScene office={office} run={viewRun ?? run} layout={layout} theme={theme}
            avatarUrls={avatarUrls} active={active} animateIdle={chatter} key={office.id}
            needsBoss={needsBoss} selectedStaffId={selected} onSelectStaff={setSelected} />
          {runGoals > 0 ? <button type="button" className="office-run-chip" onClick={() => void openExternal(RUN_SITE_URL).catch(() => {})} title={t("run.openHint")}>
            {t("run.chip", { n: runGoals })}
          </button> : null}
          {runEnterable.length > 0 ? <div className="office-run-enter" style={{ top: runGoals > 0 ? 188 : 150 }}>
            {runEnterable.slice(0, 3).map((act) => (
              <button type="button" key={act.key!} onClick={() => void enterRun(act.key!)} title={t("run.enterHint")}>
                {t(act.status === "waiting" ? "run.enterWaiting" : "run.enterDone", { title: (act.instruction ?? act.key!).slice(0, 24) })}
              </button>
            ))}
          </div> : null}
          <OfficeTopBar office={office} run={viewRun ?? run} theme={theme} onEditCompany={() => { setSelected(null); setPanel("company"); }} demo={!isTauri()} />
          <OfficeBoard office={office} run={viewRun ?? run} onSelectStaff={setSelected} />

          {offices.length > 1 ? <select aria-label={t("list.title")} value={office.id} onChange={(event) => switchOffice(event.target.value)} className="office-company-switch">
            {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select> : null}

          <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex h-[min(40%,560px)] items-end">
            <BossDesk
              office={office}
              run={run}
              theme={theme}
              onSend={(text) => dispatch({ t: "boss", text, at: Date.now() })}
              onApprove={(ok, comment) => dispatch({ t: "approve", ok, comment, at: Date.now() })}
              onPermission={(askId, allow) => dispatch({ t: "permission", askId, allow, at: Date.now() })}
              onStop={() => dispatch({ t: "stop", at: Date.now() })}
              onAutoLevel={(level) => changeOffice({ ...office, autoLevel: level, autoMode: level === "full", updatedAt: Date.now() })}
              onOpenFile={openFile}
              onPickWorkspace={pickFolder}
            />
          </div>
          {!sidePanelOpen ? (
            <div className="pointer-events-none absolute bottom-3 right-3 z-20 flex h-[min(40%,480px)] items-end">
              <OfficeSide
                office={office}
                run={run}
                theme={theme}
                onOpenFile={openFile}
                onReveal={(file) => void revealInFileManager(absPath(file, office.workspace)).catch(() => {})}
                onInquiry={(text) => dispatch({ t: "inquiry", text, at: Date.now() })}
              />
            </div>
          ) : null}

          {selectedStaff ? (
            <StaffPanel
              office={office}
              run={viewRun ?? run}
              staff={selectedStaff}
              avatarUrl={avatarUrls[selectedStaff.id] ?? null}
              onSave={(next) => {
                updateOffice({ ...office, staff: office.staff.map((s) => (s.id === next.id ? next : s)), updatedAt: Date.now() });
                // 仕事のやり方や AI を変えたら、次に仕事を渡すときに、新しい決まりで起動し直す（lib/office/runner.ts の planSend が決める。
                // 作業の途中でも、いまの返事が終わって次に渡すときに切り替わる）
              }}
              onDelete={(id) => {
                runnerRef.current?.restartStaff(office.id, id);
                updateOffice({ ...office, staff: office.staff.filter((s) => s.id !== id), updatedAt: Date.now() });
                // その人の報告を待っていたら、待つのをやめて先へ進める
                dispatch({ t: "sync", at: Date.now() });
                setSelected(null);
              }}
              onClose={() => setSelected(null)}
            />
          ) : null}
          {panel === "company" && !selectedStaff ? (
            <CompanyPanel
              office={office}
              chatter={chatter}
              onChatter={(on) => {
                setChatter(on);
                try {
                  window.localStorage.setItem(CHATTER_KEY, on ? "1" : "0");
                } catch {
                  /* 保存できなくても続ける */
                }
              }}
              onChange={changeOffice}
              onAddStaff={(deptId) => {
                const s = newStaff(office, deptId);
                updateOffice({ ...office, staff: [...office.staff, s], updatedAt: Date.now() });
                setSelected(s.id);
              }}
              onDeleteOffice={() => {
                dispatch({ t: "suspend", at: Date.now() });
                deleteRun(office.id);
                const rest = offices.filter((o) => o.id !== office.id);
                setOffices(rest);
                setPanel(rest.length === 0 ? "setup" : "none");
                const next = rest[0] ?? null;
                officeRef.current = next;
                setActiveId(next?.id ?? null);
                const r = next ? loadRun(next, localeRef.current) : null;
                runRef.current = r;
                setRun(r);
              }}
              onNewOffice={() => setPanel("setup")}
              onClose={() => setPanel("none")}
            />
          ) : null}
        </>
      ) : null}
      {saveFailed.run || saveFailed.offices || brokenKeys.length > 0 ? <div role="alert" className="office-save-alert">
            {saveFailed.run || saveFailed.offices ? <p>{t("office.saveFailed")} <button type="button" onClick={() => setSaveTick((n) => n + 1)}>{t("office.retrySave")}</button></p> : null}
            {brokenKeys.length > 0 ? <p>{t("office.loadBroken", { key: brokenKeys.join(" / ") })} <button type="button" aria-label="×" onClick={() => setBrokenKeys([])}>×</button></p> : null}
          </div> : null}
      {panel === "setup" ? <OfficeSetup canCancel={offices.length > 0} onCreate={createOffice} onCancel={() => setPanel("none")} /> : null}
    </div>
    </OfficeAvatarContext.Provider>
  );
}
