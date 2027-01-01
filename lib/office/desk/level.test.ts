// PC で決めた進め方（自動で進める度合い）が、端末（RUNner）から始めた会話にも同じに効くこと。端末からは、それより強くできないこと。
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Level, StartArgs, Tables } from "../../remote/desk/contract";
import { projectTarget } from "../../project-preferences";
import { autoLevelOf, emptyRun, leadOf, step } from "../engine";
import { modelRows } from "../model-options";
import { changeStart, newConversation, permissions, sharedStartKey, startSnapshot } from "../new-chat";
import type { Office, OfficeAgentEvent, OfficeEffect, OfficeInput } from "../types";
import { COMMAND, deskFixture, makeOffice } from "./desk.fixture";
import { OfficeDesk } from "./office";

vi.mock("../../provider-probe", () => ({ probeForChat: vi.fn(async () => "unknown") }));

const LEVELS = ["ask", "tools", "full"] as const satisfies readonly Level[];
type Fixture = ReturnType<typeof deskFixture>;

/** PC の設定の「新しい会話の自動化」で選ぶ。office を渡すと、そのプロジェクトだけの設定。 */
function prefer(level: Level, office?: Office) {
  const target = office && projectTarget(office)!;
  expect(changeStart(startSnapshot(target?.root ?? null), target ? { target, offices: [office] } : { shared: true },
    { key: "permission", value: permissions[level] }, level)).toBe("saved");
}
const begin = (desk: OfficeDesk, start: Fixture["start"], args: Partial<StartArgs> = {}) => {
  expect(desk.act(COMMAND, { op: "chat.start", args: { project: null, text: "おはよう", ...args } })).toBeUndefined();
  return start.mock.lastCall![0];
};
const head = (desk: OfficeDesk) => (desk.table({ ch: "desk" }) as Tables["desk"]).head;
/** 始まった会話の AI が、作業フォルダーの外のファイルを1つ読もうとする。 */
function readOutside(office: Office) {
  const staffId = leadOf(office)!.id, effects: OfficeEffect[] = [];
  let run = emptyRun(office);
  for (const input of [{ t: "boss", text: "おはよう", at: 10 }, { t: "agent", staffId, at: 20, ev: { kind: "permission_request",
    request_id: "r1", tool_name: "Read", input: { file_path: "C:/outside/memo.md" } } as OfficeAgentEvent }] as OfficeInput[]) {
    const next = step(run, office, input, "ja");
    run = next.run;
    effects.push(...next.effects);
  }
  return { asked: run.permissions.length, passed: effects.filter((effect) => effect.t === "permission" && effect.allow).length };
}

afterEach(() => { localStorage.clear(); });

describe("RUNner から始める会話の、自動で進める度合い", () => {
  it.each(LEVELS)("PC の設定が %s なら、PC・PC版・スマホ版のどこで始めても、同じ度合いで始まる", async (level) => {
    const { desk, start, source } = deskFixture();
    prefer(level);
    const here = await newConversation({ name: "企画", snapshot: startSnapshot("D:/sample"), rows: modelRows("claude"), confirm: () => true });
    if (typeof here === "string") throw Error(here);
    const phone = new OfficeDesk(() => source, () => true, () => false);
    const started = { pc: here, browser: begin(desk, start), phone: begin(phone, start), one: begin(phone, start, { team: "one" }) };
    expect(Object.fromEntries(Object.entries(started).map(([place, office]) => [place, [autoLevelOf(office), office.autoMode]])))
      .toEqual(Object.fromEntries(Object.keys(started).map((place) => [place, [level, level === "full"]])));
  });

  it.each(LEVELS)("PC の設定が %s のとき、あいさつのあとにフォルダーの外を読む許可を、PC で始めた会話と同じに扱う", (level) => {
    const { desk, start } = deskFixture();
    prefer(level);
    expect(readOutside(begin(desk, start))).toEqual(level === "ask" ? { asked: 1, passed: 0 } : { asked: 0, passed: 1 });
  });

  it("端末からは、PC の設定より強くできない。弱くはできる", () => {
    const { desk, start } = deskFixture();
    const got = LEVELS.map((mine) => {
      prefer(mine);
      return LEVELS.map((wanted) => autoLevelOf(begin(desk, start, { level: wanted, sure: true })));
    });
    expect(got).toEqual([["ask", "ask", "ask"], ["ask", "tools", "tools"], ["ask", "tools", "full"]]);
    expect(desk.act(COMMAND, { op: "chat.start", args: { project: null, text: "おはよう", level: "constructor" as Level } })).toBe("bad");
  });

  it("プロジェクトごとの設定が先。始める場所の設定で始まり、端末にも場所ごとの度合いが出る", () => {
    const strict = makeOffice("strict", { workspace: "D:/strict" }), { desk, start } = deskFixture([strict]);
    prefer("full");
    prefer("ask", strict);
    const { projects, start: first, most, sure } = head(desk);
    expect(projects.map(({ folder, level }) => [folder, level])).toEqual([["D:/sample", "full"], ["D:/strict", "ask"]]);
    expect([first.level, most]).toEqual(["full", "full"]);
    expect(sure.full).toContain("道具の使用を自動で許可します");
    expect(autoLevelOf(begin(desk, start, { project: projects[1].id, level: "full" }))).toBe("ask");
    expect(autoLevelOf(begin(desk, start, { project: projects[0].id }))).toBe("full");
  });

  it("組織が「確認だけ」に決めている間と、設定を読めないときは、毎回聞く。見るだけの端末は始められない", () => {
    const { desk, start, state } = deskFixture();
    prefer("full");
    state.askOnly = true;
    expect(head(desk)).toMatchObject({ start: { level: "ask" }, most: "ask", askOnly: true, sure: {} });
    expect(head(desk).projects.every(({ level }) => level === "ask")).toBe(true);
    expect(autoLevelOf(begin(desk, start, { level: "full" }))).toBe("ask");
    state.askOnly = false;
    localStorage.setItem(sharedStartKey, "{");
    expect(head(desk).start.level).toBe("ask");
    expect(head(desk)).not.toHaveProperty("askOnly");
    expect(autoLevelOf(begin(desk, start))).toBe("ask");
    localStorage.removeItem(sharedStartKey);
    prefer("full");
    state.control = false;
    start.mockClear();
    expect(desk.act(COMMAND, { op: "chat.start", args: { project: null, text: "おはよう" } })).toBe("view_only");
    expect(start).not.toHaveBeenCalled();
  });

  it.each(["tools", "full"] as const)("組織が「確認だけ」に決めたら、%s で始まっていた会話には、端末から何も入れない", (autoLevel) => {
    const { desk, office, run, lead, dispatch, answer, state } = deskFixture();
    const see = () => (desk.table({ ch: "chat", id: office.id, limit: 10 }) as Tables["chat"]).head;
    /** いまの会話に出ている番号で、指示・停止・許可の返事を送る。 */
    const press = ({ turn, asks }: Tables["chat"]["head"]) => [
      desk.act(COMMAND, { op: "chat.send", args: { id: office.id, text: "続きをお願い" } }),
      desk.act(COMMAND, { op: "chat.stop", args: { id: office.id, turn: turn! } }),
      desk.act(COMMAND, { op: "chat.answer", args: { id: office.id, ask: asks[0].id, answer: { kind: "allow" } } }),
    ];
    Object.assign(run, { busy: true, permissions: [{ id: "p1", staffId: lead.id, requestId: "r1", toolName: "Bash", text: "npm test", complete: true, at: 30 }] });
    office.autoLevel = autoLevel;
    const shown = see();
    expect(shown.can).toEqual(expect.arrayContaining(["chat.stop", "chat.answer"]));
    state.askOnly = true;
    expect(press(shown)).toEqual(["pc_only", "pc_only", "pc_only"]);
    // 見せ直した後も、押せる物を出さず、押されても入れない
    const again = see();
    expect([again.send, again.can, again.asks.map(({ can }) => can)]).toEqual(["no", ["chat.place"], [false]]);
    expect(press(again)).toEqual(["pc_only", "pc_only", "pc_only"]);
    run.permissions = [];
    expect([see().send, press(shown)[0]]).toEqual(["no", "pc_only"]);
    expect(dispatch).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    // 組織が元に戻せば、また動かせる
    state.askOnly = false;
    see();
    expect(press(shown).slice(0, 2)).toEqual([undefined, undefined]);
  });

  it("もう始まっている会話の度合いは、PC の設定を変えても変わらない", () => {
    const old = makeOffice("old", { autoLevel: "ask" }), { desk, start, offices } = deskFixture([old]);
    const before = JSON.stringify(offices), level = (id: string) => (desk.table({ ch: "chat", id, limit: 10 }) as Tables["chat"]).head.level;
    prefer("full");
    begin(desk, start);
    expect([level("old"), level("open"), JSON.stringify(offices)]).toEqual(["ask", "ask", before]);
  });
});
