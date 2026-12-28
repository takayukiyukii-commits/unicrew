import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arrangement, revise } from "@/lib/office/conversation-list";
import type { ChatJump } from "@/lib/office/chat-choices";
import { __resetStoreForTest, loadOffices, saveRun, saveActiveOfficeId, saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { Office, OfficeRun } from "@/lib/office/types";
import { loadSettings } from "@/lib/storage";
import { setLocale } from "@/lib/i18n";

const seen = vi.hoisted(() => ({
  host: null as null | import("@/lib/office/runner").RunnerHost,
  desk: null as null | { text: string; setText: (text: string) => void },
  suspended: [] as string[],
  background: null as null | ((value: { id: string; label: string; name: string; waiting: boolean } | null) => void),
}));
vi.mock("@/components/office/OfficePanels", async (original) => ({
  ...await original<typeof import("@/components/office/OfficePanels")>(),
  BossDesk: (props: NonNullable<typeof seen.desk>) => {
    seen.desk = props;
    return <div data-chat-composer=""><textarea value={props.text} onChange={(e) => props.setText(e.target.value)} /></div>;
  },
  OfficeSide: () => null,
}));
vi.mock("@/lib/office/runner", async (original) => {
  const real = await original<typeof import("@/lib/office/runner")>();
  return { ...real, OfficeRunner: class extends real.OfficeRunner {
    constructor(...args: ConstructorParameters<typeof real.OfficeRunner>) { super(...args); seen.host = args[0]; }
    dispatch(...args: Parameters<InstanceType<typeof real.OfficeRunner>["dispatch"]>) { if (args[0].t === "suspend") seen.suspended.push(seen.host!.getOffice()!.id); return super.dispatch(...args); }
  } };
});
vi.mock("@/lib/office/routine-worker", async (original) => {
  const real = await original<typeof import("@/lib/office/routine-worker")>();
  return { ...real, RoutineWorker: class extends real.RoutineWorker {
    constructor(...args: ConstructorParameters<typeof real.RoutineWorker>) { super(...args); seen.background = args[0] as typeof seen.background; }
  } };
});
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: vi.fn() }));
import OfficeView from "@/components/office/OfficeView";
import { askUser } from "@/lib/ask-user";
import { ownerContext, ownerStatus } from "@/lib/office/owner-link";
import { showToast } from "@/lib/toast";

const now = Date.now();
const make = (id: string, n = 0): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "会話" + id, workspace: "D:/one", now: now - 1000 * n }), id });
const a = make("a"), b = make("b", 1), c = make("c", 2);
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const jump = React.createRef<ChatJump>();
let answer: (yes: boolean) => void;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  localStorage.clear();
  __resetStoreForTest();
  setLocale("ja");
  seen.suspended = [];
  vi.mocked(showToast).mockClear();
  vi.mocked(askUser).mockReset().mockImplementation(() => new Promise((done) => { answer = done; }));
  expect(saveOffices([a, b, c])).toBe(true);
  saveActiveOfficeId("a");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await draw();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const draw = (props: Partial<React.ComponentProps<typeof OfficeView>> = {}) =>
  act(async () => root.render(<OfficeView active settings={loadSettings()} chatJump={jump} {...props} />));
const run = () => seen.host!.getRun()!;
const opened = () => run().officeId;
const change = (patch: (run: OfficeRun) => Partial<OfficeRun>) => act(async () => { seen.host!.setRun({ ...run(), ...patch(run()) }); });
const work = (patch: Partial<OfficeRun> = {}) => change((r) => {
  const lead = a.staff.find((s) => s.lead)!.id;
  return { busy: true, staff: { ...r.staff, [lead]: { ...r.staff[lead], status: "working", started: true } }, ...patch };
});
const row = (office: Office) => [...host.querySelectorAll(".crew-project")].find((el) => el.querySelector("strong")!.textContent === office.name) as HTMLElement;
const viaRow = (office: Office) => act(async () => row(office).click());
const viaSelect = (office: Office) => act(async () => {
  const select = host.querySelector<HTMLSelectElement>(".crew-select select")!;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, office.id);
  select.dispatchEvent(new Event("change", { bubbles: true }));
});
const viaPalette = (office: Office) => act(async () => { expect(jump.current!.open(office.id)).toBe(true); });
const viaBackground = async (office: Office) => {
  await act(async () => seen.background!({ id: office.id, label: "定期の仕事", name: office.name, waiting: false }));
  await act(async () => ([...host.querySelectorAll("button")].find((el) => el.textContent === "仕事を開く") as HTMLElement).click());
};

const stops = () => seen.suspended;

const keyA = "unicrew.projects.run.v1.a";
async function restart() {
  await act(async () => root.unmount());
  __resetStoreForTest();
  root = createRoot(host);
  await draw();
}

it.each(["closed", "open", "unknown", "changed"])("再起動時、別窓が使っていない会話だけ復旧する %s", async (owner) => {
  await work();
  await viaRow(b);
  const raw = localStorage.getItem(keyA)!;
  expect(JSON.parse(raw).busy).toBe(true);
  if (owner !== "unknown") {
    const locks = {
      query: async () => ({ held: [] }),
      request: async (name: string, opts: LockOptions | (() => unknown), cb: (lock: unknown) => unknown) => {
        if (typeof opts === "function") return opts();
        if (name === "unicrew.open-conversation.a" && owner === "changed" && opts.mode === "exclusive") {
          localStorage.setItem(keyA, JSON.stringify({ ...JSON.parse(raw), busy: false, briefed: true }));
        }
        if (name === "unicrew.open-conversation.a" && owner === "open" && opts.mode === "exclusive" && opts.ifAvailable) return cb(null);
        return cb({ name });
      },
    };
    vi.stubGlobal("navigator", { platform: navigator.platform, userAgent: navigator.userAgent, locks });
  }
  await restart();
  expect(opened()).toBe("b");
  const saved = localStorage.getItem(keyA)!;
  if (owner === "closed") expect(JSON.parse(saved).busy).toBe(false);
  else if (owner === "changed") expect(saved).toBe(JSON.stringify({ ...JSON.parse(raw), busy: false, briefed: true }));
  else expect(saved).toBe(raw);
  expect(saveRun({ ...run() })).toBe(true);
});

it("復旧中の読み直しで別窓の完了を取り込み、続けて保存できる", async () => {
  const done = JSON.stringify(run());
  localStorage.setItem(keyA, JSON.stringify({ ...run(), busy: true }));
  await restart();
  localStorage.setItem(keyA, done);
  const button = [...host.querySelectorAll("button")].find((el) => el.textContent === "会話を読み直す")!;
  seen.suspended = [];
  await act(async () => button.click());
  expect(stops()).toEqual([]);
  expect(localStorage.getItem(keyA)).toBe(done);
  expect(host.textContent).not.toContain("会話を読み直す");
  expect(saveRun({ ...run() })).toBe(true);
});

describe("作業中に別の会話を開いても、元の仕事はその会話で続く", () => {
  it.each([["行", viaRow], ["選択欄", viaSelect], ["Ctrl+K", viaPalette], ["裏の仕事の帯", viaBackground]])("%s で移り、同じ状態に戻れる", async (_, go) => {
    revise(arrangement(b), { unread: true });
    await work({ pending: ["続きも", "もう1つ"] });
    const original = run();
    await go(b);
    expect(opened()).toBe("b");
    expect(run().busy).toBe(false);
    expect(arrangement(b).value.unread).toBeUndefined();
    await viaRow(a);
    expect(run()).toBe(original);
    expect(run().pending).toEqual(["続きも", "もう1つ"]);
    expect(askUser).not.toHaveBeenCalled();
    expect(stops()).not.toContain("a");
  });

  it("確認と未送信の指示をまとめて保持する", async () => {
    await change(() => ({ pending: ["続きも"], approval: { id: "x", staffId: a.staff[0].id, title: "案", body: "", file: null, at: now } }));
    await viaRow(b);
    await viaRow(a);
    expect(run().approval?.title).toBe("案");
    expect(run().pending).toEqual(["続きも"]);
  });

  it.each<[string, (r: OfficeRun) => Partial<OfficeRun>]>([
    ["止まっているとき", () => ({})],
    ["確認待ちだけのとき", () => ({ approval: { id: "x", staffId: a.staff[0].id, title: "案", body: "", file: null, at: now } })],
    ["質問待ちだけのとき", () => ({ log: [{ id: "q", kind: "question", staffId: a.staff[0].id, text: "どちら？", at: now, answered: false }] })],
  ])("%sは聞かずに移り、止めた印も付けない", async (_, patch) => {
    await change(patch);
    const previous = run();
    await viaRow(b);
    expect(askUser).not.toHaveBeenCalled();
    expect(opened()).toBe("b");
    await viaRow(a);
    expect(run().approval).toEqual(previous.approval);
    expect(run().log).toEqual(previous.log);
  });

  it("許可待ちと作業中の会話を同時に保持する", async () => {
    await change(() => ({ permissions: [{ id: "p", staffId: a.staff[0].id, requestId: "r", toolName: "Bash", text: "実行", at: now }] }));
    await viaRow(b);
    await work();
    await viaRow(c);
    expect(run().busy).toBe(false);
    await viaRow(a);
    expect(run().permissions[0].requestId).toBe("r");
    await viaRow(b);
    expect(run().busy).toBe(true);
    expect(run().permissions).toEqual([]);
    expect(stops()).not.toContain("a");
    expect(stops()).not.toContain("b");
  });

  it("別窓で行き先が消えたら現在の仕事を止めない", async () => {
    await work();
    expect(saveOffices([a, c])).toBe(true);
    await viaRow(b);
    expect(opened()).toBe("a");
    expect(run().busy).toBe(true);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining("移動を止めました"), "error");
    expect(loadOffices().map((o) => o.id)).toEqual(["a", "c"]);
  });

  it("別の会話を右クリックして、指定した会話だけを確認後に削除する", async () => {
    await work();
    const original = run();
    const ask = async () => {
      await act(async () => { row(b).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
      const button = [...document.querySelectorAll<HTMLButtonElement>("[data-thread-menu] button")].find((el) => el.textContent === "会話を削除")!;
      await act(async () => button.click());
      expect(askUser).toHaveBeenCalledWith(expect.stringContaining(b.name), expect.anything());
    };
    await ask();
    expect(loadOffices()).toHaveLength(3);
    await act(async () => answer(false));
    expect(loadOffices()).toHaveLength(3);
    await ask();
    await act(async () => answer(true));
    expect(loadOffices().map((o) => o.id)).toEqual(["a", "c"]);
    expect(run()).toBe(original);
    expect(stops()).not.toContain("a");
  });
});

describe("Ctrl+K から会話を開く", () => {
  it("いまの会話を除いて渡し、消えた会話は知らせる", async () => {
    expect(jump.current!.list().map((chat) => chat.id)).toEqual(["b", "c"]);
    await act(async () => { expect(jump.current!.open("none")).toBe(true); });
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining("移動を止めました"), "error");
    expect(opened()).toBe("a");
  });
  it.each([["ほかの窓を開いている", { shortcutsBlocked: true }], ["会話の画面が隠れている", { active: false }]])("%sときは移らない", async (_, props) => {
    await draw(props);
    await act(async () => { expect(jump.current!.open("b")).toBe(false); });
    expect(opened()).toBe("a");
  });
});

describe("文章の入力欄にいるまま、キーで移る", () => {
  const press = (props: KeyboardEventInit) => act(async () => {
    host.querySelector("[data-chat-composer] textarea")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, ...props }));
  });
  it("Ctrl+数字と前後で移り、書きかけは元の会話に残る", async () => {
    await act(async () => seen.desk!.setText("書きかけ"));
    const order = [...host.querySelectorAll(".crew-project strong")].map((el) => el.textContent);
    await press({ key: String(order.indexOf(b.name) + 1) });
    expect(opened()).toBe("b");
    expect(seen.desk!.text).toBe("");
    await act(async () => seen.desk!.setText("b の分"));
    await press({ key: order.indexOf(a.name) < order.indexOf(b.name) ? "{" : "}", shiftKey: true });
    expect(opened()).toBe("a");
    expect(seen.desk!.text).toBe("書きかけ");
  });
  it("変換中は効かない。作業中は行を押したときと同じく止めずに移る", async () => {
    const at = { key: String([...host.querySelectorAll(".crew-project strong")].findIndex((el) => el.textContent === b.name) + 1) };
    await press({ ...at, isComposing: true });
    expect(opened()).toBe("a");
    await work();
    await press(at);
    expect(askUser).not.toHaveBeenCalled();
    expect(stops()).not.toContain("a");
    expect(opened()).toBe("b");
  });
  it("ほかの窓を開いている間は、作業中でも効かない", async () => {
    await work();
    await draw({ shortcutsBlocked: true });
    await press({ key: "1" }); await press({ key: "2" }); await press({ key: "3" });
    expect(askUser).not.toHaveBeenCalled();
  });
  it("番号のキーを、行の説明にも出す", () => {
    const titles = [...host.querySelectorAll(".crew-project")].map((el) => el.getAttribute("title")!);
    expect(titles).toHaveLength(3);
    titles.forEach((title, i) => expect(title.endsWith(" · Ctrl+" + (i + 1))).toBe(true));
  });
});

it("QR や設定の窓を開いていても許可したスマホの指示は受け、題を付け替えている途中は受けない", async () => {
  const now = () => { const c = ownerContext()!; return [c.available, c.reachable]; };
  expect(now()).toEqual([true, true]);
  await draw({ shortcutsBlocked: true });
  // 手元のキー操作とほかのアプリからの操作は止めたまま
  expect(now()).toEqual([false, true]);
  await act(async () => { expect(ownerContext()!.dispatch({ t: "boss", text: "スマホから", at: Date.now() })).toBe(true); });
  expect(run().log.some((line) => line.kind === "boss" && line.text === "スマホから")).toBe(true);
  // 一覧に出ている題を、共有の画面にも出す（依頼の題が付いたら替わる）
  await change((r) => ({ usage: { ...r.usage, title: "依頼の題" } }) as Partial<OfficeRun>);
  expect(ownerStatus().source).toMatchObject({ title: a.name, label: "依頼の題" });
  await draw({ active: false });
  expect(ownerContext()).toBeUndefined();
});
