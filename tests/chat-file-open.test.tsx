import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyRun } from "@/lib/office/engine";
import { __resetStoreForTest, saveActiveOfficeId, saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { loadRemarkPlugins } from "@/lib/remark-plugins";
import { loadSettings } from "@/lib/storage";

const invoke = vi.hoisted(() => vi.fn());
const chosen = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/document-open", async (original) => ({ ...await original<typeof import("@/lib/document-open")>(), openChosenFile: chosen }));
import OfficeView from "@/components/office/OfficeView";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const wait = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  Element.prototype.scrollTo ??= () => {};
  localStorage.clear();
  __resetStoreForTest();
  chosen.mockReset().mockResolvedValue(undefined);
  invoke.mockReset().mockImplementation(async (_: string, { workspace, rel }: { workspace: string; rel: string }) => workspace + "/" + rel);
  await loadRemarkPlugins();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("メインの会話でも担当の会話でも、返事のファイル名を作業フォルダから探し、納品の札と同じ道で開く", async () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/one", now: Date.now() });
  const other = office.staff.find((s) => !s.lead)!;
  expect(saveOffices([office])).toBe(true);
  saveActiveOfficeId(office.id);
  const at = Date.now();
  localStorage.setItem("unicrew.projects.run.v1." + office.id, JSON.stringify({ ...emptyRun(office),
    log: [{ id: "m", kind: "lead", staffId: null, text: "できました：`docs/main.md:4`", at }],
    threads: { [other.id]: [{ id: "t", role: "out", text: "直しました：`docs/side.md` と [表](D:/one/out/side.csv)", at }] } }));
  await act(async () => root.render(<OfficeView active settings={loadSettings()} />));
  await wait(450);
  const press = async (label: string) => {
    const link = [...host.querySelectorAll<HTMLElement>("[data-file-link]")].find((l) => l.textContent === label)!;
    await act(async () => link.click());
    await wait(0);
  };
  await press("docs/main.md:4");
  expect(chosen).toHaveBeenLastCalledWith("D:/one/docs/main.md", loadSettings().fileOpenMode, "chat", loadSettings().preferredEditor);
  await act(async () => host.querySelector<HTMLElement>(".crew-agent-row:not([aria-current])")!.click());
  await press("docs/side.md");
  expect(chosen).toHaveBeenLastCalledWith("D:/one/docs/side.md", loadSettings().fileOpenMode, "chat", loadSettings().preferredEditor);
  await press("表");
  expect(chosen).toHaveBeenLastCalledWith("D:/one/out/side.csv", loadSettings().fileOpenMode, "chat", loadSettings().preferredEditor);
});
