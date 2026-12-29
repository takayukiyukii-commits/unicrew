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
  vi.unstubAllGlobals();
});

it("設定を入れていても、右の欄は閉じて始まる。届いたら会話の横に開く", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1900);
  expect(saveOffices([office])).toBe(true);
  saveActiveOfficeId(office.id);
  const settings = { ...loadSettings(), reviewAuto: true };
  await act(async () => root.render(<OfficeView active settings={settings} />));
  await act(async () => { await new Promise((done) => setTimeout(done, 300)); });
  const closed = () => host.querySelector(".unicrew-side")!.getAttribute("data-closed");
  const side = () => seen.side as SideProps;
  expect(closed()).toBe("true");
  expect(side().autoAllowed).toBe(true);
  await act(async () => side().onAutomatic!());
  expect(closed()).toBe("false");
  // 開いている間に次が届いても、閉じたり開き直したりしない。
  await act(async () => side().onAutomatic!());
  expect(closed()).toBe("false");
});

it("大きな変更のときだけ開く。小さい変更、設定なし、開く前からある納品では開かない", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  const Side = seen.real as React.ComponentType<SideProps>;
  const open = vi.fn();
  const draw = (next: OfficeRun, reviewAuto = true) => act(async () => root.render(<Side office={office} run={next} theme={"light" as never}
    threadNavigation={{ offices: [office], active: false, remember: vi.fn(), open: undefined } as never} direct={null} reviewKey="place" earlierMemos={[]}
    onForget={vi.fn()} onMemo={vi.fn()} autoAllowed onAutomatic={open} fill onOpenFile={vi.fn()} onReveal={vi.fn()} creating={false}
    settings={{ reviewAuto } as never} onSeparate={vi.fn()} onHandoff={vi.fn() as never} onBranch={vi.fn() as never} onDraft={vi.fn(() => true)}
    onInquiry={vi.fn(() => true)} onOpenStaff={vi.fn()} />));
  vi.mocked(largeChange).mockResolvedValue(null);
  await draw({ ...run, deliveries: [delivery("old")] });
  expect(largeChange).not.toHaveBeenCalled();
  await draw({ ...run, deliveries: [delivery("old"), delivery("small")] });
  expect(largeChange).toHaveBeenCalledWith("D:/work", null, ["small.ts"]);
  expect(open).not.toHaveBeenCalled();
  vi.mocked(largeChange).mockResolvedValue({ paths: [{ path: "big.ts" }], truncated: false, history: null } as never);
  await draw({ ...run, deliveries: [delivery("old"), delivery("small"), delivery("big")] }, false);
  expect(open).not.toHaveBeenCalled();
  await draw({ ...run, deliveries: [delivery("old"), delivery("small"), delivery("big"), delivery("next")] });
  expect(open).toHaveBeenCalledTimes(1);
});
