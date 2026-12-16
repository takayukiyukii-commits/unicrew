import type { Locale } from "../i18n";
import { withRoutineTurn } from "../routine-delivery";
import { checkWorktree, createFilePoint, currentBranch, previewFilePoint, restoreFilePoint } from "../tauri";
import { withOnlyWindow } from "../worktree-window";
import { canCopyInstruction } from "./conversation-fork";
import { needsFileCheck } from "./projects";
import { withHandoffLock } from "./handoff";
import { isRunCurrent, loadOffices, needsRecoverySave, saveRun } from "./store";
import { canRewind, filePoint, freshSession, isOid, matchesReview, matchingPoint, rewindNeighbors, rewindRun, rewindTarget, type FileReview } from "./rewind";
import type { TurnPick } from "./turn-model";
import type { Office, OfficeRun } from "./types";
import type { OfficeRunner } from "./runner";

interface Host {
  office: Office;
  run: OfficeRun;
  locale: Locale;
  enabled: boolean;
  current: () => { office: Office | null; run: OfficeRun | null; runner: OfficeRunner | null; text: string; terminal: boolean };
  begin: () => void;
  end: () => void;
  sameAuth: () => boolean;
  publish: (next: OfficeRun) => void;
}

export type RewindActions = ReturnType<typeof rewindActions>;

function changed(): never { throw new Error("CHECKPOINT_CHANGED"); }

async function location(office: Office, others: string[]) {
  const folder = office.workspace;
  if (!folder) throw new Error("CHECKPOINT_GIT");
  if (office.worktree) await checkWorktree(folder, office.worktree.root, office.worktree.branch, others);
  if (office.localBranch && !office.worktree && await currentBranch(folder) !== office.localBranch.current) changed();
  return folder;
}

export function rewindActions(host: Host) {
  const { office, run, locale } = host;
  const ready = host.enabled && canRewind(office, run);
  const check = (state: OfficeRun, files: boolean) => {
    const live = host.current();
    if (!ready || live.office !== office || live.run !== state || !live.runner || !isRunCurrent(office.id) ||
        needsRecoverySave(state) || !canRewind(office, state)) changed();
    if (files && live.terminal) throw new Error("CHECKPOINT_TERMINAL");
    return live.runner;
  };
  const others = (state: OfficeRun, ids?: readonly string[]) => rewindNeighbors(office, state, loadOffices(), ids);

  const record = async (text: string, pick?: TurnPick) => {
    check(run, true);
    if (!canCopyInstruction(text)) throw new Error("CHECKPOINT_TEXT");
    host.begin();
    try {
      // 記録中に他の窓が同じ会話を開いて、古い状態から指示を送るのを防ぐ。
      const create = () => withHandoffLock(() => withRoutineTurn(async (ids) => {
        check(run, true);
        if (host.current().text.trim() !== text || !text || !host.sameAuth()) changed();
        const list = others(run, ids);
        const folder = await location(office, list);
        const point = await createFilePoint(folder, office.id, list);
        if (!isOid(point?.oid)) throw new Error("CHECKPOINT_GIT");
        await location(office, list);
        const runner = check(run, true);
        if (!host.sameAuth() || host.current().text.trim() !== text ||
            JSON.stringify(others(run, ids)) !== JSON.stringify(list)) changed();
        if (!runner.sendRecorded(text, filePoint(office, point.oid), pick)) throw new Error("CHECKPOINT_SAVE");
      }));
      await withOnlyWindow(async () => { await create(); });
    } finally {
      host.end();
    }
  };

  const preview = async (id: string) => {
    const target = rewindTarget(run, id);
    const point = matchingPoint(office, target);
    if (!point) throw new Error("CHECKPOINT_MISSING");
    check(run, true);
    const list = await withRoutineTurn((ids) => others(run, ids));
    const folder = await location(office, list);
    const review = await previewFilePoint(folder, office.id, point.oid, list);
    check(run, true);
    if (!review || !matchesReview(review, office, target)) changed();
    return review;
  };

  const changeSession = async (action: { id: string | null; review?: FileReview } | { fresh: string }) => {
    const id = "fresh" in action ? null : action.id;
    const review = "fresh" in action ? undefined : action.review;
    if ("fresh" in action && host.current().text !== action.fresh) changed();
    const runner = check(run, !!review);
    const target = id === null ? undefined : rewindTarget(run, id);
    if (review && (!target || !matchesReview(review, office, target))) changed();
    if (target && host.current().text) throw new Error("CHECKPOINT_DRAFT");
    host.begin();
    try {
      await withRoutineTurn((ids) => { check(run, !!review); others(run, ids); });
      // AI の送信処理もフォルダ移動を待つので、停止してから書き戻し側の順番を取る。
      check(run, !!review);
      await runner.suspendForBranch();
      const suspended = host.current().run;
      if (!suspended || suspended.log !== run.log) changed();
      const applySaved = () => withHandoffLock(() => withRoutineTurn(async (ids) => {
        check(suspended, !!review);
        const list = others(suspended, ids);
        if (review) await location(office, list);
        check(suspended, !!review);
        if (target && host.current().text) throw new Error("CHECKPOINT_DRAFT");
        if (JSON.stringify(list) !== JSON.stringify(others(suspended, ids))) changed();
        if ("fresh" in action && host.current().text !== action.fresh) changed();
        const next = "fresh" in action ? freshSession(office, suspended)
          : rewindRun(office, suspended, id, Date.now(), locale, review);
        // 容量不足時は元の会話とファイルを残す。途中終了時は結果未確認の印を残す。
        if (!saveRun(next)) throw new Error("CHECKPOINT_SAVE");
        host.publish(next);
        if (!review) return;
        let safety: string | undefined;
        try {
          const result = await restoreFilePoint(review, list);
          if (!result || !isOid(result.safety_oid) || result.restored !== review.restore.length ||
              result.deleted !== review.remove.length) throw new Error("CHECKPOINT_UNCERTAIN");
          safety = result.safety_oid;
        } catch (error) {
          const code = error instanceof Error ? error.message : String(error);
          const partial = /^CHECKPOINT_PARTIAL:([a-f0-9]+)$/.exec(code);
          // 本体が変更前に中止したと分かるときだけ、会話も変更前に戻す。通信断なら結果を決めつけない。
          const uncertain = !code.startsWith("CHECKPOINT_BEFORE:");
          const fallback: OfficeRun = uncertain ? {
            ...next, rewind: { ...next.rewind!, files: "unknown", safety: isOid(partial?.[1]) ? partial[1] : undefined },
          } : suspended;
          if (host.current().run !== next || !isRunCurrent(office.id)) throw new Error("CHECKPOINT_UNCERTAIN");
          // 番号を受け取った後に容量が尽きても画面に残し、通常の保存処理でもう一度試す。
          const saved = saveRun(fallback);
          if (saved || uncertain) host.publish(fallback);
          if (!saved || uncertain) throw new Error("CHECKPOINT_UNCERTAIN");
          throw new Error(code.slice("CHECKPOINT_BEFORE:".length));
        }
        const done: OfficeRun = { ...next, rewind: { ...next.rewind!, files: "restored", safety } };
        if (host.current().run !== next || !isRunCurrent(office.id)) throw new Error("CHECKPOINT_UNCERTAIN");
        if (!saveRun(done)) {
          host.publish({ ...done, rewind: { ...done.rewind!, files: "unknown" } });
          throw new Error("CHECKPOINT_UNCERTAIN");
        }
        host.publish(done);
      }));
      if (review) await withOnlyWindow(async () => { await applySaved(); });
      else await applySaved();
      return target?.text;
    } finally {
      host.end();
    }
  };
  const acknowledge = async () => {
    host.begin();
    try {
      await withRoutineTurn((ids) => {
        const live = host.current();
        if (live.office !== office || live.run !== run || !run.rewind || !needsFileCheck(run) ||
            !isRunCurrent(office.id) || needsRecoverySave(run) ||
            ids?.filter((item) => item === office.id).length !== 1) changed();
        const checked: OfficeRun = { ...run, rewind: { ...run.rewind, files: "checked" } };
        if (!saveRun(checked)) throw new Error("CHECKPOINT_SAVE");
        host.publish(checked);
      });
    } finally {
      host.end();
    }
  };
  const apply = (id: string | null, review?: FileReview) => changeSession({ id, review });
  const fresh = (text: string) => changeSession({ fresh: text });
  return { ready, record, preview, apply, fresh, acknowledge };
}
