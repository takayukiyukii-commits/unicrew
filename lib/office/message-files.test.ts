// @vitest-environment node
import { expect, it } from "vitest";
import { messageFiles } from "./message-files";
import type { BossMessage, Delivery } from "./types";

const log: BossMessage[] = [
  { id: "b", at: 2, kind: "boss", staffId: null, text: "調査" },
  { id: "a", at: 4, kind: "lead", staffId: "s", text: "納品は「表 1.csv」。old.md、later.md、https://example.org。xout.md も参照。" },
];
function file(name: string, at = 3, dir = "D:/test"): Delivery {
  return { id: name, staffId: "s", at, artifact: { name, dir, target: dir + "/" + name, kind: "doc" } };
}
it("以前・将来の納品、別の名前の一部、URL、重複を除く", () => {
  const hit = file("表 1.csv");
  const link = file("example.org");
  link.artifact.kind = "web";
  const found = messageFiles(log, [file("old.md", 1), file("later.md", 5), file("out.md"), hit, hit, link]);
  expect(found.get("a")).toEqual([hit]);
  expect(found.has("b")).toBe(false);
});
it("同名の納品や本文しかないファイルは開かない", () => {
  expect(messageFiles(log, [file("表 1.csv"), file("表 1.csv", 3, "D:/other")]).size).toBe(0);
  expect(messageFiles(log, []).size).toBe(0);
});
