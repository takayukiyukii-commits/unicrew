import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BossDesk, useDeskEdits } from "@/components/office/OfficePanels";
import { CrewList } from "@/components/office/CrewChat";
import { deliverSpoken } from "@/components/office/usePttTarget";
import { currentPttTarget, deliverPtt, focusPtt, notePttFocus, snapPtt } from "@/lib/push-to-talk";
import { emptyRun } from "@/lib/office/engine";
import { emptyTrail } from "@/lib/office/navigation";
import type { TerminalActivity } from "@/lib/office/terminal-link";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import type { Office } from "@/lib/office/types";
import { loadSettings } from "@/lib/storage";
import { showToast } from "@/lib/toast";

vi.mock("@/lib/tauri", () => ({ isTauri: () => false, referenceNames: async () => ({ entries: [], truncated: false }) }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));

const noop = () => {};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const make = (workspace = "D:/sample") => buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace, now: 1 });
type Send = React.ComponentProps<typeof BossDesk>["onSend"];
function Desk({ office, onSend }: { office: Office; onSend: Send }) {
  const [text, setText] = useState("書きかけ");
  const run = emptyRun(office);
  const edits = useDeskEdits(office.id, run.approval);
  return <BossDesk edits={edits} office={office} run={run} theme={officeTheme(office.theme)} text={text}
    setText={setText} settings={loadSettings()} picked={null} setPicked={noop} onSend={onSend}
    canSteer={false} onSteer={() => true} onRevise={noop} onApprove={noop} onPermission={noop}
    onStop={noop} onOpenFile={noop} onPickWorkspace={noop} onSide={noop} />;
}
const draw = (office: Office, onSend: Send) => act(async () => root.render(<Desk office={office} onSend={onSend} />));
const draft = () => host.querySelector<HTMLTextAreaElement>("[data-boss-composer]")!.value;
const speak = async (words: string, send = true, mark = snapPtt("office")) => {
  let result: unknown;
  await act(async () => { result = await deliverPtt("office", words, send, mark); });
  return result;
};

it("話した言葉は、手で送るときと同じ口から渡す。届いたときだけ true で、書きかけの文は触らない", async () => {
  const onSend = vi.fn<Send>(() => true);
  await draw(make(), onSend);
  expect(host.querySelector('[data-ptt-id="office"] [data-boss-composer]')).not.toBeNull();
  notePttFocus(host.querySelector("[data-boss-composer]"));
  expect(currentPttTarget()).toMatchObject({ id: "office", kind: "office", insertOnly: false });
  expect(await speak(" 見出しを短く ")).toBe(true);
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSend.mock.calls[0][0]).toBe("見出しを短く");
  expect(draft()).toBe("書きかけ");
});

it("受け取られなければ true にせず、言葉を入力欄に残して理由を出す", async () => {
  await draw(make(), () => "stale" as never);
  expect(await speak("見出しを短く")).toBe("inserted");
  expect(draft()).toBe("書きかけ 見出しを短く");
  expect(showToast).toHaveBeenCalled();
});

it("送らずに入れるだけのとき・命令の形の言葉は、入力欄に入れるだけ", async () => {
  const onSend = vi.fn<Send>(() => true);
  await draw(make(), onSend);
  expect(await speak("あとで送る", false)).toBe("inserted");
  expect(await speak("/side 相談")).toBe("inserted");
  expect(onSend).not.toHaveBeenCalled();
});

it("話している間に別の会話へ切り替えたら、どちらにも渡さない", async () => {
  const onSend = vi.fn<Send>(() => true);
  const first = make();
  await draw(first, onSend);
  const mark = snapPtt("office");
  await draw({ ...first, id: "another" }, onSend);
  expect(await speak("見出しを短く", true, mark)).toBe("changed");
  expect(onSend).not.toHaveBeenCalled();
});

it("右Alt の短押しは、会話の入力欄にカーソルを置く。書けないときは置かない", async () => {
  await draw(make(), () => true);
  const focus = async () => {
    let result: unknown;
    await act(async () => { result = focusPtt("office"); });
    return result;
  };
  expect(await focus()).toBe(true);
  expect(document.activeElement).toBe(host.querySelector("[data-boss-composer]"));
  await act(async () => (document.activeElement as HTMLElement).blur());
  host.querySelector<HTMLTextAreaElement>("[data-boss-composer]")!.readOnly = true;
  expect(await focus()).toBe(false);
  await draw(make(""), () => true);
  expect(await focus()).toBe(false);
  expect(document.activeElement).toBe(document.body);
});

it("閉じた会話には届かない", async () => {
  const onSend = vi.fn<Send>(() => true);
  await draw(make(), onSend);
  await act(async () => root.render(null));
  expect(await speak("見出しを短く")).toBe(false);
  expect(onSend).not.toHaveBeenCalled();
});

it("作業フォルダが無い・入りきらないときは false。書きかけの文は切らない", () => {
  const setText = vi.fn();
  const to = { mark: "a", name: "n", ready: true, insertOnly: false, text: "あ".repeat(3990), setText, send: () => false };
  expect(deliverSpoken({ ...to, ready: false, text: "" }, "話した", true)).toBe(false);
  expect(deliverSpoken(to, "い".repeat(20), true)).toBe(false);
  expect(deliverSpoken(to, "  ", true)).toBe(false);
  expect(setText).not.toHaveBeenCalled();
  expect(deliverSpoken(to, "短い", true)).toBe("inserted");
});

it("「この仕事に入る」は入れる仕事だけをボタンにし、押した仕事の番号を渡す", async () => {
  const office = make();
  const onEnterRun = vi.fn();
  const activity = (key: string, status: TerminalActivity["status"]) => ({ source: "runner", key, pane: 1001, status, instruction: "競合の料金を調べる" }) as TerminalActivity;
  const show = (can?: (a: TerminalActivity) => boolean) => act(async () => root.render(<CrewList visible inactive={false} onCollapse={noop}
    office={office} offices={[office]} run={emptyRun(office)} selected={null} runGoals={0}
    activities={[activity("aaaa1111", "waiting"), activity("bbbb2222", "working")]}
    canEnterRun={can} onEnterRun={onEnterRun} onSelect={noop} onSwitchOffice={noop} trail={emptyTrail}
    onEditCompany={noop} onEditStaff={noop} onAddStaff={noop} onOpenRun={noop} />));
  await show((a) => a.status !== "working");
  const buttons = host.querySelectorAll<HTMLButtonElement>("[data-enter-run]");
  expect([...buttons].map((b) => b.dataset.enterRun)).toEqual(["aaaa1111"]);
  expect(buttons[0].textContent).toContain("競合の料金を調べる");
  await act(async () => buttons[0].click());
  expect(onEnterRun.mock.calls).toEqual([["aaaa1111"]]);
  await show(undefined);
  expect(host.querySelector("[data-enter-run]")).toBeNull();
});
