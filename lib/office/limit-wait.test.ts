// @vitest-environment node
import { agentSessionKey } from "./agents";
import { describe, expect, it, vi } from "vitest";
import { emptyRun, step } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { repairRun } from "./store";
import { canContinue, claimLimitWait, fullUntil, limitView, noticeUntil, planLimitWait, readLimitWait, validFollowUp, waitStatus } from "./limit-wait";
import type { Limit } from "./usage";
import { turnChoice } from "./turn-model";
import type { AppSettings } from "../types";
import type { Office, OfficeRun } from "./types";

const now = 1_800_000_000_000;
const hour = 3600000;
const five: Limit = { window: "five_hour", at: now, utilization: 1, resetsAt: now + hour };
const week: Limit = { window: "seven_day", at: now, utilization: 1, resetsAt: now + hour * 30 };

function fixture() {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/job", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  const run = emptyRun(office);
  run.staff[lead.id].sessionKey = agentSessionKey(office, lead);
  run.staff[lead.id].cliSessionId = "conversation-a";
  run.log = [{ kind: "system", at: now, id: "stop1", staffId: null, text: "ここまで" }];
  run.limits = [five];
  const wait = planLimitWait(office, run, "subscription", now, "続きを確認して")!;
  return { office, run, lead, wait };
}

describe("利用枠と仕事の続き", () => {
  it("別の接続が満杯でも通常のモデルを使い、自分の更新予定だけで通知と再開を決める", () => {
    const { office, run, lead } = fixture();
    const a = "a".repeat(64), b = "b".repeat(64);
    lead.model = "sonnet";
    lead.cliProfile = a;
    run.staff[lead.id].sessionKey = agentSessionKey(office, lead);
    run.limits = [week, { ...week, cliProfile: b }];
    const settings = { authMode: "subscription", limitFallbackModel: "haiku" } as AppSettings;
    expect(turnChoice(office, run, settings, now)?.suggested).toBe("sonnet");
    expect(noticeUntil(office, run, now)).toBe(0);
    expect(planLimitWait(office, run, "subscription", now)).toBeUndefined();
    run.limits.push({ ...five, cliProfile: a });
    expect(turnChoice(office, run, settings, now)?.suggested).toBe("haiku");
    expect(noticeUntil(office, run, now)).toBe(five.resetsAt);
    const hold = planLimitWait(office, run, "subscription", now)!;
    const wait = planLimitWait(office, run, "subscription", now, "続けて")!;
    for (const current of [hold, wait]) {
      expect(current).toMatchObject({ cliProfile: a, until: five.resetsAt });
      expect(readLimitWait(JSON.parse(JSON.stringify(current)))).toEqual(current);
      expect(readLimitWait({ ...current, cliProfile: "不正" })).toBeUndefined();
    }
    expect(waitStatus(wait, office, run, "subscription", five.resetsAt)).toBe("due");
    lead.cliProfile = b;
    expect(waitStatus(wait, office, run, "subscription", five.resetsAt)).toBe("changed");
    expect(waitStatus(hold, office, run, "subscription", five.resetsAt)).toBe("changed");
  });
  it("満杯の全期間を待ち、経過との比較は通知時点にそろえる", () => {
    expect(fullUntil([week, five], now)).toBe(week.resetsAt);
    expect(fullUntil([{ ...week, utilization: 0.9999 }, five], now)).toBe(five.resetsAt);
    expect(fullUntil([five], five.resetsAt)).toBe(0);
    expect(fullUntil([{ ...five, resetsAt: now + 6 * hour }], now)).toBe(0);
    expect(limitView(five, now)).toEqual({ gap: 20, hours: 1, minutes: 0 });
    expect(limitView({ ...five, utilization: 0.7 }, now + 30000)).toEqual({ gap: -10, hours: 1, minutes: 0 });
    expect(limitView(five, five.resetsAt)).toBeNull();
  });
  it("待つだけなら会話を再開できなくても送信を予約しない", () => {
    const { office, run, lead } = fixture();
    run.staff[lead.id].cliSessionId = null;
    const hold = planLimitWait(office, run, "apikey", now)!;
    expect(hold.send).toBeUndefined();
    expect(waitStatus(hold, office, run, "apikey", now)).toBe("resting");
    expect(waitStatus(hold, office, run, "apikey", five.resetsAt)).toBe("ready");
    expect(planLimitWait(office, run, "subscription", now, "再開")).toBeUndefined();
  });
  it("別会話、会話の切替、担当、権限、認証方法、更新予定や途中の依頼の変更を検出", () => {
    const { office, run, wait, lead } = fixture();
    const state = (current: OfficeRun = run, selected: Office = office, auth = "subscription") =>
      waitStatus(wait, selected, current, auth, wait.until);
    expect(state()).toBe("due");
    expect(state(run, office, "apikey")).toBe("changed");
    expect(state(run, { ...office, workspace: "D:/other" })).toBe("changed");
    expect(state(run, { ...office, id: "another" })).toBe("changed");
    expect(state(run, { ...office, autoLevel: "full" })).toBe("changed");
    expect(state(run, { ...office, staff: office.staff.map((s) => ({ ...s, manual: "変更" })) })).toBe("changed");
    expect(state({ ...run, limits: [week] })).toBe("changed");
    expect(state({ ...run, log: [] })).toBe("changed");
    expect(state({ ...run, pending: ["別の仕事"] })).toBe("changed");
    expect(state({ ...run, busy: true })).toBe("changed");
    expect(state(step(run, office, { t: "boss", text: "新しい依頼", at: now + 1 }).run)).toBe("changed");
    run.staff[lead.id].cliSessionId = "conversation-b";
    expect(state()).toBe("changed");
    lead.provider = "codex";
    expect(canContinue(office, run, "subscription")).toBe(false);
  });
  it("再起動しても1つの窓からだけ、保存してから一度だけ実行できる", () => {
    const { office, run, wait } = fixture();
    let live = repairRun(JSON.parse(JSON.stringify({ ...run, limitWait: wait })), office)!;
    const save = vi.fn((next: OfficeRun) => { live = next; return true; });
    const claim = (at: number, opened?: string[], saved: Office = office) =>
      claimLimitWait(wait.id, office, live, saved, "subscription", "subscription", opened, at, save);
    expect(claim(now, [office.id])).toBe("changed");
    for (const opened of [undefined, [], ["other"], [office.id, office.id]]) expect(claim(wait.until, opened)).toBe("windows");
    expect(claim(wait.until, [office.id], { ...office, folderVisit: "different" })).toBe("changed");
    expect(claim(wait.until + 900000, [office.id])).toBe("changed");
    expect(save).not.toHaveBeenCalled();
    save.mockReturnValueOnce(false);
    expect(claim(wait.until, [office.id])).toBe("unsaved");
    expect(live.limitWait?.claimedAt).toBeUndefined();
    expect(claim(wait.until, ["other", office.id])).toBe("claimed");
    live = repairRun(JSON.parse(JSON.stringify(live)), office)!;
    expect(claim(wait.until + 1, [office.id])).toBe("changed");
    expect(save).toHaveBeenCalledTimes(2);
  });
  it("取りまとめ役の利用枠だけを待ち、予約に残した出所を照合する", () => {
    const { office, run, lead, wait } = fixture();
    lead.provider = "codex";
    run.staff[lead.id].sessionKey = agentSessionKey(office, lead);
    expect(planLimitWait(office, run, "subscription", now, "再開")).toBeUndefined();
    run.limits = [week, { ...five, source: "codex" }];
    const next = planLimitWait(office, run, "subscription", now, "再開")!;
    expect(next.source).toBe("codex");
    expect(next.until).toBe(five.resetsAt);
    expect(waitStatus(readLimitWait(next)!, office, run, "subscription", five.resetsAt)).toBe("due");
    expect(waitStatus({ ...next, source: "claude" }, office, run, "subscription", five.resetsAt)).toBe("changed");
    expect(readLimitWait({ ...next, source: "unknown" })).toBeUndefined();
    expect(readLimitWait({ ...wait, source: undefined })?.source).toBe("claude");
    lead.provider = "gemini";
    expect(planLimitWait(office, run, "subscription", now)).toBeUndefined();
  });
  it("使用率100%の間だけ事前指定を使い、予約中、別のAI、作業中のモデルは変えない", () => {
    const { office, run, lead, wait } = fixture();
    lead.model = "sonnet";
    const settings = { authMode: "subscription", limitFallbackModel: "haiku" } as AppSettings;
    expect(turnChoice(office, run, settings, now)?.suggested).toBe("haiku");
    expect(turnChoice(office, run, settings, five.resetsAt)?.suggested).toBe("sonnet");
    expect(turnChoice(office, run, { ...settings, limitFallbackModel: undefined }, now)?.suggested).toBe("sonnet");
    expect(turnChoice(office, run, { ...settings, limitFallbackModel: "bad" as never }, now)?.suggested).toBe("sonnet");
    expect(turnChoice(office, { ...run, limits: [{ ...five, utilization: 0.9999 }] }, settings, now)?.suggested).toBe("sonnet");
    expect(turnChoice(office, { ...run, limits: [{ ...five, source: "codex" }] }, settings, now)?.suggested).toBe("sonnet");
    expect(turnChoice(office, { ...run, busy: true }, settings, now)).toBeUndefined();
    expect(turnChoice(office, { ...run, limitWait: wait }, settings, now)).toBeUndefined();
    expect(turnChoice(office, { ...run, pending: ["先約"] }, settings, now)).toBeUndefined();
    expect(turnChoice(office, run, { ...settings, authMode: "apikey" }, now)).toBeUndefined();
    lead.provider = "codex";
    expect(turnChoice(office, run, settings, now)).toMatchObject({ usual: "codex-default", suggested: "codex-default", until: 0 });
  });
  it("予算が尽きた仕事は利用枠が戻っても自動では再開しない", () => {
    const { office, run, wait } = fixture();
    run.usage.budgetStopped = true;
    expect(planLimitWait(office, run, "subscription", now, "続ける")).toBeUndefined();
    expect(planLimitWait(office, run, "subscription", now)?.send).toBeUndefined();
    expect(waitStatus(wait, office, run, "subscription", wait.until)).toBe("changed");
  });

  it("破損や見えない文字、取り消した予約を無視する", () => {
    const { office, run, wait } = fixture();
    for (const text of ["", "   ", "確認\u200B中", "x".repeat(4001)]) {
      expect(validFollowUp(text)).toBe(false);
      expect(readLimitWait({ ...wait, send: { ...wait.send, text } })).toBeUndefined();
    }
    for (const value of [null, {}, { ...wait, claimedAt: null }, { ...wait, until: now - 1 }, { ...wait, send: {} }]) {
      expect(readLimitWait(value)).toBeUndefined();
    }
    const write = vi.fn();
    expect(claimLimitWait(wait.id, office, run, office, "subscription", "subscription", [office.id], wait.until, write)).toBe("changed");
    expect(write).not.toHaveBeenCalled();
  });
});
