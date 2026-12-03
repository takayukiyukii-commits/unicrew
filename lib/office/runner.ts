/**
 * 進行役（engine.ts）と、本物の AI（Tauri 経由の CLI）をつなぐ係。
 *
 * - 画面からの出来事と AI の実況を engine.step に渡し、返ってきた「外でやること」を実行する
 * - 社員1人＝AI のセッション1本。セッション ID は `office.<会社>.<社員>`
 * - ブラウザだけで開いたとき（Tauri でないとき）は、見本の実況（demo.ts）で動かす
 */
import type { Locale } from "../i18n";
import { listenAttentionActions, reportWorkDone, type AttentionAction } from "../attention";
import { openPreviewSession } from "../preview-window";
import { pickPrimary } from "../turn-artifacts";
import {
  agentPermissionResponse,
  agentSend,
  agentStart,
  agentStop,
  getApiKey,
  isTauri,
  listenAgentEvents,
  type AgentEvent,
} from "../tauri";
import { cliModelFor, type AppSettings } from "../types";
import { createDemoDriver, type DemoDriver } from "./demo";
import { autoLevelOf, step } from "./engine";
import { leadSystemPrompt, memberSystemPrompt } from "./protocol";
import { getRunBase, taskDoneBody, trackDone } from "./run-done";
import { placeDone } from "./run-done-io";
import type { AutoReply, Office, OfficeAgentEvent, OfficeEffect, OfficeInput, OfficeRun } from "./types";

const SID_PREFIX = "office.";

/** 起動のときに「会社の決まり（役割・名簿・合図）」を受け取らない AI。最初の伝言の頭に付けて渡す。 */
const RULES_IN_MESSAGE = new Set(["goose", "opencode", "codex-acp", "kiro", "kimi", "grok"]);
/** 前の続きから始めるとき、「会社の決まり」を読み直さない AI。続きのたびに伝言の頭に付けて渡す。 */
const RULES_ON_RESUME = new Set(["codex", "cursor"]);

/** 前の続きから始めてよいかを決める印（AI か作業フォルダが変わったら、前の会話の続きにはしない）。 */
export function sessionKeyOf(provider: string, workspace: string | null): string {
  return `${provider}|${workspace ?? ""}`;
}

/**
 * 次の送信の前に、起動し直しが要るか・伝言の頭に決まりを付けるかを決める。
 * running＝いま動いているセッションを起動したときの決まり（無ければ、このアプリを開いてからは起動していない）。
 */
/**
 * 完全自動の返事（社長の代わりの OK・おすすめで進めて）を、いま送ってよいか。
 * 頼んだ時は完全自動でも、送る直前（AI の起動し直しを待つ数秒など）に切られていたら送らない。
 */
export function autoReplyAllowed(current: Office | null, officeId: string): boolean {
  return !!current && current.id === officeId && autoLevelOf(current) === "full";
}

export function planSend(args: { started: boolean; running: { key: string; rules: string } | null; savedKey: string | undefined; key: string; rules: string; provider: string; hasResume: boolean }): { restart: boolean; resume: boolean; prefixRules: boolean } {
  const changed = !!args.running && (args.running.key !== args.key || args.running.rules !== args.rules);
  // 「起動済み」の印があっても、いま動いているセッションの記録が無ければ起動し直す（止めたあとに遅れて届いた印など）
  const restart = !args.started || !args.running || changed;
  // 続きから始めるのは、AI と作業フォルダが前と同じときだけ
  const resume = restart && args.hasResume && (args.savedKey === undefined || args.savedKey === args.key) && (!args.running || args.running.key === args.key);
  // 決まりを伝言に付ける：起動で受け取らない AI／続きから始めるのに決まりが変わったとき（続きでは新しい決まりを読まない AI がある）
  const prefixRules = restart && (RULES_IN_MESSAGE.has(args.provider) || (resume && (RULES_ON_RESUME.has(args.provider) || (!!args.running && args.running.rules !== args.rules))));
  return { restart, resume, prefixRules };
}

/**
 * 通知のボタンの知らせを、進行役への出来事に直す。
 * 知らない札・知らないボタン・本文を押しただけ（窓が前に出るだけ）は null。
 * どの許可・どの確認への答えかは id で運ぶので、もう無い物への答えは進行役が捨てる。
 */
export function attentionInput(a: AttentionAction, at: number): OfficeInput | null {
  const i = a.tag.indexOf(":");
  if (i <= 0) return null;
  const kind = a.tag.slice(0, i);
  const id = a.tag.slice(i + 1);
  if (!id) return null;
  if (kind === "perm" && (a.action === "allow" || a.action === "deny")) return { t: "permission", askId: id, allow: a.action === "allow", at };
  if (kind === "approval" && a.action === "ok") return { t: "approve", ok: true, comment: "", at, approvalId: id };
  return null;
}

export function officeSid(officeId: string, staffId: string): string {
  return `${SID_PREFIX}${officeId}.${staffId}`;
}

export function parseOfficeSid(sid: string): { officeId: string; staffId: string } | null {
  if (!sid.startsWith(SID_PREFIX)) return null;
  const rest = sid.slice(SID_PREFIX.length);
  const i = rest.indexOf(".");
  if (i <= 0 || i === rest.length - 1) return null;
  return { officeId: rest.slice(0, i), staffId: rest.slice(i + 1) };
}

export interface RunnerHost {
  getOffice(): Office | null;
  getRun(): OfficeRun | null;
  setRun(run: OfficeRun): void;
  getSettings(): AppSettings;
  getLocale(): Locale;
  /** 自動プレビューを出してよいか・通知を出してよいか は settings から読む */
}

export class OfficeRunner {
  private unlisten: (() => void) | null = null;
  private unlistenActions: (() => void) | null = null;
  private demo: DemoDriver | null = null;
  /** 社員ごとの「起動→送信」を順番に流す（起動が終わる前に送らない） */
  private chains = new Map<string, Promise<void>>();
  /** 社員ごとの、いま動いているセッションを起動したときの決まり */
  private running = new Map<string, { key: string; rules: string }>();
  /** 社員ごとの「止めた回数」。止める前に頼まれた送信は、止めたあとに実行しない */
  private gens = new Map<string, number>();
  /** RUNner に「済んだタスク」として書き込んだ仕事（会社:始まりの時刻） */
  private runnerDone = new Set<string>();
  private disposed = false;

  constructor(private host: RunnerHost) {}

  async attach(): Promise<void> {
    if (isTauri()) {
      const un = await listenAgentEvents((ev) => this.onAgentEvent(ev));
      if (this.disposed) un();
      else this.unlisten = un;
      // 通知のボタン（許可する／許可しない／OKを出す）が押されたら、画面で押したのと同じ扱いにする
      const unA = await listenAttentionActions((a) => this.onAttentionAction(a)).catch(() => () => {});
      if (this.disposed) unA();
      else this.unlistenActions = unA;
    } else {
      this.demo = createDemoDriver((staffId, ev) => {
        this.dispatch({ t: "agent", staffId, ev, at: Date.now() });
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.unlisten?.();
    this.unlisten = null;
    this.unlistenActions?.();
    this.unlistenActions = null;
    this.demo?.dispose();
    this.demo = null;
  }

  private onAgentEvent(ev: AgentEvent): void {
    const sid = (ev as { session_id?: string }).session_id;
    if (!sid) return;
    const parsed = parseOfficeSid(sid);
    const office = this.host.getOffice();
    if (!parsed || !office || parsed.officeId !== office.id) return;
    const { session_id: _drop, ...rest } = ev as AgentEvent & { session_id?: string };
    void _drop;
    this.dispatch({ t: "agent", staffId: parsed.staffId, ev: rest as OfficeAgentEvent, at: Date.now() });
  }

  private onAttentionAction(a: AttentionAction): void {
    const input = attentionInput(a, Date.now());
    if (input) this.dispatch(input);
  }

  dispatch(input: OfficeInput): void {
    const office = this.host.getOffice();
    const run = this.host.getRun();
    if (!office || !run) return;
    const r = step(run, office, input, this.host.getLocale());
    this.host.setRun(r.run);
    for (const e of r.effects) this.perform(office, e);
  }

  private perform(office: Office, e: OfficeEffect): void {
    switch (e.t) {
      case "send": {
        const gen = this.gens.get(officeSid(office.id, e.staffId)) ?? 0;
        this.enqueue(e.staffId, () => this.send(office, e.staffId, e.text, gen, e.auto));
        return;
      }
      case "stop":
        this.gens.set(officeSid(office.id, e.staffId), (this.gens.get(officeSid(office.id, e.staffId)) ?? 0) + 1);
        this.enqueue(e.staffId, async () => {
          if (this.demo) this.demo.stop(e.staffId);
          else await agentStop(officeSid(office.id, e.staffId)).catch(() => {});
          this.running.delete(officeSid(office.id, e.staffId));
        });
        return;
      case "permission":
        if (!this.demo) {
          // 答えが届かなかったら（AI がもう止まっている等）、動いているふりをさせない
          void agentPermissionResponse(officeSid(office.id, e.staffId), e.requestId, e.allow ? "allow" : "deny").catch((err) => {
            this.dispatch({ t: "agent", staffId: e.staffId, ev: { kind: "error", message: err instanceof Error ? err.message : String(err) }, at: Date.now() });
          });
        }
        return;
      case "attention": {
        const s = this.host.getSettings();
        void reportWorkDone({ title: e.title, body: e.body, notify: s.notifyOnDone !== false, ask: e.ask }).catch(() => {});
        return;
      }
      case "runner_done": {
        // 同じ仕事（始まりの時刻）で2回書かない。RUNner を使っていない PC（置き場が無い）では何もしない
        const key = `${office.id}:${e.jobKey}`;
        if (this.demo || this.runnerDone.has(key)) return;
        this.runnerDone.add(key);
        const base = getRunBase();
        const body = base ? taskDoneBody(e.title, e.summary, Date.now()) : null;
        if (!base || !body) return;
        void placeDone(base, body).then((id) => { if (id) trackDone(id, e.title.slice(0, 30)); }).catch(() => {});
        return;
      }
      case "preview": {
        const s = this.host.getSettings();
        if (s.autoPreview === false || e.artifacts.length === 0) return;
        const primary = pickPrimary(e.artifacts);
        void openPreviewSession(
          { title: office.name, workspace: office.workspace, items: e.artifacts, selected: primary?.target ?? null, at: Date.now() },
          { focus: false },
        ).catch(() => {});
        return;
      }
    }
  }

  private enqueue(staffId: string, job: () => Promise<void>): void {
    const prev = this.chains.get(staffId) ?? Promise.resolve();
    const next = prev.then(job, job);
    this.chains.set(staffId, next);
    // 後ろに続きが無ければ、順番待ちの記録を片づける（消した社員の分をためない）
    void next.then(() => { if (this.chains.get(staffId) === next) this.chains.delete(staffId); });
  }

  private async send(office: Office, staffId: string, text: string, gen: number, auto?: AutoReply): Promise<void> {
    const staff = office.staff.find((s) => s.id === staffId);
    if (!staff) return;
    const sid0 = officeSid(office.id, staffId);
    /** 頼まれたあとに止められた・別の会社に切り替わった（この送信はもう要らない） */
    const cancelled = () => (this.gens.get(sid0) ?? 0) !== gen || this.host.getOffice()?.id !== office.id;
    if (cancelled()) return;
    /** 完全自動の返事なのに、送る前に自動が切られた：送らずに、社長の判断待ちへ戻す */
    const revoked = () => {
      if (!auto || autoReplyAllowed(this.host.getOffice(), office.id)) return false;
      this.dispatch({ t: "auto_revoked", staffId, auto, at: Date.now() });
      return true;
    };
    if (revoked()) return;
    if (this.demo) {
      this.demo.send(office, staff, text, this.host.getLocale());
      return;
    }
    const sid = officeSid(office.id, staffId);
    try {
      const rt = this.host.getRun()?.staff[staffId];
      const lead = office.staff.find((s) => s.lead) ?? null;
      const systemPrompt = staff.lead ? leadSystemPrompt(office, staff) : memberSystemPrompt(office, staff, lead);
      const model = cliModelFor(staff.provider, staff.model);
      const key = sessionKeyOf(staff.provider, office.workspace);
      const rules = `${model ?? ""}\n${systemPrompt}`;
      // 作業フォルダ・AI・仕事のやり方・名簿が変わっていたら、いまのセッションを止めて新しい決まりで起動し直す
      const plan = planSend({ started: !!rt?.started, running: this.running.get(sid) ?? null, savedKey: rt?.sessionKey, key, rules, provider: staff.provider, hasResume: !!rt?.cliSessionId });
      let body = text;
      if (plan.restart) {
        if (rt?.started) await agentStop(sid).catch(() => {});
        const settings = this.host.getSettings();
        const apiKey = settings.authMode === "apikey" ? await getApiKey() : null;
        await agentStart({
          sessionId: sid,
          workspace: office.workspace,
          systemPrompt,
          model,
          authMode: settings.authMode,
          apiKey,
          provider: staff.provider,
          resumeCliSessionId: plan.resume ? rt?.cliSessionId ?? null : null,
          permissionMode: "acceptEdits",
        });
        if (cancelled()) {
          // 起動を待っている間に止められた：起動した物を止めて、何も送らない（切り替え先の会社の状態も書き換えない）
          await agentStop(sid).catch(() => {});
          this.running.delete(sid);
          return;
        }
        this.running.set(sid, { key, rules });
        this.dispatch({ t: "started", staffId, sessionKey: key, fresh: !plan.resume });
        if (plan.prefixRules) body = `【この会社での決まり（必ず守ってください）】\n${systemPrompt}\n\n――――\n\n${text}`;
      }
      if (revoked()) return;
      await agentSend(sid, body);
    } catch (err) {
      if (cancelled()) return;
      this.running.delete(sid);
      const message = err instanceof Error ? err.message : String(err);
      this.dispatch({ t: "start_failed", staffId, message, at: Date.now() });
    }
  }

  /** 社員の「仕事のやり方」や AI を変えたとき：次の仕事から新しい決まりで起動し直す。 */
  restartStaff(officeId: string, staffId: string): void {
    this.gens.set(officeSid(officeId, staffId), (this.gens.get(officeSid(officeId, staffId)) ?? 0) + 1);
    this.enqueue(staffId, async () => {
      if (this.demo) return;
      await agentStop(officeSid(officeId, staffId)).catch(() => {});
      this.running.delete(officeSid(officeId, staffId));
    });
  }
}
