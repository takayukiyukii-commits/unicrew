import { getLocale } from "../../i18n";
import type { Why } from "../../remote/desk/contract";
import { loadSettings } from "../../storage";
import type { AppSettings, Thread } from "../../types";
import { sameConversations } from "../../worktree-cleanup";
import { removingWorktree } from "../../worktree-window";
import type { LiveConversations } from "../live-conversations";
import { startLevel, type StartAgent } from "../new-chat";
import type { OwnerInput } from "../owner-ready";
import type { OfficeRunner } from "../runner";
import { hasPendingStop } from "../session-stop";
import { isRunCurrent, loadOffices, needsRecoverySave, saveOffices, savedConversation } from "../store";
import type { Office, OfficeInput, OfficeRun } from "../types";
import { assignClosed } from "./assign";

/** 端末から読む・続ける会話のうち、PC の画面で開いている物か、裏で動いている物。 */
export interface DeskChat {
  office: Office;
  run: OfficeRun;
  /** いま、指示・返事・停止を受け取れるか。 */
  ready(): boolean;
  /** 会話が受け取って変わったときだけ true。 */
  dispatch(input: OfficeInput): boolean;
  /** 表示中の質問の番号が同じときだけ、その答えとして渡す。 */
  answer(text: string, askId: string): boolean;
}

/**
 * 端末から見える PC の会話。PC でどの画面・どの窓を開いているかは関係しない。
 * 断るのは、会話の一覧を書き換えている途中か、その会話を PC の前で作り替えている途中だけ。
 */
export interface DeskSource {
  list(): Office[];
  /** 前の版で作った会話（PC の「過去の会話」）。読むだけ。 */
  past(): readonly Thread[];
  /** PC の画面で開いている会話。 */
  open(): Office | null;
  /** 一覧の並べ方など、PC 全体の設定。 */
  settings(): AppSettings;
  /** 画面で開いている会話か、裏で動いている会話。どちらでもなければ保存した記録から読む。 */
  chat(office: Office): DeskChat | undefined;
  running(): number;
  /** 一覧に書き足せる状態か（会話の切り替え・受け渡し・別の窓の保存の途中は false）。 */
  settled(): boolean;
  /** 画面に出していない会話（省けば新しい会話）を、いま動かせない理由。 */
  blocked(office?: Office): Why | undefined;
  start(next: Office, text: string): Why | undefined;
  resume(office: Office, saved: string | null, input: OwnerInput): Why | undefined;
  /** 取りまとめ役の AI・モデル・強さを替える。windows は、いまどこかの窓で開いている会話の番号（調べられなければ undefined）。 */
  assign(office: Office, saved: string | null, agent: StartAgent, windows?: readonly string[]): Why | undefined;
}

/** 画面（OfficeView）が持っている物。どれも呼んだ時点の最新を返す。 */
export interface DeskHost {
  offices(): Office[];
  past(): readonly Thread[];
  office(): Office | null;
  run(): OfficeRun | null;
  runner(): Pick<OfficeRunner, "dispatch" | "answerFromOwner"> | null;
  live(): Pick<LiveConversations, "deskChat" | "hasRoom" | "size"> | null;
  settings(): AppSettings;
  /** 定期実行が、いまこの会話を動かしている。 */
  routine(id: string): boolean;
  /** 開いている会話の担当・名簿・場所を、PC の前で作り替えている途中。 */
  editing(): boolean;
  /** 会話の切り替え・受け渡し・作業場所の用意の途中。 */
  moving(): boolean;
  /** 保存できていない物。 */
  failed(): { run: boolean; offices: boolean };
  /** 保存し終えた一覧を画面へ出す。added は一覧に足した会話。 */
  publish(list: Office[], added?: Office): void;
  /** 画面に出していない会話へ一通を渡し、裏で動かす。 */
  begin(office: Office, saved: string | null, input: OwnerInput): boolean;
  /** 開いている会話の、取りまとめ役の AI を替える。 */
  assign(office: Office, run: OfficeRun, agent: StartAgent): boolean;
}

export function deskSource(host: DeskHost): DeskSource {
  const settled = () => !host.moving() && !removingWorktree() && !!host.live() && sameConversations(loadOffices(), host.offices());
  const subscribed = () => host.settings().authMode === "subscription" && loadSettings().authMode === "subscription";
  const opened = (office: Office): DeskChat | undefined => {
    const run = host.run();
    if (!run || run.officeId !== office.id) return;
    const ready = () => {
      const failed = host.failed();
      return !host.editing() && !host.moving() && !failed.run && !failed.offices && !run.deviceMove && !hasPendingStop(office.id) &&
        !needsRecoverySave(run) && !!host.runner() && host.office() === office && host.run() === run && isRunCurrent(office.id) && subscribed();
    };
    return {
      office, run, ready,
      dispatch: (input) => {
        if (!ready()) return false;
        host.runner()!.dispatch(input);
        return host.run() !== run;
      },
      answer: (text, askId) => ready() && host.runner()!.answerFromOwner(text, askId),
    };
  };
  // 一覧を書き換える前と、画面に出していない会話を動かす前の、共通の確かめ
  const locked = (): Why | undefined => !settled() || !subscribed() ? "pc_only" : host.failed().offices ? "failed" : undefined;
  const blocked = (office?: Office): Why | undefined => locked() ?? (!host.live()!.hasRoom(1) ? "full" : office && host.routine(office.id) ? "pc_only" : undefined);
  return {
    list: host.offices,
    past: host.past,
    open: host.office,
    settings: host.settings,
    chat: (office) => office.id === host.office()?.id ? opened(office) : host.live()?.deskChat(office),
    running: () => host.live()?.size ?? 0,
    settled,
    blocked,
    start(next, text) {
      const reason = blocked();
      if (reason) return reason;
      // PC で決めた度合いより強い会話は作らない
      if (!next.workspace || next.worktree || !next.autoLevel || startLevel(next.workspace, next.autoLevel) !== next.autoLevel) return "bad";
      if (host.offices().some((office) => office.id === next.id) || savedConversation(next) !== null) return "changed";
      const list = [...host.offices(), next];
      if (!saveOffices(list)) return "failed";
      host.publish(list, next);
      try { if (host.begin(next, null, { t: "boss", text, at: Date.now() })) return; }
      catch (error) { console.warn("端末からの会話を開始できませんでした", error instanceof Error ? error.name : "start"); }
      // 何も頼めなかった会話を、空のまま一覧に残さない
      const rest = host.offices().filter((office) => office.id !== next.id);
      if (savedConversation(next) === null && sameConversations(loadOffices(), host.offices()) && saveOffices(rest)) host.publish(rest);
      return "failed";
    },
    resume(office, saved, input) {
      const reason = blocked(office);
      if (reason) return reason;
      try { return host.begin(office, saved, input) ? undefined : "changed"; }
      catch (error) {
        console.warn("端末からの指示で会話を続けられませんでした", error instanceof Error ? error.name : "resume");
        return "failed";
      }
    },
    assign(office, saved, agent, windows) {
      const reason = locked();
      if (reason) return reason;
      const run = host.office()?.id === office.id ? host.run() : null;
      // ほかの窓でも開いている会話・定期実行が使っている会話は、その窓の表示と食い違うので替えない
      if (host.routine(office.id) || windows?.filter((id) => id === office.id).length !== (run ? 1 : 0)) return "pc_only";
      if (run) return opened(office)?.ready() && host.assign(office, run, agent) ? undefined : "failed";
      const list = assignClosed(office, saved, host.offices(), host.settings(), agent, getLocale());
      if (!list) return "failed";
      host.publish(list);
    },
  };
}
