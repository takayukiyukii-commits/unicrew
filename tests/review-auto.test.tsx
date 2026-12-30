// 設定の「大きな変更があれば右欄を開く」。右の欄は閉じて始まり、大きな変更が届いたときに開く。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyRun } from "@/lib/office/engine";
import { __resetStoreForTest, saveActiveOfficeId, saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { Delivery, OfficeRun } from "@/lib/office/types";
import { loadSettings } from "@/lib/storage";

type SideProps = React.ComponentProps<typeof import("@/components/office/OfficePanels").OfficeSide>;
const seen = vi.hoisted(() => ({ side: null as unknown, real: null as unknown, mocked: true }));
vi.mock("@/components/office/OfficePanels", async (original) => {
  const real = await original<typeof import("@/components/office/OfficePanels")>();
  seen.real = real.OfficeSide;
  return { ...real, BossDesk: () => null, OfficeSide: (props: SideProps) => { seen.side = props; return null; } };
});
vi.mock("@/lib/web-view", async (load) => ({ ...(await load<typeof import("@/lib/web-view")>()), useBrowserSupport: () => true }));
vi.mock("@/components/BrowserPane", async (load) => ({ ...(await load<typeof import("@/components/BrowserPane")>()), BrowserPane: () => null }));
vi.mock("@/lib/tauri", async (load) => ({ ...(await load<typeof import("@/lib/tauri")>()), isTauri: vi.fn(() => false), largeChange: vi.fn() }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
import OfficeView from "@/components/office/OfficeView";
import { isTauri, largeChange } from "@/lib/tauri";

const office = { ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "旅", workspace: "D:/work", now: Date.now() }), id: "a" };
const run = emptyRun(office);
const delivery = (id: string): Delivery => ({ id, staffId: office.staff[0].id, at: 1, artifact: { kind: "file", target: id + ".ts", label: id } as unknown as Delivery["artifact"] });
let host: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  localStorage.clear();
  __resetStoreForTest();
  seen.side = null;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const closed = () => host.querySelector(".unicrew-side")!.getAttribute("data-closed");
const side = () => seen.side as SideProps;
async function view(width: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  expect(saveOffices([office])).toBe(true);
  saveActiveOfficeId(office.id);
  const settings = { ...loadSettings(), reviewAuto: true };
  await act(async () => root.render(<OfficeView active settings={settings} />));
  await act(async () => { await new Promise((done) => setTimeout(done, 300)); });
}

it("設定を入れていても、右の欄は閉じて始まる。届いたら会話の横に開く", async () => {
  await view(1900);
  expect(closed()).toBe("true");
  expect(side().autoAllowed).toBe(true);
  await act(async () => side().onAutomatic!());
  expect(closed()).toBe("false");
  // 開いている間に次が届いても、閉じたり開き直したりしない。
  await act(async () => side().onAutomatic!());
  expect(closed()).toBe("false");
});

it.each([[1900, true], [1250, false]])("幅 %i：内蔵ブラウザーを見ている間は開かず、隠した後は、資料の欄が並ぶ広さのときだけ開く", async (width, room) => {
  await view(width);
  const globe = () => act(async () => host.querySelector<HTMLButtonElement>("[data-toggle-web]")!.click());
  await globe();
  expect(closed()).toBe("false");
  expect(side().autoAllowed).toBe(false);
  await globe();
  expect(closed()).toBe("true");
  expect(side().autoAllowed).toBe(room);
  if (!room) return;
  await act(async () => side().onAutomatic!());
  expect(closed()).toBe("false");
  expect(side().shown).toBe(true);
});

const open = vi.fn();
const remember = vi.fn();
const big = { paths: [{ path: "big.ts" }], truncated: false, history: null } as never;
const files = (...ids: string[]) => ({ ...run, deliveries: ids.map(delivery) });
function draw(next: OfficeRun, { reviewAuto = true, shown = false, threads = false } = {}) {
  vi.mocked(isTauri).mockReturnValue(true);
  const Side = seen.real as React.ComponentType<SideProps>;
  return act(async () => root.render(<Side office={office} run={next} theme={"light" as never} shown={shown}
    threadNavigation={{ offices: [office], active: threads, remember, open: undefined } as never} direct={null} reviewKey="place" earlierMemos={[]}
    onForget={vi.fn()} onMemo={vi.fn()} autoAllowed onAutomatic={open} fill onOpenFile={vi.fn()} onReveal={vi.fn()} creating={false}
    settings={{ reviewAuto } as never} onSeparate={vi.fn()} onHandoff={vi.fn() as never} onBranch={vi.fn() as never} onDraft={vi.fn(() => true)}
    onInquiry={vi.fn(() => true)} onOpenStaff={vi.fn()} />));
}
const tab = () => host.querySelector('[role=tab][aria-selected=true]')!.getAttribute("data-side-tab");

it("大きさを調べている間に手で閉じたら、開き直さない", async () => {
  let done!: (value: never) => void;
  vi.mocked(largeChange).mockReturnValueOnce(new Promise((ok) => { done = ok; }));
  await draw(files("old"), { shown: true });
  const arrived = files("old", "big");
  await draw(arrived, { shown: true });
  expect(largeChange).toHaveBeenCalledTimes(1);
  await draw(arrived);
  await act(async () => done(big));
  expect(open).not.toHaveBeenCalled();
  expect(tab()).toBe("deliveries");
});

it("前に開いて閉じた後も、関連スレッドを見て閉じた後も、次の大きな変更で開く。ほかの欄を見ている間は替えない", async () => {
  vi.mocked(largeChange).mockResolvedValue(big);
  await draw(files("old"));
  await draw(files("old", "one"));
  expect(open).toHaveBeenCalledTimes(1);
  expect(tab()).toBe("changes");
  await draw(files("old", "one"), { shown: true });
  await act(async () => host.querySelector<HTMLButtonElement>("[data-side-tab=notices]")!.click());
  await draw(files("old", "one", "two"), { shown: true });
  expect(largeChange).toHaveBeenCalledTimes(1);
  expect(tab()).toBe("notices");
  await draw(files("old", "one", "two"));
  await draw(files("old", "one", "two", "three"));
  expect(open).toHaveBeenCalledTimes(2);
  expect(tab()).toBe("changes");
  remember.mockClear();
  await act(async () => host.querySelector<HTMLButtonElement>("[data-side-tab=threads]")!.click());
  expect(remember).toHaveBeenLastCalledWith(true);
  await draw(files("old", "one", "two", "three"), { threads: true });
  await draw(files("old", "one", "two", "three", "four"), { threads: true });
  expect(open).toHaveBeenCalledTimes(3);
  // 次に移る会話で、関連スレッドの欄から始めない。
  expect(remember).toHaveBeenLastCalledWith(false);
});

it("自動で開いた［変更］を、欄を替えずにそのまま閉じても、次の大きな変更でまた開く", async () => {
  vi.mocked(largeChange).mockResolvedValue(big);
  await draw(files("old"));
  await draw(files("old", "one"));
  await draw(files("old", "one"), { shown: true });
  await draw(files("old", "one"));
  expect(tab()).toBe("changes");
  await draw(files("old", "one", "two"));
  expect(largeChange).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenCalledTimes(2);
  expect(tab()).toBe("changes");
});

it("大きな変更のときだけ開く。小さい変更、設定なし、開く前からある納品では開かない", async () => {
  vi.mocked(largeChange).mockResolvedValue(null);
  await draw(files("old"));
  expect(largeChange).not.toHaveBeenCalled();
  await draw(files("old", "small"));
  expect(largeChange).toHaveBeenCalledWith("D:/work", null, ["small.ts"]);
  expect(open).not.toHaveBeenCalled();
  vi.mocked(largeChange).mockResolvedValue(big);
  await draw(files("old", "small", "big"), { reviewAuto: false });
  expect(open).not.toHaveBeenCalled();
  await draw(files("old", "small", "big", "next"));
  expect(open).toHaveBeenCalledTimes(1);
});
