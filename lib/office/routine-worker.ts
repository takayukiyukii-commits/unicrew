import { hasPendingStop } from "./session-stop";
import type { Locale } from "../i18n";
import { projectKey } from "../project-settings";
import { trackConversation, type RoutineGate } from "../routine-delivery";
import { sameTarget, targetOf, type RoutineTarget } from "../routine-target";
import { loadSettings } from "../storage";
import { reviewedTeam } from "../routine-review";
import { isTauri } from "../tauri";
import type { AppSettings } from "../types";
import type { BossDelivery } from "./boss-bus";
import { markUnread } from "./conversation-list";
import { autoLevelOf, waitingForBoss } from "./engine";
import { canSeparate } from "./projects";
import { unaskedNames } from "../provider-registry";
import { OfficeRunner, type RunnerHost } from "./runner";
import { loadOffices, openRoutineRun } from "./store";
import type { Office, OfficeRun } from "./types";

export type BackgroundStatus = { id: string; name: string; label: string; waiting: boolean };

function overlaps(root: string, folder: string) {
  const normalize = (s: string) => projectKey(s, { caseInsensitive: true });
  const a = normalize(root);
  const b = normalize(folder);
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}

/** 既存の別フォルダを一つの会話だけが使い、許可を求めずに動く（ことがある）AI がいないときに限る（見ていない間に無断で進めない）。 */
export function backgroundOffice(target: RoutineTarget, list: Office[]) {
  const office = list.find((o) => o.id === target.id);
  if (!target.root || !office?.worktree || !sameTarget(target, targetOf(office)) ||
      !office.staff.some((s) => s.lead) || autoLevelOf(office) !== "ask" || unaskedNames(office.staff).length) return null;
  for (const other of list) {
    if (other === office) continue;
    const folder = other.worktree?.root ?? other.workspace;
    if (other.id === target.id || (folder && overlaps(target.root, folder))) return null;
  }
  return office;
}

type Job = {
  office: Office;
  run: OfficeRun;
  runner: OfficeRunner;
  record: NonNullable<ReturnType<typeof openRoutineRun>>;
  release: () => void;
};

/** この窓で別の会話を同時に一つだけ担当する。画面で選択中の会話には触れない。 */
export class RoutineWorker {
  private job?: Job;

  constructor(
    private status: (value: BackgroundStatus | null) => void,
    private warn: () => void,
  ) {}

  get id() { return this.job?.office.id; }

  start(target: RoutineTarget, text: string, gate: RoutineGate, settings: AppSettings, locale: Locale): BossDelivery {
    if (this.job || hasPendingStop(target.id) || !isTauri() || settings.authMode !== "subscription" || loadSettings().authMode !== "subscription" || !gate.background || !gate.routine ||
        gate.routine.manual || !text.trim()) return "routineBusy";
    const office = backgroundOffice(target, loadOffices());
    if (!office) return "differentTarget";
    if (gate.reviewedTeam !== undefined && (!gate.reviewedTeam || gate.reviewedTeam !== reviewedTeam(office, settings) ||
        gate.reviewedTeam !== reviewedTeam(office, loadSettings()))) return "differentTarget";
    const record = openRoutineRun(office, locale);
    if (!record) return "routineBusy";
    const release = trackConversation(office.id);
    if (!release) return "routineBusy";
    const commit = gate.background;
    let decision: BossDelivery = "recordFailed";
    const label = gate.routine.label;
    const runner = new OfficeRunner({
      background: true,
      getOffice: () => office,
      getRun: () => job.run,
      getSettings: () => settings,
      getLocale: () => locale,
      setRun: (next) => {
        if (this.job !== job) return;
        const before = job.run;
        job.run = next;
        // 途中の文字だけでは保存しない。確認への返事を受け取れるようセッション番号も残す。
        const waiting = waitingForBoss(next) > 0;
        const finished = canSeparate(next);
        const changed = before.routineResults !== next.routineResults || before.log !== next.log ||
          before.permissions !== next.permissions || before.approval !== next.approval ||
          Object.keys(next.staff).some((id) => next.staff[id].cliSessionId !== before.staff[id]?.cliSessionId);
        if (changed || finished) {
          if (before === record.run) {
            // 会話と予定の両方を書けてから、起動・送信を許す。
            let saved = false;
            const result = commit(office.id, () => (saved = record.save(next)));
            if (result !== "ready") {
              decision = result;
              if (saved && !record.rollback()) this.warn();
              this.close();
              return;
            }
            decision = "accepted";
            runner.attachInBackground();
          } else if (!record.save(next)) {
            this.close();
            this.warn();
            return;
          }
          this.status({ id: office.id, name: office.name, label, waiting });
        }
        if (finished) queueMicrotask(() => {
          if (this.job !== job || job.run !== next) return;
          this.close();
          // 開いていない会話の返事なので、一覧と畳んだ話題で気づけるよう未読にする。
          markUnread(office, settings);
        });
      },
    });
    const job: Job = { office, run: record.run, runner, record, release };
    this.job = job;
    runner.dispatch({ t: "boss", text, routine: gate.routine, at: Date.now() });
    return decision;
  }

  /** 保存済みの担当や作業場所が変わったら元の条件では続けない。 */
  check(list: Office[]) {
    const job = this.job;
    if (!job) return;
    const current = backgroundOffice(targetOf(job.office)!, list);
    if (JSON.stringify(current) !== JSON.stringify(job.office)) {
      this.stop();
      this.warn();
    } else {
      void job.runner.recheckFolders(list, this.warn);
    }
  }

  /** 会話の選択時は再起動扱いにせず、返事の途中や許可待ちも引き渡す。 */
  take(office: Office, host: RunnerHost) {
    const job = this.job;
    if (!job || job.office.id !== office.id) return null;
    this.check(loadOffices());
    if (this.job !== job || JSON.stringify(office) !== JSON.stringify(job.office) || !job.record.take(job.run)) {
      this.warn();
      return null;
    }
    job.runner.showIn(host);
    job.release();
    this.job = undefined;
    this.status(null);
    return { runner: job.runner, run: job.run };
  }

  stop() {
    this.job?.runner.dispatch({ t: "stop", at: Date.now() });
    this.close();
  }

  close() {
    const job = this.job;
    if (!job) return;
    this.job = undefined;
    job.runner.dispose();
    job.release();
    this.status(null);
  }
}
