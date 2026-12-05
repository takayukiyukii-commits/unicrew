"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Shield, X, Loader2, FolderOpen, Check, Ban, RotateCcw } from "lucide-react";
import { syncRustLocale, useTranslation } from "@/lib/i18n";
import {
  egressAllowHost,
  egressClear,
  egressLanAdd,
  egressLanRemove,
  egressOverview,
  egressRemoveHost,
  egressResetAllow,
  egressSetMode,
  formatBytes,
  loadRoomEnabled,
  roomCreate,
  roomInstallWsl,
  roomRemove,
  roomStatus,
  saveRoomEnabled,
  tagLabel,
  type EgressMode,
  type EgressOverview,
  type RoomStatus,
} from "@/lib/ai-guard";

interface Props {
  open: boolean;
  onClose: () => void;
}

/** 画面の文（日本語が正本。英語は同じ意味で短く） */
const TEXT = {
  ja: {
    title: "AIの守り",
    lead: "AI がどこと通信したかを記録します。AI 専用の部屋で動かすと、PC のファイルにも触らせません。",
    egressTitle: "① AI の通信の記録",
    running: "記録しています",
    stopped: "記録していません",
    modeRecord: "記録だけ（おすすめ）",
    modeRecordHint: "外への通信は止めずに、どこへ・どれだけ送ったかを残します（部屋の中の AI は、どの決め方でも PC の中へはつなげず、会社のネットワークの中へは下の「社内の行き先」に足したところにだけつなぎます）",
    modeAllow: "決めた行き先だけ通す",
    modeAllowHint: "AI の会社やコードの置き場など、決めた行き先以外は止めます。止めたものは下の一覧に出て、1回押せば通せます",
    modeOff: "記録しない",
    modeOffHint: "これからの通信を記録しません（それまでの記録は14日で消えます）",
    roomOnlyNote: "PC の上で動く AI は、記録を見ないで直接つなぐこともできます。必ず守りたいときは、下の②の部屋で動かしてください。",
    empty: "このアプリを開いてからの通信は、まだありません。ターミナルなどで AI を動かすと、ここに出ます（それより前の記録は「記録のフォルダを開く」で見られます。14日分を残します）。",
    stoppedRoomNote: "PC の上の AI の通信は記録していません。部屋の中の AI の通信は、下の決め方のとおりに記録します。",
    blockVia: (a: string) => `${a} ごと止める`,
    fixedNote: "PC の中への通信のため、いつも止めます",
    colAi: "AI",
    colHost: "行き先",
    colCount: "回数",
    colAmount: "送った／受け取った",
    colLast: "最後",
    blocked: (n: number) => `${n}回止めた`,
    allow: "通す",
    block: "止める",
    onlyBlocked: "止めたものだけ見る",
    clear: "一覧を空にする（記録のファイルは消えません）",
    openFolder: "記録のフォルダを開く",
    resetAllow: "通す行き先を最初の状態に戻す",
    roomTitle: "② AI 専用の部屋",
    roomBullets: [
      "AI に見せるのは、その仕事の作業フォルダ1つだけです（PC のほかのファイルは見えません）",
      "AI は外へ直接つながれず、通信は必ず部屋の関所を通ります。記録するかと、どこへ通すかは①の選び方で決まります",
      "AI から Windows のプログラムは呼べません",
      "会社のネットワークの中（10.x・192.168.x など）へは、下の「社内の行き先」に足したところにだけつなぎます",
    ],
    install: "部屋に要る Windows の機能（WSL）を入れる（PC の再起動が要ります）",
    create: "部屋を作る",
    recreate: "部屋を整え直す",
    creating: "部屋を用意しています…",
    remove: "部屋を消す",
    removeConfirm: "部屋を消しますか？ 部屋の中に入れた道具・記録と、部屋の中のログインが消えます（次に部屋を作ったら、部屋の中でもう一度ログインします）。作業フォルダのファイル、PC のログイン、PC 側の通信の記録は残ります。",
    useRoom: "ターミナルの Claude Code と Codex を部屋で動かす",
    useRoomHint: "オンにすると、次に開くターミナルから部屋で動きます（オフにしても、いま開いているものは閉じるまで部屋で動きます）。対象は、ターミナルの種類で「Claude Code」「Codex」を選んで開いたものです。シェル（PowerShell など）の中で claude や codex と打った場合は、PC の上で動きます。部屋の守りを確かめられないときは、AI を起動しません。",
    loginNote: "部屋の中では、最初に1回だけログインが要ります。ターミナルに出る案内（Claude Code はログインの画面、Codex は表示されるコードの入力）に従ってください。ログインは部屋の中の Claude Code・Codex が自分で持ち、UNICREW は読みません。",
    checking: "確かめています…",
    statusFailed: "部屋の状態を確かめられませんでした。",
    retry: "もう一度確かめる",
    emptyBlocked: "止めた通信はありません。",
    allowedHint: "「通す」を押したら、AI にもう一度同じことを頼むと通ります。赤い「○回止めた」は、それまでの記録です。",
    installing: "部屋に要る機能（WSL）の入れ方の画面を開いています…",
    installed: "管理者の確認で「はい」を押すと、別の窓で部屋に要る機能（WSL）が入ります。その窓が閉じたら PC を再起動して、この画面を開き直してください。うまくいかなかったときは、もう一度同じボタンを押してください。",
    lanTitle: "社内の行き先（会社のネットワークの中）",
    lanLead: "部屋の AI は守りのため、会社のネットワークの中（10.x・172.16〜31.x・192.168.x など）にはつなぎません。社内のコードの置き場などを AI に使わせるときだけ、その名前か番号をここに足してください。名前を足すと、その下の名前（例：corp.example なら wiki.corp.example も）が社内の番号を指すときに通ります。範囲は IPv4 は /16 と同じ広さか、それより狭く、IPv6 は /48 と同じ広さか、それより狭くしてください。この PC 自身へは、足してもつなぎません。",
    lanPlaceholder: "例：git.corp.example・10.0.5.20・10.0.5.0/24",
    lanAdd: "足す",
    lanRemove: "外す",
    lanEmpty: "まだありません（会社のネットワークの中へは、どこへもつなぎません）。",
    lanAdded: "足しました。AI にもう一度同じことを頼むと通ります。",
    lanRow: "社内の行き先に足す",
    lanRowListed: "社内の行き先に入っています",
    lanRowRemove: (v: string) => `社内の行き先から外す（${v}）`,
    removing: "部屋を消しています…",
    saveFailed: "設定を保存できませんでした。アプリを開き直してから、もう一度選んでください。",
    close: "閉じる",
  },
  en: {
    title: "AI safety",
    lead: "Records where AI connects. Running AI in its own room also keeps it away from your PC's files.",
    egressTitle: "1. AI network log",
    running: "Recording",
    stopped: "Not recording",
    modeRecord: "Record only (recommended)",
    modeRecordHint: "Outside connections aren't blocked; where and how much is kept (AI in the room never reaches your PC, and reaches your company network only at Internal destinations below)",
    modeAllow: "Allow listed destinations only",
    modeAllowHint: "Blocks everything except listed destinations. Blocked ones show below and can be allowed with one click",
    modeOff: "Don't record",
    modeOffHint: "New connections are not recorded (older logs are removed after 14 days)",
    roomOnlyNote: "AI running on the PC can bypass the log. Use the room (2) when you must enforce it.",
    empty: "No connections since the app opened. They appear here when AI runs (older logs: Open log folder; 14 days are kept).",
    stoppedRoomNote: "Connections of AI on the PC are not recorded. AI in the room is still recorded by the setting below.",
    blockVia: (a: string) => `Block all of ${a}`,
    fixedNote: "Always blocked (a service on your PC)",
    colAi: "AI",
    colHost: "Destination",
    colCount: "Count",
    colAmount: "Sent / received",
    colLast: "Last",
    blocked: (n: number) => `blocked ${n}`,
    allow: "Allow",
    block: "Block",
    onlyBlocked: "Show blocked only",
    clear: "Clear list (log files stay)",
    openFolder: "Open log folder",
    resetAllow: "Reset allowed destinations",
    roomTitle: "2. AI-only room",
    roomBullets: [
      "AI sees only the work folder of the task",
      "AI cannot connect out directly; every connection goes through the room's gate. Whether it is recorded and where it may go follow your choice in 1",
      "AI cannot run Windows programs",
      "AI connects inside your company network (10.x, 192.168.x, etc.) only to places added under Internal destinations below",
    ],
    install: "Install the Windows feature the room needs (WSL; restart required)",
    create: "Create room",
    recreate: "Repair room",
    creating: "Preparing room…",
    remove: "Delete room",
    removeConfirm: "Delete the room? Tools, logs and the sign-in inside the room are removed (you sign in again in a new room). Your work files, PC sign-in and the PC-side network log stay.",
    useRoom: "Run Claude Code and Codex in the terminal inside the room",
    useRoomHint: "Applies to terminals opened next (turning it off doesn't move terminals already open; they stay in the room until closed) as \"Claude Code\" or \"Codex\". Typing claude or codex inside a shell (PowerShell etc.) runs on the PC. If the room's protection can't be confirmed, AI is not started.",
    loginNote: "Sign in once inside the room: follow the prompt in the terminal (Claude Code shows its sign-in screen; Codex shows a code to enter). The sign-in stays with Claude Code / Codex inside the room; UNICREW never reads it.",
    checking: "Checking…",
    statusFailed: "Couldn't check the room.",
    retry: "Check again",
    emptyBlocked: "Nothing was blocked.",
    allowedHint: "After Allow, ask the AI again and it will go through. The red \"blocked\" count is past history.",
    installing: "Opening the installer for the feature the room needs (WSL)…",
    installed: "Choose Yes in the admin prompt; the feature the room needs (WSL) installs in another window. When it closes, restart the PC and reopen this window. If it didn't work, press the same button again.",
    lanTitle: "Internal destinations (inside your company network)",
    lanLead: "For safety, AI in the room doesn't connect inside your company network (10.x, 172.16–31.x, 192.168.x, etc.). Add a name or address here only when AI needs something internal, such as your company's code server. A name also covers the names under it (corp.example also covers wiki.corp.example) when they point inside the network. Ranges must be /16 or narrower for IPv4, and /48 or narrower for IPv6. AI never connects to this PC itself, even if you add it.",
    lanPlaceholder: "e.g. git.corp.example, 10.0.5.20, 10.0.5.0/24",
    lanAdd: "Add",
    lanRemove: "Remove",
    lanEmpty: "None yet (AI doesn't connect anywhere inside your company network).",
    lanAdded: "Added. Ask the AI again and it will go through.",
    lanRow: "Add to internal destinations",
    lanRowListed: "In internal destinations",
    lanRowRemove: (v: string) => `Remove from internal destinations (${v})`,
    removing: "Deleting the room…",
    saveFailed: "Couldn't save the setting. Reopen the app and try again.",
    close: "Close",
  },
};

function timeLabel(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function AiGuardModal({ open, onClose }: Props) {
  const { locale } = useTranslation();
  const L = locale === "en" ? TEXT.en : TEXT.ja;
  const lang = locale === "en" ? "en" : "ja";
  const [ov, setOv] = useState<EgressOverview | null>(null);
  const [room, setRoom] = useState<RoomStatus | null>(null);
  const [roomBusy, setRoomBusy] = useState(false);
  const [progress, setProgress] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [onlyBlocked, setOnlyBlocked] = useState(false);
  const [useRoom, setUseRoom] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [statusFailed, setStatusFailed] = useState(false);
  const [installDone, setInstallDone] = useState(false);
  const [lanInput, setLanInput] = useState("");
  const [lanNote, setLanNote] = useState("");
  const checkRoom = useCallback(() => {
    setStatusFailed(false);
    void roomStatus().then(setRoom).catch(() => { setRoom(null); setStatusFailed(true); });
  }, []);

  const refresh = useCallback(async () => {
    try {
      setOv(await egressOverview());
    } catch {
      /* 開発用のブラウザでは Rust が無い */
    }
  }, []);

  // 言語を切り替えたら、Rust から受け取った前の言語の文（エラー・状態）を消し、Rust へ言語を渡し終えてから取り直す（監査 第2回）
  const firstLocale = useRef(true);
  useEffect(() => {
    if (firstLocale.current) { firstLocale.current = false; return; }
    setError("");
    setLanNote("");
    setProgress("");
    if (!open) return;
    void syncRustLocale(locale === "en" ? "en" : "ja").then(() => { checkRoom(); void refresh(); });
  }, [locale]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    setUseRoom(loadRoomEnabled());
    void refresh();
    const t = setInterval(() => void refresh(), 2000);
    checkRoom();
    let un: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen<{ step: string; text: string }>("room://progress", (e) => setProgress(e.payload.text)))
      .then((f) => (un = f))
      .catch(() => {});
    return () => {
      clearInterval(t);
      un?.();
    };
  }, [open, refresh, checkRoom]);

  const rows = useMemo(() => (ov?.hosts ?? []).filter((h) => !onlyBlocked || h.blocked > 0), [ov, onlyBlocked]);
  const allowSet = useMemo(() => new Set((ov?.allow ?? []).map((a) => a.toLowerCase())), [ov]);
  const lanList = ov?.lan ?? [];
  const lanSet = useMemo(() => new Set((ov?.lan ?? []).map((a) => a.toLowerCase())), [ov]);
  /** 社内の行き先に足す（成功したら欄を空にして、次にやることを出す） */
  const addLan = async (entry: string) => {
    setError("");
    setLanNote("");
    try {
      await egressLanAdd(entry.trim());
      setLanInput("");
      setLanNote(L.lanAdded);
    } catch (e) {
      setError(String(e));
    }
    await refresh();
  };
  /** その行き先を通している許可をすべて（同じ名前・親の名前）。止めるときは全部外さないと止まらない */
  const allowedBy = (host: string): string[] => {
    const h = host.toLowerCase();
    return [...allowSet].filter((a) => h === a || h.endsWith(`.${a}`)).sort((x, y) => x.length - y.length);
  };

  const act = async (f: () => Promise<unknown>) => {
    setError("");
    try {
      await f();
    } catch (e) {
      setError(String(e));
    }
    await refresh();
  };

  const toggleUseRoom = (on: boolean): boolean => {
    const ok = saveRoomEnabled(on);
    // 保存できたときだけ画面を変える（画面だけオンで、実際は PC の上で動く、を起こさない）
    setUseRoom(ok ? on : loadRoomEnabled());
    if (!ok) setError(L.saveFailed);
    return ok;
  };

  const removeRoom = async () => {
    setConfirmRemove(false);
    setError("");
    setRoomBusy(true);
    setProgress(L.removing);
    try {
      await roomRemove();
      // 消せたときだけ「部屋で動かす」を外す（消せなかったのに外すと、次の AI が PC の上で動いてしまう）
      toggleUseRoom(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setRoomBusy(false);
      setProgress("");
    }
    checkRoom();
  };

  const installWsl = async () => {
    setError("");
    setRoomBusy(true);
    setProgress(L.installing);
    try {
      await roomInstallWsl();
      setProgress("");
      setError("");
      setInstallDone(true);
    } catch (e) {
      setProgress("");
      setError(String(e));
    } finally {
      setRoomBusy(false);
    }
  };

  const createRoom = async () => {
    setRoomBusy(true);
    setError("");
    setProgress(L.creating);
    try {
      const r = await roomCreate();
      setRoom(r);
      setProgress("");
      // 作り終えたら、そのまま部屋で動かす（作ったのに使われていない、を起こさない）
      if (r.ready) toggleUseRoom(true);
    } catch (e) {
      setError(String(e));
      setProgress("");
      void roomStatus().then(setRoom).catch(() => {});
    } finally {
      setRoomBusy(false);
    }
  };


  if (!open) return null;
  const modes: { id: EgressMode; label: string; hint: string }[] = [
    { id: "record", label: L.modeRecord, hint: L.modeRecordHint },
    { id: "allowlist", label: L.modeAllow, hint: L.modeAllowHint },
    { id: "off", label: L.modeOff, hint: L.modeOffHint },
  ];

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true" aria-labelledby="ai-guard-title">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-3xl flex flex-col max-h-[92vh]">
        <div className="shrink-0 px-5 py-3 border-b border-[var(--color-border)] flex items-center gap-2">
          <Shield size={16} className="text-[var(--color-accent)]" />
          <h2 id="ai-guard-title" className="font-bold text-[15px] flex-1">{L.title}</h2>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)]" aria-label={L.close}>
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-[13px]">
          <p className="text-[var(--color-muted)]">{L.lead}</p>
          {error && <p className="rounded-lg bg-red-50 text-red-700 px-3 py-2 break-words" role="alert">{error}</p>}

          <section className="border border-[var(--color-border)] rounded-xl p-4 space-y-3">
            <div className="flex items-center gap-2">
              <h3 className="font-bold flex-1">{L.egressTitle}</h3>
              <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${ov?.running && ov.mode !== "off" ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-600"}`}>
                {ov?.running && ov.mode !== "off" ? L.running : L.stopped}
              </span>
            </div>
            {!ov?.running && room?.exists && <p className="text-[11.5px] text-[var(--color-muted)]">{L.stoppedRoomNote}</p>}
            {ov?.disabled_reason && <p className="text-amber-700 bg-amber-50 rounded-lg px-3 py-2">{ov.disabled_reason}</p>}
            <div className="grid gap-2 sm:grid-cols-3">
              {modes.map((m) => (
                <label key={m.id} className={`border rounded-lg p-2 cursor-pointer ${ov?.mode === m.id ? "border-[var(--color-accent)] bg-[var(--color-surface)]" : "border-[var(--color-border)]"}`}>
                  <span className="flex items-center gap-1.5 font-semibold">
                    <input type="radio" name="egress-mode" checked={ov?.mode === m.id} disabled={!ov?.running && !room?.exists} onChange={() => void act(() => egressSetMode(m.id))} />
                    {m.label}
                  </span>
                  <span className="block text-[11.5px] text-[var(--color-muted)] mt-1">{m.hint}</span>
                </label>
              ))}
            </div>
            <p className="text-[11.5px] text-[var(--color-muted)]">{L.roomOnlyNote}</p>
            {ov?.mode === "allowlist" && <p className="text-[11.5px] text-[var(--color-muted)]">{L.allowedHint}</p>}

            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={onlyBlocked} onChange={(e) => setOnlyBlocked(e.target.checked)} />
                {L.onlyBlocked}
              </label>
              <span className="flex-1" />
              {ov?.log_dir && (
                <button type="button" className="flex items-center gap-1 px-2 py-1 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]"
                  onClick={() => void act(async () => { const { invoke } = await import("@tauri-apps/api/core"); await invoke("reveal_in_file_manager", { path: ov.log_dir }); })}>
                  <FolderOpen size={13} />{L.openFolder}
                </button>
              )}
              <button type="button" className="flex items-center gap-1 px-2 py-1 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]" onClick={() => void act(egressClear)}>
                {L.clear}
              </button>
              {ov?.mode === "allowlist" && (
                <button type="button" className="flex items-center gap-1 px-2 py-1 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]" onClick={() => void act(egressResetAllow)}>
                  <RotateCcw size={13} />{L.resetAllow}
                </button>
              )}
            </div>

            {rows.length === 0 ? (
              <p className="text-[var(--color-muted)] py-3 text-center">{onlyBlocked && (ov?.hosts.length ?? 0) > 0 ? L.emptyBlocked : L.empty}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[12px]">
                  <thead className="text-left text-[var(--color-muted)]">
                    <tr>
                      <th className="py-1 pr-2 font-normal">{L.colAi}</th>
                      <th className="py-1 pr-2 font-normal">{L.colHost}</th>
                      <th className="py-1 pr-2 font-normal text-right">{L.colCount}</th>
                      <th className="py-1 pr-2 font-normal text-right">{L.colAmount}</th>
                      <th className="py-1 pr-2 font-normal">{L.colLast}</th>
                      <th className="py-1 font-normal" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 300).map((h) => {
                      const via = allowedBy(h.host);
                      const parents = via.filter((a) => a !== h.host.toLowerCase());
                      const fixed = (h.fixed ?? 0) > 0;
                      // 社内の番号なので止めた行：「通す」では通らないので、社内の行き先に足すボタンを出す
                      const lanBlocked = !fixed && (h.lan ?? 0) > 0;
                      return (
                        <tr key={`${h.tag}|${h.host}`} className="border-t border-[var(--color-border)]">
                          <td className="py-1 pr-2 whitespace-nowrap">{tagLabel(h.tag, lang)}</td>
                          <td className="py-1 pr-2 break-all">
                            {h.host}
                            {h.blocked > 0 && <span className="ml-1 text-[10.5px] px-1.5 rounded bg-red-50 text-red-700">{L.blocked(h.blocked)}</span>}
                          </td>
                          <td className="py-1 pr-2 text-right">{h.count}</td>
                          <td className="py-1 pr-2 text-right whitespace-nowrap">{formatBytes(h.sent)} / {formatBytes(h.received)}</td>
                          <td className="py-1 pr-2 whitespace-nowrap">{timeLabel(h.last_ts)}</td>
                          <td className="py-1 text-right">
                            {fixed ? (
                              <span className="text-[11px] text-[var(--color-muted)]">{L.fixedNote}</span>
                            ) : (h.lan_via?.length ?? 0) > 0 ? (
                              // 社内の行き先で通している行：「止める」（ふつうの一覧から外す）では止まらないので、社内の行き先から外すボタンを出す
                              <button type="button" className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]" onClick={() => void act(async () => { for (const v of h.lan_via ?? []) await egressLanRemove(v); })}>
                                <Ban size={12} />{L.lanRowRemove((h.lan_via ?? []).join("・"))}
                              </button>
                            ) : lanBlocked ? (
                              lanSet.has(h.host.toLowerCase()) ? (
                                <span className="text-[11px] text-[var(--color-muted)]">{L.lanRowListed}</span>
                              ) : (
                                <button type="button" className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--color-accent)] text-white" onClick={() => void addLan(h.host)}>
                                  <Check size={12} />{L.lanRow}
                                </button>
                              )
                            ) : ov?.mode === "allowlist" && (via.length > 0 ? (
                              <button type="button" className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]" onClick={() => void act(async () => { for (const a of via) await egressRemoveHost(a); })}>
                                <Ban size={12} />{parents.length === 0 ? L.block : L.blockVia(parents.join("・"))}
                              </button>
                            ) : (
                              <button type="button" className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--color-accent)] text-white" onClick={() => void act(() => egressAllowHost(h.host))}>
                                <Check size={12} />{L.allow}
                              </button>
                            ))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="border border-[var(--color-border)] rounded-xl p-4 space-y-3">
            <h3 className="font-bold">{L.roomTitle}</h3>
            <ul className="list-disc pl-5 space-y-0.5 text-[12.5px]">
              {L.roomBullets.map((b) => <li key={b}>{b}</li>)}
            </ul>
            <p className="rounded-lg bg-[var(--color-surface)] px-3 py-2">
              {installDone ? L.installed : room ? room.message : statusFailed ? L.statusFailed : L.checking}
              {statusFailed && !room && (
                <button type="button" className="ml-2 px-2 py-0.5 rounded border border-[var(--color-border)] bg-white" onClick={checkRoom}>{L.retry}</button>
              )}
            </p>
            {progress && <p className="flex items-center gap-2 text-[var(--color-accent)]"><Loader2 size={14} className="animate-spin" />{progress}</p>}
            <div className="flex flex-wrap gap-2">
              {room && room.supported && !room.wsl_ok && (
                <button type="button" className="px-3 py-1.5 rounded-lg bg-[var(--color-accent)] text-white" disabled={roomBusy} onClick={() => void installWsl()}>{L.install}</button>
              )}
              {room && room.wsl_ok && (
                <button type="button" disabled={roomBusy} className="px-3 py-1.5 rounded-lg bg-[var(--color-accent)] text-white disabled:opacity-50" onClick={() => void createRoom()}>
                  {roomBusy ? L.creating : room.exists ? L.recreate : L.create}
                </button>
              )}
              {room?.exists && !roomBusy && (
                <button type="button" className="px-3 py-1.5 rounded-lg border border-[var(--color-border)] hover:bg-red-50 hover:text-red-700" onClick={() => setConfirmRemove(true)}>{L.remove}</button>
              )}
            </div>
            {confirmRemove && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2" role="alertdialog">
                <p>{L.removeConfirm}</p>
                <div className="flex gap-2">
                  <button type="button" className="px-3 py-1 rounded bg-red-600 text-white" onClick={() => void removeRoom()}>{L.remove}</button>
                  <button type="button" className="px-3 py-1 rounded border border-[var(--color-border)] bg-white" onClick={() => setConfirmRemove(false)}>{L.close}</button>
                </div>
              </div>
            )}
            <label className={`flex items-start gap-2 ${room?.ready ? "" : "opacity-50"}`}>
              <input type="checkbox" className="mt-0.5" checked={useRoom} disabled={!room?.ready && !useRoom} onChange={(e) => toggleUseRoom(e.target.checked)} />
              <span>
                <span className="font-semibold">{L.useRoom}</span>
                <span className="block text-[11.5px] text-[var(--color-muted)]">{L.useRoomHint}</span>
                <span className="block text-[11.5px] text-[var(--color-muted)]">{L.loginNote}</span>
              </span>
            </label>

            <div className="border-t border-[var(--color-border)] pt-3 space-y-2">
              <h4 className="font-semibold">{L.lanTitle}</h4>
              <p className="text-[11.5px] text-[var(--color-muted)]">{L.lanLead}</p>
              <form
                className="flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (lanInput.trim()) void addLan(lanInput);
                }}
              >
                <input
                  type="text"
                  value={lanInput}
                  onChange={(e) => setLanInput(e.target.value)}
                  placeholder={L.lanPlaceholder}
                  aria-label={L.lanTitle}
                  className="flex-1 min-w-[220px] border border-[var(--color-border)] rounded-md px-2 py-1 text-[12.5px]"
                />
                <button type="submit" disabled={!lanInput.trim()} className="px-3 py-1 rounded-md bg-[var(--color-accent)] text-white disabled:opacity-40">{L.lanAdd}</button>
              </form>
              {lanNote && <p className="text-[11.5px] text-emerald-700" role="status">{lanNote}</p>}
              {lanList.length === 0 ? (
                <p className="text-[11.5px] text-[var(--color-muted)]">{L.lanEmpty}</p>
              ) : (
                <ul className="space-y-1">
                  {lanList.map((e) => (
                    <li key={e} className="flex items-center gap-2 text-[12.5px]">
                      <span className="flex-1 break-all font-mono">{e}</span>
                      <button type="button" className="px-2 py-0.5 rounded border border-[var(--color-border)] hover:bg-red-50 hover:text-red-700" onClick={() => void act(() => egressLanRemove(e))}>
                        {L.lanRemove}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
