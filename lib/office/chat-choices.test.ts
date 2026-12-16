import { beforeEach, expect, it } from "vitest";
import { fuzzyFilter } from "../fuzzy";
import { arrangement, positionFor, revise } from "./conversation-list";
import { chatChoices } from "./chat-choices";
import { emptyRun } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office } from "./types";

const now = Date.now();
const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "", workspace: "D:/work/site", now });
const office = (id: string, ago: number, patch: Partial<Office> = {}): Office =>
  ({ ...base, id, name: "会話" + id, createdAt: now - ago, updatedAt: now - ago, ...patch });
const list = (offices: Office[], current = "a") => chatChoices(offices, current, emptyRun(offices.find((o) => o.id === current)!), {}, now, "ja");
const recent = (offices: Office[]) => list(offices).filter((chat) => chat.recent).map((chat) => chat.id);
const eight = () => ["a", "b", "c", "d", "e", "f", "g", "h"].map((id, i) => office(id, i * 1000));
beforeEach(() => localStorage.clear());

it("最後のやり取りが新しい順に、打つ前は5件まで。いまの会話は出さない", () => {
  const offices = eight();
  const run = emptyRun(offices[7]);
  run.log.push({ id: "m", kind: "lead", staffId: null, text: "返事", at: now + 5 });
  localStorage.setItem("unicrew.projects.run.v1.h", JSON.stringify(run));
  expect(list(offices).map((chat) => chat.id)).toEqual(["h", "b", "c", "d", "e", "f", "g"]);
  expect(recent(offices)).toEqual(["h", "b", "c", "d", "e"]);
  expect(list([offices[0]])).toEqual([]);
});

it("しまった会話と後での会話は、打ったときだけ出す", () => {
  const offices = eight();
  for (const [i, choice] of [[1, "archived"], [2, "forever"], [3, "stored"]] as const)
    expect(revise(arrangement(offices[i]), { position: choice === "forever" ? { mode: "later", at: now } : positionFor(choice, now, {}) })).not.toBeNull();
  expect(recent(offices)).toEqual(["e", "f", "g", "h"]);
  expect(list(offices).map((chat) => chat.id)).toEqual(expect.arrayContaining(["b", "c", "d"]));
});

it("会話・プロジェクト・フォルダ・ブランチ・AI の名前で絞れる", () => {
  const tree = office("t", 1, { name: "請求書", workspace: "D:/trees/t1", worktree: { root: "D:/trees/t1", branch: "unicrew/invoice", source: "D:/work/shop" } });
  const [chat] = list([office("a", 0), tree]);
  expect(chat).toMatchObject({ name: "請求書", place: "shop", recent: true });
  expect(chat.also).toEqual(["t1", "unicrew/invoice"]);
  const text = [chat.name, chat.place, chat.agent, ...chat.also].join("  ");
  for (const word of ["請求", "shop", "t1", "invoice", chat.agent!]) expect(fuzzyFilter([chat], word, () => text)).toHaveLength(1);
});
