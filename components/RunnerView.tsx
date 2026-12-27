"use client";

/**
 * RUNner の画面（サイドバーの「ターミナル」の下）。
 * WEB の RUNner（UNIHUB）で始まった仕事の進み具合を流す。前はターミナルのペインに映していたが、ここへ移した。
 * - 仕事が始まったら（AIオフィスの見張り → onRunPane）、左の一覧に足し、右に進み具合（RunPane）を出す
 * - 画面を切り替えても見張りを続けられるよう、本体（page.tsx）では常に置いたまま隠す
 * - 一覧は localStorage に残す（アプリを開き直しても、終わった仕事の記録をもう一度見られる）
 */
import { useEffect, useId, useRef, useState } from "react";
import { Activity, ClipboardList, ExternalLink, X } from "lucide-react";
import clsx from "clsx";
import { useTranslation } from "@/lib/i18n";
import RunPane from "@/components/RunPane";
import { onRunPane, type RunPaneRequest } from "@/lib/office/run-view";
import { RUN_SITE_URL } from "@/lib/office/run-link";
import { openExternal } from "@/lib/preview-window";
import { isTauri } from "@/lib/tauri";
import { showToast } from "@/lib/toast";

export interface RunnerItem extends RunPaneRequest {
  /** 最後に始まった時刻（新しい順に並べる） */
  at: number;
}

const STORE_KEY = "unicrew.runner.v1";
/** 一覧に残す数（古いものから外す） */
const KEEP = 30;

export function loadRunnerItems(raw: string | null): RunnerItem[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is RunnerItem => !!x && typeof x.key === "string" && typeof x.folder === "string" && typeof x.title === "string" && typeof x.at === "number")
      .slice(0, KEEP);
  } catch {
    return [];
  }
}

/** 始まった仕事を一覧に入れる（同じゴールは1行。上へ上げて、題名と場所を新しくする） */
export function addRunnerItem(list: RunnerItem[], req: RunPaneRequest, at: number): RunnerItem[] {
  const old = list.find((r) => r.key === req.key);
  const item: RunnerItem = { key: req.key, folder: req.folder, title: req.title || old?.title || "", at };
  return [item, ...list.filter((r) => r.key !== req.key)].slice(0, KEEP);
}

/** 選んでいる仕事が一覧から外れたら（30件を超えた・消した）、残っている先頭を選ぶ（右が空にならないように・監査 第3回） */
export function keepSelection(list: RunnerItem[], selected: string | null): string | null {
  if (selected && list.some((r) => r.key === selected)) return selected;
  return list[0]?.key ?? null;
}

// 個々の依頼とボタンは本人用の窓で RUNner が表示・更新する。ここでは件数も判断結果も保持しない。
function RunnerApprovals({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const opening = useRef(false);
  const [busy, setBusy] = useState(false);
  const description = useId();
  const [desktop, setDesktop] = useState(false);
  useEffect(() => { setDesktop(isTauri()); }, []);
  const open = async () => {
    if (opening.current) return;
    opening.current = true;
    setBusy(true);
    try {
      if (isTauri()) {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("runner_approvals");
      } else {
        await openExternal(RUN_SITE_URL + "/approvals");
      }
    } catch {
      showToast(t("runner.approvalsFailed"), "error");
    } finally {
      opening.current = false;
      setBusy(false);
    }
  };
  return (
    <div className={compact ? "mb-2" : undefined}>
      <button
        type="button"
        onClick={() => void open()}
        disabled={busy}
        aria-busy={busy}
        title={t("runner.approvalsHint")}
        aria-describedby={desktop ? description : undefined}
        className={clsx(
          "inline-flex min-h-9 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium disabled:opacity-60",
          compact
            ? "w-full border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] hover:bg-[var(--color-picked)]"
            : "bg-indigo-700 text-white hover:bg-indigo-800",
        )}
      >
        <ClipboardList size={16} aria-hidden />
        {t("runner.approvals")}
      </button>
      {desktop && (
        <div className="mt-2 text-xs leading-relaxed text-[var(--color-muted)]">
          <p id={description}>{t("runner.approvalsSignIn")}</p>
          <button
            type="button"
            className="mt-1 inline-flex min-h-7 items-center gap-1 underline underline-offset-2"
            onClick={() => void openExternal(RUN_SITE_URL + "/approvals")}
          >
            <ExternalLink size={13} aria-hidden />
            {t("runner.approvalsOutside")}
          </button>
        </div>
      )}
    </div>
  );
}

interface Props {
  active: boolean;
  /** まだ見ていない新しい仕事の数（サイドバーに出す） */
  onUnseenChange?: (n: number) => void;
}

export default function RunnerView({ active, onUnseenChange }: Props) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const [items, setItems] = useState<RunnerItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [unseen, setUnseen] = useState<Set<string>>(new Set());
  const activeRef = useRef(active);
  activeRef.current = active;
  const loaded = useRef(false);

  useEffect(() => {
    let list: RunnerItem[] = [];
    try {
      list = loadRunnerItems(localStorage.getItem(STORE_KEY));
    } catch {
      /* 読めなければ空から */
    }
    setItems((cur) => (cur.length ? cur : list));
    setSelected((s) => s ?? list[0]?.key ?? null);
    loaded.current = true;
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(items));
    } catch {
      /* 残せなくても画面には出す */
    }
  }, [items]);

  // 仕事が始まったら一覧に足す（見ている画面は切り替えない＝作業中の手を止めない）
  useEffect(() => {
    return onRunPane((req) => {
      setItems((cur) => addRunnerItem(cur, req, Date.now()));
      setSelected((s) => s ?? req.key);
      if (!activeRef.current) setUnseen((u) => new Set(u).add(req.key));
      if (!req.found) showToast(tRef.current("runner.started", { title: req.title.slice(0, 30) || req.key }));
    });
  }, []);

  // 選んでいる仕事が一覧から外れたら、残っている先頭を選ぶ
  useEffect(() => {
    setSelected((s) => keepSelection(items, s));
  }, [items]);

  // 開いたら「まだ見ていない」を消す
  useEffect(() => {
    if (active) setUnseen(new Set());
  }, [active]);
  useEffect(() => {
    onUnseenChange?.(unseen.size);
  }, [unseen, onUnseenChange]);

  const remove = (key: string) => {
    setItems((cur) => {
      const next = cur.filter((r) => r.key !== key);
      setSelected((s) => (s === key ? next[0]?.key ?? null : s));
      return next;
    });
  };

  if (items.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="max-w-md text-center text-sm text-[var(--color-muted)] space-y-3">
          <Activity size={28} className="mx-auto opacity-60" />
          <p>{t("runner.empty")}</p>
          <div><RunnerApprovals /></div>
          <button type="button" className="inline-flex items-center gap-1 underline" onClick={() => void openExternal(RUN_SITE_URL)}>
            <ExternalLink size={13} />
            {t("runner.openSite")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex min-w-0 min-h-0">
      <div className="w-60 shrink-0 border-r border-[var(--color-border)] overflow-y-auto p-2 space-y-1">
        <RunnerApprovals compact />
        <div className="px-2 pb-1 text-[11px] text-[var(--color-muted)]">{t("runner.listTitle")}</div>
        {items.map((r) => (
          <div
            key={r.key}
            className={clsx(
              "group flex items-start gap-1 rounded-md px-2 py-1.5 text-sm cursor-pointer",
              selected === r.key ? "bg-[var(--color-picked)] shadow-sm border border-[var(--color-border)]" : "hover:bg-[var(--color-surface)]",
            )}
            onClick={() => setSelected(r.key)}
          >
            <div className="flex-1 min-w-0">
              <div className="truncate">{r.title || r.key}</div>
              <div className="text-[10.5px] text-[var(--color-muted)]">{new Date(r.at).toLocaleString()}</div>
            </div>
            <button
              type="button"
              className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--color-surface)]"
              title={t("runner.remove")}
              aria-label={t("runner.remove")}
              onClick={(e) => {
                e.stopPropagation();
                remove(r.key);
              }}
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
      <div className="flex-1 min-w-0 min-h-0 relative">
        {/* 全部の仕事を置いたまま、選んだものだけ見せる（押して話すの送り先・届いたかの見張りを切らさない） */}
        {items.map((r) => (
          // 🚨 鍵にフォルダも入れる：同じゴールが別のフォルダで始まったら、前の表示・止める先を引き継がずに作り直す（監査 第3回）
          <div key={`${r.key}|${r.folder}`} data-ptt-id={`run:${r.key}`} className={selected === r.key ? "absolute inset-0 flex flex-col" : "hidden"}>
            <RunPane goalKey={r.key} folder={r.folder} title={r.title} />
          </div>
        ))}
      </div>
    </div>
  );
}
