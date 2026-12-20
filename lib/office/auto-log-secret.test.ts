// 道具の引数に入った鍵を、会話の保存（PC の中）に残さない。
// 自動で通した記録・知らせ・許可の札・吹き出しが対象。会話の発言は変えない。値は試験用の作り物。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRun, step } from "./engine";
import {
  __resetStoreForTest, loadRun, maskSavedSecrets, OFFICES_KEY, PROJECT_RUN, pruneLegacyRecords, repairRun, RUN_PREFIX, saveOffices, saveRun,
} from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeAgentEvent, OfficeInput, OfficeRun } from "./types";

const SECRET = "SYNTHETIC_TEST_VALUE_0001";
const office = (autoMode: boolean, id = "o1"): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験の会社", workspace: "D:/work", now: 1000 }), id, autoMode });
const leadId = (o: Office) => o.staff.find((s) => s.lead)!.id;
const drive = (o: Office, run: OfficeRun, inputs: OfficeInput[]) => {
  for (const i of inputs) run = step(run, o, i, "ja").run;
  return run;
};
const ask = (staffId: string, requestId: string, command: string, at: number, tool = "Bash"): OfficeInput => ({
  t: "agent", staffId, at,
  ev: { kind: "permission_request", request_id: requestId, tool_name: tool, input: tool === "Bash" ? { command } : {} } as OfficeAgentEvent,
});
const withKey = `curl -H "Authorization: Bearer ${SECRET}" https://example.invalid/v1`;
const LABEL = "入力の内容を伏せた作業";
const put = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
/** 画面で動かしたあと、保存して PC に残る文字 */
const savedAfter = (o: Office, inputs: OfficeInput[]) => {
  expect(saveOffices([o])).toBe(true);
  const run = drive(o, loadRun(o), inputs);
  expect(saveRun(run)).toBe(true);
  return { run, raw: localStorage.getItem(PROJECT_RUN + o.id)! };
};

beforeEach(() => { localStorage.clear(); __resetStoreForTest(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("自動で通した操作の記録に鍵を残さない", () => {
  it("聞かずに通したとき、記録と知らせには道具の名前だけ残し、値は会話のどこにも残らない", () => {
    const o = office(true);
    const run = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ask(leadId(o), "req-1", withKey, 20)]);
    expect(run.autoLog).toHaveLength(1);
    expect(run.autoLog![0].text).toBe(`${LABEL}（Bash）`);
    expect(run.notices.some((n) => n.text.includes(LABEL))).toBe(true);
    expect(JSON.stringify(run)).not.toContain(SECRET);
  });

  it("自動に切り替えた瞬間にまとめて通した許可も、値を残さない（札には出ていた）", () => {
    const off = office(false);
    const lead = leadId(off);
    const waiting = drive(off, emptyRun(off), [{ t: "boss", text: "作って", at: 10 }, ask(lead, "req-1", withKey, 20)]);
    expect(waiting.permissions[0].text).toContain(SECRET);
    const run = drive({ ...off, autoMode: true }, waiting, [{ t: "auto", at: 40 }]);
    expect(run.permissions).toHaveLength(0);
    expect(run.autoLog![0].text).toBe(`${LABEL}（Bash）`);
    expect(JSON.stringify(run)).not.toContain(SECRET);
  });

  it("札の文が切り詰められて鍵が見えなくても、引数の全体で判定して伏せる", () => {
    const off = office(false);
    const long = `echo ${"a".repeat(5000)} && ${withKey}`;
    const waiting = drive(off, emptyRun(off), [{ t: "boss", text: "作って", at: 10 }, ask(leadId(off), "req-1", long, 20)]);
    expect(waiting.permissions[0].text).not.toContain(SECRET);
    const run = drive({ ...off, autoMode: true }, waiting, [{ t: "auto", at: 40 }]);
    expect(run.autoLog![0].text).toBe(`${LABEL}（Bash）`);
  });

  it("道具の名前に引数が入る形（ACP）でも、名前ごと伏せる", () => {
    const o = office(true);
    const run = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ask(leadId(o), "req-1", "", 20, `Run ${withKey}`)]);
    expect(run.autoLog![0].text).toBe(LABEL);
    expect(JSON.stringify(run)).not.toContain(SECRET);
  });

  it("道具の名前そのものが鍵の形でも、名前を出さない", () => {
    const o = office(true);
    const run = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ask(leadId(o), "req-1", "", 20, `sk-${SECRET}`)]);
    expect(run.autoLog![0].text).toBe(LABEL);
    expect(JSON.stringify(run)).not.toContain(SECRET);
  });

  it("鍵らしい文字の無い操作は、これまでどおり中身ごと残す", () => {
    const o = office(true);
    const run = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ask(leadId(o), "req-1", "npm test", 20)]);
    expect(run.autoLog![0].text).toContain("npm test");
  });
});

describe("毎回聞く設定でも、保存には鍵を残さない", () => {
  it("許可の札は画面に本文を出すが、保存には本文を残さない", () => {
    const o = office(false);
    const { run, raw } = savedAfter(o, [{ t: "boss", text: "作って", at: 10 }, ask(leadId(o), "req-1", withKey, 20)]);
    expect(run.permissions[0].text).toContain(SECRET);
    expect(raw).not.toContain(SECRET);
  });

  it("道具の名前に引数が入る形（ACP）の札も、保存には名前を残さない", () => {
    const o = office(false);
    const { run, raw } = savedAfter(o, [{ t: "boss", text: "作って", at: 10 }, ask(leadId(o), "req-1", "", 20, `Run ${withKey}`)]);
    expect(run.permissions[0].toolName).toContain(SECRET);
    expect(raw).not.toContain(SECRET);
    // 保存から開き直しても、鍵は戻らない
    __resetStoreForTest();
    expect(JSON.stringify(loadRun(o))).not.toContain(SECRET);
  });

  it("保存しても、画面の札と本人の許可はそのまま CLI へ届く（伏せるのは保存だけ）", () => {
    const o = office(false);
    const { run } = savedAfter(o, [{ t: "boss", text: "作って", at: 10 }, ask(leadId(o), "req-1", withKey, 20)]);
    // 同じ窓では、保存のあとも札の本文はメモリに残る
    expect(run.permissions[0].text).toContain(SECRET);
    const answered = step(run, o, { t: "permission", askId: run.permissions[0].id, allow: true, at: 30 }, "ja");
    expect(answered.effects).toContainEqual({ t: "permission", staffId: leadId(o), requestId: "req-1", allow: true });
    expect(answered.run.permissions).toHaveLength(0);
  });

  it("道具を使っている間の吹き出しは保存しない", () => {
    const o = office(false);
    const lead = leadId(o);
    const tool: OfficeInput = { t: "agent", staffId: lead, at: 20,
      ev: { kind: "tool_use", tool_use_id: "tu-1", tool_name: "Bash", tool_input: { command: `TOKEN=${SECRET} npm run deploy` } } as OfficeAgentEvent };
    const { run, raw } = savedAfter(o, [{ t: "boss", text: "作って", at: 10 }, tool]);
    // 吹き出しは引数の先頭40字を出す
    expect(run.staff[lead].bubble).toContain(SECRET);
    expect(raw).not.toContain(SECRET);
  });
});

describe("前の版が残した鍵を伏せる", () => {
  const notices = (lead: string) => [
    { id: "n1", staffId: lead, at: 5, text: `リード の操作を自動で許可しました：${withKey}` },
    { id: "n2", staffId: lead, at: 6, text: "リード の操作を自動で許可しました：Bash: npm test" },
    // 0.9.3 の形を 0.10.x で読み直して保存すると、表示用の文（display）にも同じ本文が入る
    { id: "n3", staffId: lead, at: 7, text: `リードさんの操作を自動で許可しました：${withKey}`, display: `リード の操作を自動で許可しました：${withKey}` },
    { id: "n4", staffId: lead, at: 8, text: `Automatically allowed Lead's action: ${withKey}` },
    { id: "n5", staffId: lead, at: 9, text: "設定ファイル .env.example を作りました" },
  ];
  const stored = (o: Office): OfficeRun => {
    const lead = leadId(o);
    return {
      ...emptyRun(o),
      log: [{ id: "m1", kind: "boss", staffId: null, text: `この鍵で ${withKey}`, at: 1 }],
      autoLog: [
        { id: "g1", staffId: lead, at: 5, text: `Bash: ${withKey}` },
        { id: "g2", staffId: lead, at: 6, text: "Bash: npm test" },
      ],
      notices: notices(lead),
      permissions: [
        { id: "p1", staffId: lead, requestId: "r1", toolName: "Bash", text: withKey, at: 4 },
        { id: "p2", staffId: lead, requestId: "r2", toolName: `Run ${withKey}`, text: "", at: 4 },
      ],
      staff: { ...emptyRun(o).staff, [lead]: { ...emptyRun(o).staff[lead], bubble: `コマンドを実行しています（${withKey}）` } },
    } as OfficeRun;
  };

  it("読み直すと、自動の記録の本文は空に、自動で許可した知らせは本文だけ伏せる。ほかの知らせは変えない", () => {
    const o = office(true);
    const back = repairRun(JSON.parse(JSON.stringify({ ...stored(o), permissions: [] })), o)!;
    expect(back.autoLog!.map((g) => g.text)).toEqual(["", "Bash: npm test"]);
    expect(back.notices.map((n) => [n.id, n.text])).toEqual([
      ["n1", `リード の操作を自動で許可しました：${LABEL}`],
      ["n2", "リード の操作を自動で許可しました：Bash: npm test"],
      ["n3", `リードさんの操作を自動で許可しました：${LABEL}`],
      ["n4", "Automatically allowed Lead's action: Action with private input"],
      ["n5", "設定ファイル .env.example を作りました"],
    ]);
    // 吹き出しは読み込みでは変えない（起動時に maskSavedSecrets が保存から消す。下の試験）
    expect(JSON.stringify({ ...back, log: [], staff: {} })).not.toContain(SECRET);
  });

  it("起動時に保存そのものを書き換える。会話の発言は変えない。2回目は何も変えない", () => {
    const o = office(true);
    const run = stored(o);
    put(PROJECT_RUN + o.id, { ...run, rewind: { at: 3, before: run } });
    put(RUN_PREFIX + o.id, run);
    put(PROJECT_RUN + "x.broken", run);
    // 会話として読めない形（担当の欄が無い）は、壊れた控えに元の中身を残せるよう書き換えない
    put(PROJECT_RUN + "bad", { officeId: "bad", autoLog: [{ id: "g9", staffId: "x", at: 1, text: withKey }] });
    expect(maskSavedSecrets()).toBe(2);
    expect(localStorage.getItem(PROJECT_RUN + "bad")).toContain(SECRET);
    for (const key of [PROJECT_RUN + o.id, RUN_PREFIX + o.id]) {
      const saved = JSON.parse(localStorage.getItem(key)!) as OfficeRun & { rewind?: { before: OfficeRun } };
      for (const r of [saved, saved.rewind?.before].filter(Boolean) as OfficeRun[]) {
        expect(r.log[0].text).toContain(SECRET);
        expect(JSON.stringify({ ...r, log: [], rewind: undefined })).not.toContain(SECRET);
        expect(r.notices.map((n) => n.id)).toEqual(["n1", "n2", "n3", "n4", "n5"]);
        expect(r.notices[1].text).toContain("npm test");
        expect(r.permissions.map((p) => p.id)).toEqual(["p1", "p2"]);
        expect(r.permissions[0].toolName).toBe("Bash");
      }
    }
    expect(localStorage.getItem(PROJECT_RUN + "x.broken")).toContain(SECRET);
    expect(maskSavedSecrets()).toBe(0);
  });

  it("書き戻しに失敗したら、元の保存をそのまま残す（中身を失わない）", () => {
    const o = office(true);
    const raw = JSON.stringify(stored(o));
    localStorage.setItem(PROJECT_RUN + o.id, raw);
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(maskSavedSecrets()).toBe(0);
    // 書き戻そうとして失敗した（書き込みを試さずに通ったのではない）
    expect(set).toHaveBeenCalledWith(PROJECT_RUN + o.id, expect.any(String));
    set.mockRestore();
    expect(localStorage.getItem(PROJECT_RUN + o.id)).toBe(raw);
  });

  it("伏せたあとも、全部写った前の版の記録はこれまでどおり片付く", () => {
    const o = office(true);
    const run = { ...stored(o), permissions: [], notices: [] };
    put(OFFICES_KEY, [o]);
    put(RUN_PREFIX + o.id, run);
    expect(saveOffices([o])).toBe(true);
    put(PROJECT_RUN + o.id, run);
    maskSavedSecrets();
    expect(pruneLegacyRecords()?.removed).toEqual([o.id]);
    expect(localStorage.getItem(RUN_PREFIX + o.id)).toBeNull();
  });

  it("前の版の記録が平文のまま（伏せられなかった）でも、新しい保存が伏せた形なら写ったとみなす", () => {
    const o = office(true);
    const run = { ...stored(o), permissions: [], notices: [] };
    put(OFFICES_KEY, [o]);
    put(RUN_PREFIX + o.id, run);
    expect(saveOffices([o])).toBe(true);
    put(PROJECT_RUN + o.id, { ...run, autoLog: run.autoLog!.map((g) => ({ ...g, text: g.text.includes(SECRET) ? "" : g.text })) });
    expect(pruneLegacyRecords()?.removed).toEqual([o.id]);
  });
});
