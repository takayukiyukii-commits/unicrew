// @vitest-environment node
import { describe, expect, it } from "vitest";
import { KeepAwakeController, type KeepAwakeStatus } from "./keep-awake";

function fakeTimers() {
  let next = 1;
  const timers = new Map<number, () => void>();
  return {
    t: {
      setTimeout: (fn: () => void) => {
        const id = next++;
        timers.set(id, fn);
        return id;
      },
      clearTimeout: (id: unknown) => void timers.delete(id as number),
    },
    fireAll: () => {
      const fns = [...timers.values()];
      timers.clear();
      fns.forEach((f) => f());
    },
    count: () => timers.size,
  };
}

function setup(supported = true) {
  const calls: boolean[] = [];
  const ft = fakeTimers();
  const c = new KeepAwakeController(
    async (on): Promise<KeepAwakeStatus> => {
      calls.push(on);
      return { supported, active: supported && on };
    },
    () => {},
    ft.t,
  );
  return { c, calls, ft };
}

describe("いつ PC を起こしておくか", () => {
  it("作業が始まったら出し、止まったらすぐには外さず、待ってから外す", async () => {
    const { c, calls, ft } = setup();
    c.update(true, true);
    await c.settled();
    expect(calls).toEqual([true]);
    expect(c.current.active).toBe(true);
    c.update(false, true);
    await c.settled();
    expect(calls).toEqual([true]);
    ft.fireAll();
    await c.settled();
    expect(calls).toEqual([true, false]);
    expect(c.current.active).toBe(false);
  });

  it("待っている間に作業が始まったら、外さない（R11）", async () => {
    const { c, calls, ft } = setup();
    c.update(true, true);
    c.update(false, true);
    expect(ft.count()).toBe(1);
    c.update(true, true);
    expect(ft.count()).toBe(0);
    ft.fireAll();
    await c.settled();
    expect(calls).toEqual([true]);
  });

  it("設定を切ったら、待たずにすぐ外す", async () => {
    const { c, calls, ft } = setup();
    c.update(true, true);
    c.update(true, false);
    await c.settled();
    expect(calls).toEqual([true, false]);
    expect(ft.count()).toBe(0);
  });

  it("作業中が続いても、何度も出さない", async () => {
    const { c, calls } = setup();
    c.update(true, true);
    c.update(true, true);
    c.update(true, true);
    await c.settled();
    expect(calls).toEqual([true]);
  });

  it("効かない PC では active にならない（「起こしておく」と出さない）", async () => {
    const { c } = setup(false);
    c.update(true, true);
    await c.settled();
    expect(c.current).toEqual({ supported: false, active: false });
  });

  it("Rust の呼び出しが失敗したら active にしない", async () => {
    const ft = fakeTimers();
    const c = new KeepAwakeController(async () => { throw new Error("x"); }, () => {}, ft.t);
    c.update(true, true);
    await c.settled();
    expect(c.current.active).toBe(false);
  });
});

it("共有とAIの設定は独立し、最後の共有を切ればすぐ解除する",async()=>{
  const {c,calls}=setup();
  c.update(false,false,true);
  c.update(true,true,false);
  c.update(true,false,true);
  c.update(false,true,false);
  await c.settled();
  expect(calls).toEqual([true,false]);
  const unsupported=setup(false);
  unsupported.c.update(false,false,true);
  await unsupported.c.settled();
  expect(unsupported.c.current).toEqual({supported:false,active:false});
});
