import { afterEach, expect, it, vi } from "vitest";
import { labelRaw, parseProjectLabel, projectLabel, saveProjectLabel } from "./project-label";
import { catalogKey, parseCatalog, registerProject } from "./project-catalog";
import { projectRoot, projectTarget, subscribePreferences } from "./project-preferences";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { prepareProjectChange, projectPage, projectProposal } from "./office/project-tools";

const office = buildOffice({ name: "元の会話", workspace: "D:/Sample", template: OFFICE_TEMPLATES[0] });
const target = projectTarget(office)!;
const proposal = () => projectProposal(office, [office], { action: "label", title: "旅行の記録" });
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

it("変更前に名前を保存せず、確認時は会話や作業場所を変えない", () => {
  const before = JSON.stringify(office);
  const offer = proposal()!;
  expect(offer.beforeLabel).toBeNull();
  expect(prepareProjectChange(offer, office, [office], "D:/other", 7)).toBe(office);
  expect(labelRaw(target.root)).toBeNull();
  const refresh = vi.fn();
  const stop = subscribePreferences(refresh);
  expect(saveProjectLabel(target, [office], offer.beforeLabel, offer.title)).toBe("saved");
  stop();
  expect(refresh).toHaveBeenCalledOnce();
  expect(projectLabel("d:/sample/")).toBe(offer.title);
  expect(projectLabel("D:/other")).toBeUndefined();
  const tree = { ...office, workspace: "D:/tree", worktree: { root: "D:/tree", branch: "topic", source: target.root } };
  expect(projectLabel(projectRoot(tree))).toBe(offer.title);
  expect(projectPage(office, [office], {})).not.toContain(offer.title);
  expect(proposal()).toBeNull();
  expect(JSON.stringify(office)).toBe(before);
  expect(saveProjectLabel(target, [office], labelRaw(target.root))).toBe("saved");
  // 名前を外しても、プロジェクトの番号は残る。
  expect(parseCatalog(localStorage.getItem(catalogKey))).toMatchObject([{ root: target.root }]);
  expect(projectLabel(target.root)).toBeUndefined();
});

it("提案を見た後に別窓で先に保存した名前を上書きしない", () => {
  const offer = proposal()!;
  registerProject(target.root, "別窓で編集");
  const other = labelRaw(target.root);
  expect(prepareProjectChange(offer, office, [office], null, 7)).toBeNull();
  expect(saveProjectLabel(target, [office], offer.beforeLabel, offer.title)).toBe("conflict");
  expect(saveProjectLabel(target, [{ ...office, workspace: "D:/else" }], other, offer.title)).toBe("missing");
  expect(labelRaw(target.root)).toBe(other);
});

it("不明な値や隠し文字の混ざった名前を適用せず、読めない設定を残す", () => {
  for (const raw of ["{", "[]", "null", '{"label":42}', '{"label":"有効","extra":1}']) expect(parseProjectLabel(raw)).toBeNull();
  for (const raw of ["{", "{}", "null", '[{"root":"D:/Sample"}]']) {
    localStorage.setItem(catalogKey, raw);
    expect(proposal()).toBeNull();
    expect(saveProjectLabel(target, [office], labelRaw(target.root), "次")).toBe("invalid");
    expect(localStorage.getItem(catalogKey)).toBe(raw);
  }
  for (const name of [" ", "a".repeat(41), "a\u202eb", "[[完了]]"]) {
    expect(parseProjectLabel(JSON.stringify({ label: name }))).toBeNull();
    expect(projectProposal(office, [office], { action: "label", title: name })).toBeNull();
  }
});
