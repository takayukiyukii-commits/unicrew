// 自動で通した操作の記録（autoLog）と知らせに、道具の引数に入った鍵を残さない。
// 作業の記録（workLabel）と同じく、鍵らしい文字を含む引数は伏せて、通した道具の名前だけ残す。値は試験用の作り物。
import { describe, expect, it } from "vitest";
import { emptyRun, step } from "./engine";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeAgentEvent, OfficeInput, OfficeRun } from "./types";

const SECRET = "SYNTHETIC_TEST_VALUE_0001";
const office = (autoMode: boolean): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験の会社", workspace: "D:/work", now: 1000 }), autoMode });
const leadId = (o: Office) => o.staff.find((s) => s.lead)!.id;
const drive = (o: Office, run: OfficeRun, inputs: OfficeInput[]) => {
  for (const i of inputs) run = step(run, o, i, "ja").run;
  return run;
};
const ask = (staffId: string, requestId: string, command: string, at: number): OfficeInput => ({
  t: "agent", staffId, at,
  ev: { kind: "permission_request", request_id: requestId, tool_name: "Bash", input: { command } } as OfficeAgentEvent,
});
const withKey = `curl -H "Authorization: Bearer ${SECRET}" https://example.invalid/v1`;

describe("自動で通した操作の記録に鍵を残さない", () => {
  it("聞かずに通したとき、記録と知らせには道具の名前だけ残し、値は会話のどこにも残らない", () => {
    const o = office(true);
    const run = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ask(leadId(o), "req-1", withKey, 20)]);
    expect(run.autoLog).toHaveLength(1);
    expect(run.autoLog![0].text).toBe("入力の内容を伏せた作業（Bash）");
    expect(run.notices.some((n) => n.text.includes("入力の内容を伏せた作業"))).toBe(true);
    expect(JSON.stringify(run)).not.toContain(SECRET);
  });

  it("自動に切り替えた瞬間にまとめて通した許可も、値を残さない（札には出ていた）", () => {
    const off = office(false);
    const lead = leadId(off);
    const waiting = drive(off, emptyRun(off), [{ t: "boss", text: "作って", at: 10 }, ask(lead, "req-1", withKey, 20)]);
    expect(waiting.permissions[0].text).toContain(SECRET);
    const run = drive({ ...off, autoMode: true }, waiting, [{ t: "auto", at: 40 }]);
    expect(run.permissions).toHaveLength(0);
    expect(run.autoLog![0].text).toBe("入力の内容を伏せた作業（Bash）");
    expect(JSON.stringify(run)).not.toContain(SECRET);
  });

  it("鍵らしい文字の無い操作は、これまでどおり中身ごと残す", () => {
    const o = office(true);
    const run = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ask(leadId(o), "req-1", "npm test", 20)]);
    expect(run.autoLog![0].text).toContain("npm test");
  });

  it("前の版が値ごと残した記録は、読み直すと本文を空にし、値の入った知らせは読まない", () => {
    const o = office(true);
    const lead = leadId(o);
    const saved = {
      ...emptyRun(o),
      autoLog: [
        { id: "g1", staffId: lead, at: 5, text: `Bash: ${withKey}` },
        { id: "g2", staffId: lead, at: 6, text: "Bash: npm test" },
      ],
      notices: [
        { id: "n1", staffId: lead, at: 5, text: `Bash を自動で通しました：curl -H "Authorization: Bearer ${SECRET}"` },
        { id: "n2", staffId: lead, at: 6, text: "Bash を自動で通しました：npm test" },
      ],
    };
    const back = repairRun(JSON.parse(JSON.stringify(saved)), o)!;
    expect(back.autoLog!.map((g) => g.text)).toEqual(["", "Bash: npm test"]);
    expect(back.notices.map((n) => n.id)).toEqual(["n2"]);
    expect(JSON.stringify(back)).not.toContain(SECRET);
  });
});
