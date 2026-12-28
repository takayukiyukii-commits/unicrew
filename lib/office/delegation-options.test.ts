// @vitest-environment node
import { expect, it } from "vitest";
import { agentAddress } from "./agents";
import { delegationOptions } from "./delegation-options";
import { emptyRun } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

it("同じAIを固定IDで区別し、個別の手順・下書き・自由入力のモデルIDを渡さない", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/private", now: 1 });
  const lead = office.staff.find(s => s.lead)!;
  const member = office.staff.find(s => !s.lead)!;
  const targets = Array.from({ length: 12 }, (_, i) => ({ ...member, provider: "qwen" as const,
    id: "id" + i, manual: "private", modelChoice: { model: "qwen:private" as const } }));
  office.staff = [lead, ...targets];
  const run = emptyRun(office);
  Object.assign(run.staff[lead.id], { started: true, status: "working" });
  run.staff.id1.draft = "private";
  run.awaiting = ["id1"];
  const list = (args: Record<string, unknown>) => delegationOptions(office, run, lead, args);
  const first = list({ search: "Qwen" })!;
  expect(first).not.toContain("private");
  expect(JSON.parse(first).targets).toHaveLength(10);
  expect(JSON.parse(first).targets[1]).toMatchObject({ address: agentAddress(targets[1]), awaitingReport: true });
  run.reports.push({ staffId: "id1", text: "private", files: [], failed: false });
  expect(JSON.parse(list({})!).targets[1].awaitingReport).toBe(false);
  expect(list({})).not.toContain("private");
  expect(JSON.parse(list({ offset: JSON.parse(first).nextOffset })!).targets).toHaveLength(2);
  expect(list({ other: true })).toBeNull();
  expect(list({ offset: -1 })).toBeNull();
  office.staff.push({ ...targets[0] });
  expect(list({})).not.toContain(agentAddress(targets[0]));
  run.officeId = "other";
  expect(list({})).toBeNull();
});
