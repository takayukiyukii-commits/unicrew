// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { askStopJob, canStopDirect } from "./stop-job";
import { emptyRun, step } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeRun } from "./types";

const ask = vi.hoisted(() => ({ answer: (_: boolean) => {}, user: vi.fn() }));
vi.mock("../ask-user", () => ({ askUser: ask.user }));
beforeEach(() => { ask.user.mockReset().mockImplementation(() => new Promise<boolean>((done) => { ask.answer = done; })); });

const job = (id: string, more: Partial<OfficeRun> = {}) =>
  ({ officeId: "a", busy: true, log: [{ id, kind: "boss" }, { id: "w", kind: "work" }], ...more }) as unknown as OfficeRun;

async function stopped(before: OfficeRun | null, after: OfficeRun | null, yes: boolean, office = "a", current = true) {
  let run = before, open = "a";
  const stop = vi.fn();
  const done = askStopJob({ run: () => run, officeId: () => open, current: () => current, stop }, "止めますか？");
  run = after; open = office;
  ask.answer(yes);
  await done;
  return stop.mock.calls.length;
}

it("答えるまで止めず、「はい」なら、途中経過が増えていても同じ依頼を止める", async () => {
  expect(await stopped(job("1"), job("1", { cheerAt: 5 }), true)).toBe(1);
  expect(await stopped(job("1"), job("1"), false)).toBe(0);
});
it("待つ間に別の依頼や別の会話に変わっていたら、止めない", async () => {
  expect(await stopped(job("1"), job("2"), true)).toBe(0);
  expect(await stopped(job("1"), job("1", { busy: false }), true)).toBe(0);
  expect(await stopped(job("1"), job("1"), true, "b")).toBe(0);
  expect(await stopped(job("1"), job("1"), true, "a", false)).toBe(0);
});
it("許可を待っている間は動いていない扱いでも、仕事は止められる", async () => {
  const waiting = job("1", { busy: false, permissions: [{ id: "p" }] } as unknown as Partial<OfficeRun>);
  expect(await stopped(waiting, waiting, true)).toBe(1);
  expect(await stopped(waiting, job("1"), true)).toBe(1);
});
it("動いていなければ聞かない", async () => {
  expect(await stopped(job("1", { busy: false }), null, true)).toBe(0);
  expect(ask.user).not.toHaveBeenCalled();
});
it("担当に直接頼んだ仕事は、作業中も許可待ちの間も止められる。終わった後と、ほかの担当の会話からは止められない", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "確認", workspace: "D:/work", now: 1 });
  const member = office.staff.find((s) => !s.lead)!.id;
  const lead = office.staff.find((s) => s.lead)!.id;
  const working = step(emptyRun(office), office, { t: "direct", staffId: member, text: "頼む", at: 2 }).run;
  const asking = step(working, office, { t: "agent", staffId: member, at: 3,
    ev: { kind: "permission_request", request_id: "r", tool_name: "Bash", input: { command: "del a" } } }).run;
  expect(asking.staff[member].status).toBe("waiting");
  expect([working, asking].map((run) => [canStopDirect(run, member), canStopDirect(run, lead)])).toEqual([[true, false], [true, false]]);
  const after = step(asking, office, { t: "stop", at: 4 });
  expect(after.effects).toContainEqual({ t: "stop", staffId: member });
  expect([after.run.permissions, canStopDirect(after.run, member)]).toEqual([[], false]);
});
