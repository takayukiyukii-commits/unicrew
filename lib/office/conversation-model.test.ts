import { afterEach, expect, it, vi } from "vitest";
import { loadSettings } from "../storage";
import { workflowTeam } from "../workflow-schedule";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { saveConversationModel } from "./conversation-model";
import { loadOffices, loadRun, saveOffices } from "./store";
import { turnChoice } from "./turn-model";

function setup() {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "作業", workspace: "D:/work", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  lead.model = "sonnet";
  const other = { ...office, id: "second", name: "別の会話" };
  const list = [office, other];
  expect(saveOffices(list)).toBe(true);
  const run = loadRun(office);
  const settings = loadSettings();
  return { office, other, run, settings, lead, list, save: () => saveConversationModel(office, run, list, settings, "haiku") };
}

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it("同じ場所の他の会話や担当を変えず、次から使うモデルを保存する。以前の予約の名簿と区別する", () => {
  const { office, other, run, settings, lead, save } = setup();
  const previous = workflowTeam(office, "subscription");
  const { next } = save()!;
  expect(lead.model).toBe("sonnet");
  expect(next.staff.find((s) => s.lead)?.model).toBe("haiku");
  expect(next.staff.filter((s) => !s.lead)).toEqual(office.staff.filter((s) => !s.lead));
  const loaded = loadOffices();
  expect(loaded).toEqual([next, other]);
  expect(turnChoice(loaded[0], run, settings, Date.now())?.usual).toBe("haiku");
  expect(workflowTeam(loaded[0], "subscription")).not.toBe(previous);
  expect(workflowTeam(loaded[1], "subscription")).toBe(workflowTeam(other, "subscription"));
  expect(save()).toBeNull();
});

it("作業中、上限待ち、別の認証方式、別窓での保存、重複した会話番号なら記録を変えない", () => {
  const { run, settings, list, save, office } = setup();
  run.busy = true;
  expect(save()).toBeNull();
  run.busy = false;
  run.limitWait = { source: "claude", id: "later", until: Date.now() + 1e4, at: Date.now() };
  expect(save()).toBeNull();
  delete run.limitWait;
  settings.authMode = "apikey";
  expect(save()).toBeNull();
  settings.authMode = "subscription";
  expect(loadOffices()).toEqual(list);
  expect(saveOffices([...list, office])).toBe(true);
  expect(save()).toBeNull();
  expect(saveOffices(list)).toBe(true);
  localStorage.setItem("unicrew.projects.run.v1." + office.id, "別の窓");
  expect(save()).toBeNull();
  expect(loadOffices()).toEqual(list);
});

it("保存できなければ元の名簿と選択を残す", () => {
  const { save, lead, list } = setup();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("保存容量不足"); });
  expect(save()).toBeNull();
  expect(lead.model).toBe("sonnet");
  expect(loadOffices()).toEqual(list);
});

it("同じ名前の AI でも固定した ID のみ変更する。推論の強さだけ変えても承認済み予約とは区別する", () => {
  const { office, settings, list, lead } = setup();
  const first = office.staff.find((s) => !s.lead)!;
  first.provider = "codex";
  const second = { ...first, id: "codex-second", assignment: undefined };
  office.staff.push(second);
  const original = { model: "gpt-6.3-astra", effort: "low" } as const;
  const value = { ...original, effort: "persistent" } as const;
  first.modelChoice = second.modelChoice = original;
  expect(saveOffices(list)).toBe(true);
  const savedList = loadOffices();
  const current = savedList[0];
  const run = loadRun(current);
  const before = workflowTeam(current, "subscription");
  const save = (id: string) => saveConversationModel(current, run, savedList, settings, value, id);
  expect(save(lead.id)).toBeNull();
  expect(save("deleted")).toBeNull();
  const saved = save(second.id)!;
  expect(loadOffices()[0]).toEqual(saved.next);
  expect(saved.next.staff.find((s) => s.id === second.id)?.modelChoice).toEqual(value);
  expect(saved.next.staff.find((s) => s.id === first.id)?.modelChoice).toEqual(original);
  expect(saved.next.staff.find((s) => s.lead)).toEqual(current.staff.find((s) => s.lead));
  expect(workflowTeam(saved.next, "subscription")).not.toBe(before);
  expect(save(first.id)).toBeNull();
});
