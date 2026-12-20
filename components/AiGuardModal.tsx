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
import { announceRoomChange, onAskAiGuard } from "@/components/RoomOutsideNote";

interface Props {
  open: boolean;
  onClose: () => void;
  /** 入力欄のそばの1行から開くとき。渡さなければ、この部品が自分で開く */
  onAsk?: () => void;
}

function timeLabel(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function AiGuardModal({ open: opened, onClose, onAsk }: Props) {
  const [asked, setAsked] = useState(false);
  const open = opened || asked;
  useEffect(() => onAskAiGuard(onAsk ?? (() => setAsked(true))), [onAsk]);
  const close = () => { setAsked(false); onClose(); };
  const { locale, t } = useTranslation();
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
    const timer = setInterval(() => void refresh(), 2000);
    checkRoom();
    let un: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen<{ step: string; text: string }>("room://progress", (e) => setProgress(e.payload.text)))
      .then((f) => (un = f))
      .catch(() => {});
    return () => {
      clearInterval(timer);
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
      setLanNote(t("aiGuard.lanAdded"));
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
    if (!ok) setError(t("aiGuard.saveFailed"));
    announceRoomChange();
    return ok;
  };

  const removeRoom = async () => {
    setConfirmRemove(false);
    setError("");
    setRoomBusy(true);
    setProgress(t("aiGuard.removing"));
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
    setProgress(t("aiGuard.installing"));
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
    setProgress(t("aiGuard.creating"));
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
    { id: "record", label: t("aiGuard.modeRecord"), hint: t("aiGuard.modeRecordHint") },
    { id: "allowlist", label: t("aiGuard.modeAllow"), hint: t("aiGuard.modeAllowHint") },
    { id: "off", label: t("aiGuard.modeOff"), hint: t("aiGuard.modeOffHint") },
  ];

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true" aria-labelledby="ai-guard-title">
      <div className="bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] rounded-xl shadow-2xl w-full max-w-3xl flex flex-col max-h-[92vh]">
        <div className="shrink-0 px-5 py-3 border-b border-[var(--color-border)] flex items-center gap-2">
          <Shield size={16} className="text-[var(--color-panel-accent)]" />
          <h2 id="ai-guard-title" className="font-bold text-[15px] flex-1">{t("aiGuard.title")}</h2>
          <button type="button" onClick={close} className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)]" aria-label={t("aiGuard.close")}>
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-[13px]">
          <p className="text-[var(--color-muted)]">{t("aiGuard.lead")}</p>
          {error && <p className="rounded-lg bg-red-50 text-red-700 px-3 py-2 break-words" role="alert">{error}</p>}

          <section className="border border-[var(--color-border)] rounded-xl p-4 space-y-3">
            <div className="flex items-center gap-2">
              <h3 className="font-bold flex-1">{t("aiGuard.egressTitle")}</h3>
              <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${ov?.running && ov.mode !== "off" ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-600"}`}>
                {ov?.running && ov.mode !== "off" ? t("aiGuard.running") : t("aiGuard.stopped")}
              </span>
            </div>
            {!ov?.running && room?.exists && <p className="text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.stoppedRoomNote")}</p>}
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
            <p className="text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.roomOnlyNote")}</p>
            <p className="text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.chatOnPc")} {t("aiGuard.wslNote")}</p>
            {ov?.mode === "allowlist" && <p className="text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.allowedHint")}</p>}

            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={onlyBlocked} onChange={(e) => setOnlyBlocked(e.target.checked)} />
                {t("aiGuard.onlyBlocked")}
              </label>
              <span className="flex-1" />
              {ov?.log_dir && (
                <button type="button" className="flex items-center gap-1 px-2 py-1 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]"
                  onClick={() => void act(async () => { const { invoke } = await import("@tauri-apps/api/core"); await invoke("reveal_in_file_manager", { path: ov.log_dir }); })}>
                  <FolderOpen size={13} />{t("aiGuard.openFolder")}
                </button>
              )}
              <button type="button" className="flex items-center gap-1 px-2 py-1 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]" onClick={() => void act(egressClear)}>
                {t("aiGuard.clear")}
              </button>
              {ov?.mode === "allowlist" && (
                <button type="button" className="flex items-center gap-1 px-2 py-1 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]" onClick={() => void act(egressResetAllow)}>
                  <RotateCcw size={13} />{t("aiGuard.resetAllow")}
                </button>
              )}
            </div>

            {rows.length === 0 ? (
              <p className="text-[var(--color-muted)] py-3 text-center">{onlyBlocked && (ov?.hosts.length ?? 0) > 0 ? t("aiGuard.emptyBlocked") : t("aiGuard.empty")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[12px]">
                  <thead className="text-left text-[var(--color-muted)]">
                    <tr>
                      <th className="py-1 pr-2 font-normal">{t("aiGuard.colAi")}</th>
                      <th className="py-1 pr-2 font-normal">{t("aiGuard.colHost")}</th>
                      <th className="py-1 pr-2 font-normal text-right">{t("aiGuard.colCount")}</th>
                      <th className="py-1 pr-2 font-normal text-right">{t("aiGuard.colAmount")}</th>
                      <th className="py-1 pr-2 font-normal">{t("aiGuard.colLast")}</th>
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
                            {h.blocked > 0 && <span className="ml-1 text-[10.5px] px-1.5 rounded bg-red-50 text-red-700">{t("aiGuard.blocked", { count: h.blocked })}</span>}
                          </td>
                          <td className="py-1 pr-2 text-right">{h.count}</td>
                          <td className="py-1 pr-2 text-right whitespace-nowrap">{formatBytes(h.sent)} / {formatBytes(h.received)}</td>
                          <td className="py-1 pr-2 whitespace-nowrap">{timeLabel(h.last_ts)}</td>
                          <td className="py-1 text-right">
                            {fixed ? (
                              <span className="text-[11px] text-[var(--color-muted)]">{t("aiGuard.fixedNote")}</span>
                            ) : (h.lan_via?.length ?? 0) > 0 ? (
                              // 社内の行き先で通している行：「止める」（ふつうの一覧から外す）では止まらないので、社内の行き先から外すボタンを出す
                              <button type="button" className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]" onClick={() => void act(async () => { for (const v of h.lan_via ?? []) await egressLanRemove(v); })}>
                                <Ban size={12} />{t("aiGuard.lanRowRemove", { value: (h.lan_via ?? []).join(" / ") })}
                              </button>
                            ) : lanBlocked ? (
                              lanSet.has(h.host.toLowerCase()) ? (
                                <span className="text-[11px] text-[var(--color-muted)]">{t("aiGuard.lanRowListed")}</span>
                              ) : (
                                <button type="button" className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--color-accent)] text-white" onClick={() => void addLan(h.host)}>
                                  <Check size={12} />{t("aiGuard.lanRow")}
                                </button>
                              )
                            ) : ov?.mode === "allowlist" && (via.length > 0 ? (
                              <button type="button" className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]" onClick={() => void act(async () => { for (const a of via) await egressRemoveHost(a); })}>
                                <Ban size={12} />{parents.length === 0 ? t("aiGuard.block") : t("aiGuard.blockVia", { host: parents.join(" / ") })}
                              </button>
                            ) : (
                              <button type="button" className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--color-accent)] text-white" onClick={() => void act(() => egressAllowHost(h.host))}>
                                <Check size={12} />{t("aiGuard.allow")}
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
            <h3 className="font-bold">{t("aiGuard.roomTitle")}</h3>
            <ul className="list-disc pl-5 space-y-0.5 text-[12.5px]">
              {[1, 2, 3, 4].map((n) => <li key={n}>{t(`aiGuard.room.bullet${n}`)}</li>)}
            </ul>
            <p className="rounded-lg bg-[var(--color-surface)] px-3 py-2">
              {installDone ? t("aiGuard.installed") : room ? room.message : statusFailed ? t("aiGuard.statusFailed") : t("aiGuard.checking")}
              {statusFailed && !room && (
                <button type="button" className="ml-2 px-2 py-0.5 rounded border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)]" onClick={checkRoom}>{t("aiGuard.retry")}</button>
              )}
            </p>
            {progress && <p className="flex items-center gap-2 text-[var(--color-panel-accent)]"><Loader2 size={14} className="animate-spin" />{progress}</p>}
            <div className="flex flex-wrap gap-2">
              {room && room.supported && !room.wsl_ok && (
                <button type="button" className="px-3 py-1.5 rounded-lg bg-[var(--color-accent)] text-white" disabled={roomBusy} onClick={() => void installWsl()}>{t("aiGuard.install")}</button>
              )}
              {room && room.wsl_ok && (
                <button type="button" disabled={roomBusy} className="px-3 py-1.5 rounded-lg bg-[var(--color-accent)] text-white disabled:opacity-50" onClick={() => void createRoom()}>
                  {roomBusy ? t("aiGuard.creating") : room.exists ? t("aiGuard.recreate") : t("aiGuard.create")}
                </button>
              )}
              {room?.exists && !roomBusy && (
                <button type="button" className="px-3 py-1.5 rounded-lg border border-[var(--color-border)] hover:bg-red-50 hover:text-red-700" onClick={() => setConfirmRemove(true)}>{t("aiGuard.remove")}</button>
              )}
            </div>
            {confirmRemove && (
              <div className="rounded-lg border border-red-200 bg-red-50 text-red-900 p-3 space-y-2" role="alertdialog">
                <p>{t("aiGuard.removeConfirm")}</p>
                <div className="flex gap-2">
                  <button type="button" className="px-3 py-1 rounded bg-red-600 text-white" onClick={() => void removeRoom()}>{t("aiGuard.remove")}</button>
                  <button type="button" className="px-3 py-1 rounded border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)]" onClick={() => setConfirmRemove(false)}>{t("aiGuard.close")}</button>
                </div>
              </div>
            )}
            <label className={`flex items-start gap-2 ${room?.ready ? "" : "opacity-50"}`}>
              <input type="checkbox" className="mt-0.5" checked={useRoom} disabled={!room?.ready && !useRoom} onChange={(e) => toggleUseRoom(e.target.checked)} />
              <span>
                <span className="font-semibold">{t("aiGuard.useRoom")}</span>
                <span className="block text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.useRoomHint")}</span>
                <span className="block text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.roomChatNote")}</span>
                <span className="block text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.loginNote")}</span>
                <span className="block text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.gitInRoom")}</span>
              </span>
            </label>

            <div className="border-t border-[var(--color-border)] pt-3 space-y-2">
              <h4 className="font-semibold">{t("aiGuard.lanTitle")}</h4>
              <p className="text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.lanLead")}</p>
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
                  placeholder={t("aiGuard.lanPlaceholder")}
                  aria-label={t("aiGuard.lanTitle")}
                  className="flex-1 min-w-[220px] border border-[var(--color-border)] rounded-md px-2 py-1 text-[12.5px]"
                />
                <button type="submit" disabled={!lanInput.trim()} className="px-3 py-1 rounded-md bg-[var(--color-accent)] text-white disabled:opacity-40">{t("aiGuard.lanAdd")}</button>
              </form>
              {lanNote && <p className="text-[11.5px] bg-emerald-50 text-emerald-800" role="status">{lanNote}</p>}
              {lanList.length === 0 ? (
                <p className="text-[11.5px] text-[var(--color-muted)]">{t("aiGuard.lanEmpty")}</p>
              ) : (
                <ul className="space-y-1">
                  {lanList.map((e) => (
                    <li key={e} className="flex items-center gap-2 text-[12.5px]">
                      <span className="flex-1 break-all font-mono">{e}</span>
                      <button type="button" className="px-2 py-0.5 rounded border border-[var(--color-border)] hover:bg-red-50 hover:text-red-700" onClick={() => void act(() => egressLanRemove(e))}>
                        {t("aiGuard.lanRemove")}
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
