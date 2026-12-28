// @vitest-environment node
import { expect, it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { adjacentAI, chatReference, findChatReference, isChatReference } from "./chat-reference";
import type { Office } from "./types";

const sample = buildOffice({ template: OFFICE_TEMPLATES[0], name: "原稿", workspace: "D:/旅", now: 1 });
const first = { ...sample.staff[0], id: "s1", lead: false, provider: "codex" as const, assignment: { provider: "codex", number: 1 } };
const tenth = { ...first, id: "s10", assignment: { provider: "codex", number: 10 } };
const lead = sample.staff[0];
const office: Office = { ...sample, staff: [first, lead, tenth] };
const ref = chatReference(office, first)!;

it("題名・ファイル・本文を含めず、改名と表示順変更の後も同じ相手を開く", () => {
  expect(ref).toMatch(/^unicrew:\/\/conversation\/v1#[a-f0-9]{64}$/);
  const moved = { ...office, workspace: "D:/後", name: "今の題", staff: [lead, tenth, first] };
  expect(chatReference(moved, first)).toBe(ref);
  expect(findChatReference(" " + ref + "\n", [moved])).toEqual({ office: moved, member: first });
  expect(chatReference(office, tenth)).not.toBe(ref);
  expect(isChatReference("see " + ref)).toBe(false);
  for (const link of [ref + "x", ref.slice(0, -1), ref.toUpperCase(), "text " + ref]) {
    expect(findChatReference(link, [office])).toBeUndefined();
  }
});

it("同じ番号の会話・割り当て直し・役割変更・欠番・削除時は他の宛先で代用しない", () => {
  for (const change of [
    { createdAt: 2 }, { id: office.id + "0" }, { staff: [lead, tenth] }, { staff: [first, first, lead] },
    { staff: [lead, { ...first, provider: "claude" as const }] }, { staff: [lead, { ...first, assignment: tenth.assignment }] },
    { staff: [{ ...lead, lead: false }, { ...first, lead: true }] }, { staff: [first, { ...lead, lead: false }] },
  ]) expect(findChatReference(ref, [{ ...office, ...change }])).toBeUndefined();
  expect(findChatReference(ref, [office, { ...office, staff: [lead, tenth] }])).toBeUndefined();
  expect(chatReference(office, { ...first })).toBeUndefined();
});

it("割り当ては変更せず、主会話から名簿順に一周する。未割り当ては飛ばす", () => {
  const saved = JSON.stringify(office);
  expect(adjacentAI(office, lead, "nextAI")).toBe(first);
  expect(adjacentAI(office, lead, "previousAI")).toBe(tenth);
  expect(adjacentAI(office, first, "nextAI")).toBe(tenth);
  expect(adjacentAI(office, tenth, "nextAI")).toBe(lead);
  expect(JSON.stringify(office)).toBe(saved);
  const empty = { ...office, staff: [lead, { ...first, provider: "unknown" as typeof first.provider }] };
  expect(adjacentAI(empty, lead, "previousAI")).toBeUndefined();
  expect(adjacentAI(office, { ...lead }, "nextAI")).toBeUndefined();
});
