import { trackConversation } from "../routine-delivery";
import { markUnread, type ListSettings } from "./conversation-list";
import { canSeparate } from "./projects";
import type { OfficeRunner, RunnerHost } from "./runner";
import { detachRun, openOwnerRun, openReviewedRun } from "./store";
import { ownerReady, type OwnerInput } from "./owner-ready";
import type { Attachment } from "./attachments";
import { sameConversations } from "../worktree-cleanup";
import type { Office, OfficeInput, OfficeRun } from "./types";

interface Job {
  office: Office;
  runner: OfficeRunner;
  run: OfficeRun;
  listSettings: ListSettings;
  record: NonNullable<ReturnType<typeof detachRun>>;
  unlock?: () => void;
  timer?: ReturnType<typeof setTimeout>;
  failed?: boolean;
  settled?: () => void;
}

/** 本人が既に開始した仕事の受信先。定期実行の開始条件・同時実行数には触れない。 */
export class LiveConversations {
  private jobs = new Map<string, Job>();
  constructor(private count: (n: number) => void, private warn: () => void) {}

  private release(job: Job, dispose: boolean) {
    clearTimeout(job.timer);
    this.jobs.delete(job.office.id);
    job.unlock?.();
    if (dispose) job.runner.dispose();
    this.count(this.jobs.size);
  }

  private save(job: Job) {
    clearTimeout(job.timer);
    job.timer = undefined;
    if (this.jobs.get(job.office.id) !== job) return;
    if (!job.record.save(job.run)) {
      if (!job.failed) this.warn();
      job.failed = true;
      // 別窓の記録には書かない。容量不足だけなら結果をメモリに保って再試行する。
      if (!job.record.current()) this.release(job, true);
      else job.timer = setTimeout(() => this.save(job), 15000);
      return;
    }
    job.failed = false;
    if (canSeparate(job.run)) queueMicrotask(() => {
      if (this.jobs.get(job.office.id) === job && canSeparate(job.run) && !job.failed) {
        // 別の会話を見ている間に終わった仕事は、通常の一覧へ戻す前に未読の印を付ける。
        markUnread(job.office, job.listSettings);
        this.release(job, true);
        job.settled?.();
      }
    });
  }

  leave(office: Office, run: OfficeRun, runner: OfficeRunner, host: RunnerHost) {
    const record = detachRun(office, run);
    if (!record || this.jobs.has(office.id)) return false;
    this.register(office, run, runner, host, record);
    return true;
  }

  start(office: Office, expected: string | null, text: string, files: readonly Attachment[],
    host: RunnerHost, create: () => OfficeRunner, settled?: () => void, question?: string) {
    if (this.jobs.has(office.id) || host.getOffice()?.id === office.id || !this.hasRoom(1)) return false;
    return this.begin(office, openReviewedRun(office, expected, host.getLocale(), question), host, create,
      (runner) => runner.sendReviewed(text, files, question), settled);
  }

  /** 本人が自分の端末から送った一通で、画面に出していない会話を動かす。 */
  startForOwner(office: Office, expected: string | null, input: OwnerInput, host: RunnerHost, create: () => OfficeRunner, settled?: () => void) {
    if (this.jobs.has(office.id) || host.getOffice()?.id === office.id || !this.hasRoom(1)) return false;
    return this.begin(office, openOwnerRun(office, expected, host.getLocale(), (run) => ownerReady(office, run, input)), host, create,
      (runner) => runner.sendFromOwner(input), settled);
  }

  private begin(office: Office, record: (Job["record"] & { run: OfficeRun }) | null, host: RunnerHost, create: () => OfficeRunner,
    send: (runner: OfficeRunner) => boolean, settled?: () => void) {
    if (!record || !record.current()) return false;
    const runner = create();
    const job = this.register(office, record.run, runner, host, record);
    job.settled = settled;
    try {
      runner.attachInBackground();
      if (send(runner)) return true;
    } catch (error) {
      this.release(job, true);
      throw error;
    }
    this.release(job, true);
    return false;
  }

  /** 確認画面を出したときの仕事だけを止める。画面の移動後や再実行後には使えない。 */
  observe(office: Office) {
    const job = this.jobs.get(office.id);
    if (!job || job.failed || !job.record.current() || !sameConversations([job.office], [office])) return;
    const before = job.run;
    return {
      run: job.run,
      answer: (id:string, text:string) => this.jobs.get(office.id) === job && job.run === before &&
        !job.failed && job.record.current() && job.runner.sendReviewed(text, [], id),
      interrupt: () => {
        if (this.jobs.get(office.id) !== job || job.failed || !job.record.current() || canSeparate(job.run)) return false;
        // 表示した人数と待ち件数が同じでも、次の依頼に移っていたら止めない。
        // 送信のたびに新しくなる turnSource を比較する。返事の文字が増えただけなら同じ依頼。
        if (job.run.pending !== before.pending || job.run.pausedRequests !== before.pausedRequests ||
            job.run.waitingFiles !== before.waitingFiles || office.staff.some(({id}) => {
              const old = before.staff[id], current = job.run.staff[id];
              return old?.turnSource !== current?.turnSource || old?.status !== current?.status ||
                old?.started !== current?.started;
            })) return false;
        job.runner.dispatch({ t: "stop", at: Date.now() });
        return true;
      },
    };
  }

  private register(office: Office, run: OfficeRun, runner: OfficeRunner, host: RunnerHost, record: Job["record"]) {
    const settings = host.getSettings();
    const job: Job = { office, run, runner, record, listSettings: settings, unlock: trackConversation(office.id) };
    this.jobs.set(office.id, job);
    runner.showIn({
      background: true,
      detachedCurrent: (id) => id === office.id && this.jobs.get(id) === job && record.current(),
      savePublication: (next) => {
        if (this.jobs.get(office.id) !== job || !record.save(next)) return false;
        clearTimeout(job.timer);
        job.timer = undefined;
        job.failed = false;
        job.run = next;
        return true;
      },
      getOffice: () => office,
      getRun: () => job.run,
      getLocale: host.getLocale,
      getSettings: () => settings,
      setRun: (next) => {
        if (this.jobs.get(office.id) !== job || next.officeId !== office.id) return;
        const prev = job.run;
        job.run = next;
        if (canSeparate(next) || next.log !== prev.log || next.permissions !== prev.permissions ||
            next.approval !== prev.approval || next.routineResults !== prev.routineResults) this.save(job);
        else job.timer ??= setTimeout(() => this.save(job), 400);
      },
    });
    this.count(this.jobs.size);
    return job;
  }

  check(list: Office[]) {
    for (const job of this.jobs.values()) {
      if (!job.record.current() || JSON.stringify(list.find((o) => o.id === job.office.id)) !== JSON.stringify(job.office)) {
        this.release(job, true);
        this.warn();
      } else void job.runner.recheckFolders(list, this.warn);
    }
  }

  /** 裏で続いている会話を、本人の端末から読む・続ける。渡すのは、読んだ時点から仕事が変わっていないときだけ。 */
  deskChat(office: Office) {
    const job = this.jobs.get(office.id);
    if (!job || !sameConversations([job.office], [office])) return;
    const run = job.run;
    const ready = () => this.jobs.get(office.id) === job && job.run === run && !job.failed && job.record.current();
    return {
      office, run, ready,
      dispatch: (input: OfficeInput) => {
        if (!ready()) return false;
        job.runner.dispatch(input);
        return job.run !== run;
      },
      answer: (text: string, askId: string) => ready() && job.runner.answerFromOwner(text, askId),
    };
  }

  get size(){return this.jobs.size}

  hasRoom(count:number) { return Number.isInteger(count) && count > 0 && this.jobs.size + count <= 4; }
  has(id: string) { return this.jobs.has(id); }

  take(office: Office, host: RunnerHost) {
    const job = this.jobs.get(office.id);
    if (!job) return;
    if (JSON.stringify(job.office) !== JSON.stringify(office) || !job.record.take(job.run)) {
      this.release(job, true);
      this.warn();
      return;
    }
    this.release(job, false);
    job.runner.showIn(host);
    return { runner: job.runner, run: job.run };
  }

  close() {
    for (const job of this.jobs.values()) {
      if (!job.record.save(job.run)) this.warn();
      this.release(job, true);
    }
  }
}
