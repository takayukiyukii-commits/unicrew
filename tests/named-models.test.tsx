import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ModelPicker } from "@/components/office/ModelPicker";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { agentConnectedModels, agentNamedModels } from "@/lib/tauri";

vi.mock("@/lib/tauri", async (original) => ({ ...await original<typeof import("@/lib/tauri")>(), agentNamedModels: vi.fn(), agentConnectedModels: vi.fn() }));

it("候補を本人が求めたときだけ読み、宛先や作業場所が変わった後の応答は採用しない", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  Element.prototype.scrollIntoView = () => {};
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
  const staff = { ...office.staff[0], provider: "kiro" as const };
  const rows = [{ id: "kiro:", efforts:[] }];
  const choose = vi.fn();
  const draw = (path: string | null) => act(async () => {
    root.render(<ModelPicker office={{ ...office, workspace:path }} staff={staff} normal={null} value={{ model:"kiro:" }}
      catalog={{ rows, allRows:rows, ready:true, loading:false, prefs:null, open:()=>{}, refresh:()=>{} } as never} onSelect={choose} />);
  });
  const press = (key: string) => act(async () => { box.querySelector<HTMLButtonElement>("[" + key + "]")!.click(); });
  const get = vi.mocked(agentNamedModels);
  try {
    await draw("D:/sample");
    await press("data-model-trigger");
    expect(get).not.toHaveBeenCalled();
    let reply!: (v:string[])=>void;
    get.mockImplementationOnce(()=>new Promise<string[]>(resolve=>{reply=resolve;}));
    await press("data-fetch-models");
    expect(get).toHaveBeenCalledWith("kiro","D:/sample");
    expect(box.querySelector<HTMLButtonElement>("[data-fetch-models]")!.disabled).toBe(true);
    await draw("D:/next");
    await act(async()=>reply(["wrong-project"]));
    await press("data-model-trigger");
    expect(box.textContent).not.toContain("wrong-project");
    get.mockRejectedValueOnce("LOGIN");
    await press("data-fetch-models");
    expect(box.querySelector("[data-model-discovery=login]")).toBeTruthy();
    get.mockResolvedValueOnce(["agent-v1","team/model-v2","agent-v1","bad text", "",{id:"not-text"}]);
    await press("data-fetch-models");
    expect(get).toHaveBeenLastCalledWith("kiro","D:/next");
    expect(box.querySelector("[data-model-discovery=loaded]")).toBeTruthy();
    expect(Array.from(box.querySelectorAll("[data-model-id]"), e=>e.getAttribute("data-model-id")))
      .toEqual(["kiro:","kiro:agent-v1","kiro:team/model-v2"]);
    await press('data-model-id="kiro:team/model-v2"');
    await press("data-pick-model");
    expect(choose).toHaveBeenCalledWith({model:"kiro:team/model-v2"});
    await draw(null);
    await press("data-model-trigger");
    expect(box.querySelector("[data-fetch-models]")).toBeNull();
  } finally {
    await act(async()=>root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["codex","claude"] as const)("%s の端末内の候補と現在の候補を切り替え、今の一覧にない強さを選べない", async (provider) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  Element.prototype.scrollIntoView = () => {};
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const office = buildOffice({ template:OFFICE_TEMPLATES[0], name:"作業", workspace:"D:/demo", now:1 });
  const staff = { ...office.staff[0], provider };
  const id=provider==="claude" ? "live:opus" : "gpt-6.3-astra";
  const local=provider==="claude" ? "sonnet" : "gpt-6.2-sol";
  const rows = [{ id:local, efforts:["max"] }];
  const choose=vi.fn();
  const click = (query:string) => act(async () => { box.querySelector<HTMLButtonElement>("[" + query + "]")!.click(); });
  const get=vi.mocked(agentConnectedModels);
  get.mockClear();
  get.mockResolvedValue({ version:"2.1.400", models:[{id,efforts:["high"]}] });
  try {
    await act(async()=>root.render(<ModelPicker office={office} staff={staff} normal={null} value={null}
      catalog={{ rows, allRows:rows, ready:true, loading:false, prefs:null, open:()=>{}, refresh:()=>{} } as never} onSelect={choose} />));
    await click("data-model-trigger");
    expect(get).not.toHaveBeenCalled();
    await click("data-fetch-models");
    expect(get).toHaveBeenCalledWith(provider,undefined);
    expect(box.querySelector('[data-model-id="'+local+'"]')).toBeNull();
    await click('data-model-id="'+id+'"');
    expect(box.querySelector('[data-effort="max"]')).toBeNull();
    await click('data-effort="high"');
    await click("data-pick-model");
    expect(choose).toHaveBeenCalledWith({model:id,effort:"high"});
  } finally {
    await act(async()=>root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});
