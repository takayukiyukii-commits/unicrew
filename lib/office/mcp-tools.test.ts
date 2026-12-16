import { afterEach, expect, it, vi } from "vitest";
import { mcpCommonKey, mcpList, mcpSnapshot, saveMcpRules } from "../agent-mcp";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { projectTarget, sectionPreferenceKey } from "../project-preferences";
import { mcpEnabled, mcpOfferKey, mcpPage, mcpProposal, mcpSamePlace, mcpView, nextRules, saveMcpProposal, type McpProposal } from "./mcp-tools";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "Demo", workspace: "D:/main", now: 1 });
const project = projectTarget(office)!;
const snap = () => mcpSnapshot("codex", project.root);
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

function propose(args: Record<string, unknown>, listed = ["docs", "repo"]) {
  const view = mcpView(office, "codex", listed)!;
  return mcpProposal(office, view, args);
}

it("会話の道具と MCP の許可がどちらもオンのときだけ使える", () => {
  expect(mcpEnabled({})).toBe(false);
  expect(mcpEnabled({ mcpTools: true })).toBe(false);
  expect(mcpEnabled({ conversationTools: true })).toBe(false);
  expect(mcpEnabled({ conversationTools: true, mcpTools: true })).toBe(true);
});

it("AI には登録名と指定だけを渡し、パスやコマンドを渡さない", () => {
  expect(saveMcpRules("codex", "shared", project, [office], snap(), { repo: true })).toBe("saved");
  expect(saveMcpRules("codex", "project", project, [office], snap(), { repo: false, extra: true })).toBe("saved");
  const view = mcpView(office, "codex", ["docs", "bad name", "repo"])!;
  expect(view.names).toEqual(["docs", "extra", "repo"]);
  const page = JSON.parse(mcpPage(view, {})!);
  expect(page).toEqual({ projectScope: true, nextOffset: null, servers: [
    { name: "docs", shared: "cli", project: "default", effective: "cli" },
    { name: "extra", shared: "cli", project: "off", effective: "off" },
    { name: "repo", shared: "off", project: "cli", effective: "cli" },
  ] });
  expect(JSON.stringify(page)).not.toContain("D:/main");
  expect(mcpPage(view, { offset: 3 })).toBeNull();
  expect(mcpPage(view, { offset: -1 })).toBeNull();
  expect(mcpPage(view, { other: 1 })).toBeNull();
  expect(mcpView(office, "cursor", [])).toBeNull();
  const many = mcpView(office, "codex", Array.from({ length: 25 }, (_, i) => "s" + i))!;
  expect(JSON.parse(mcpPage(many, {})!).nextOffset).toBe(20);
  expect(many.names).toHaveLength(27);
  expect(JSON.parse(mcpPage(many, { offset: 20 })!).servers).toHaveLength(7);
});

it("案は読んだ名前・決まった値・範囲だけ。追加や余分な項目は受け付けない", () => {
  for (const args of [{ name: "docs", use: "off" }, { name: "docs", use: "off", scope: "shared", command: "x" },
    { name: "docs", use: "on", scope: "shared" }, { name: "docs", use: "off", scope: "all" },
    { name: "new", use: "off", scope: "shared" }, { name: "docs", use: "default", scope: "shared" },
    { name: "docs", use: "cli", scope: "shared" }])
    expect(typeof propose(args)).toBe("string");
  const offer = propose({ name: "docs", use: "off", scope: "project" }) as McpProposal;
  expect(offer).toMatchObject({ name: "docs", use: "off", from: "default", scope: "project", provider: "codex" });
  expect(nextRules(offer)).toEqual({ docs: true });
});

it("読んだ後に別の画面で変わったら、案も保存も止める", () => {
  const view = mcpView(office, "codex", ["docs"])!;
  const offer = mcpProposal(office, view, { name: "docs", use: "off", scope: "shared" }) as McpProposal;
  expect(saveMcpRules("codex", "shared", project, [office], snap(), { docs: true })).toBe("saved");
  expect(typeof mcpProposal(office, view, { name: "docs", use: "off", scope: "project" })).toBe("string");
  expect(saveMcpProposal(offer, [office])).toBe("conflict");
});

it("本人が保存すると次の起動から外れ、戻すと共通の指定に従う", () => {
  const off = propose({ name: "repo", use: "off", scope: "shared" }) as McpProposal;
  expect(saveMcpProposal(off, [office])).toBe("saved");
  expect(mcpList(office, "codex")).toEqual(["repo"]);
  const on = propose({ name: "repo", use: "cli", scope: "project" }) as McpProposal;
  expect(on.from).toBe("default");
  expect(saveMcpProposal(on, [office])).toBe("saved");
  expect(mcpList(office, "codex")).toEqual([]);
  const back = propose({ name: "repo", use: "default", scope: "project" }) as McpProposal;
  expect(saveMcpProposal(back, [office])).toBe("saved");
  expect(mcpList(office, "codex")).toEqual(["repo"]);
  const shared = propose({ name: "repo", use: "cli", scope: "shared" }) as McpProposal;
  expect(saveMcpProposal(shared, [office])).toBe("saved");
  expect(mcpList(office, "codex")).toEqual([]);
  expect(saveMcpProposal(propose({ name: "docs", use: "off", scope: "project" }) as McpProposal, [])).toBe("missing");
});

it("この作業場所の個別の指定が優先されて止まらない共通のオフは出さず、前後と確認の要否を渡す", () => {
  expect(saveMcpRules("codex", "project", project, [office], snap(), { repo: false })).toBe("saved");
  expect(propose({ name: "repo", use: "off", scope: "shared" })).toContain("Use scope project");
  const here = propose({ name: "repo", use: "off", scope: "project" }) as McpProposal;
  expect(here).toMatchObject({ from: "cli", shared: "cli", offNow: false, offAfter: true, opening: false });
  expect(saveMcpRules("codex", "shared", project, [office], snap(), { docs: true })).toBe("saved");
  // 共通がオフでも、この作業場所だけ「CLI に従う」にすると接続しうる＝確認が要る。
  expect(propose({ name: "docs", use: "cli", scope: "project" })).toMatchObject({ offNow: true, offAfter: false, opening: true });
  expect(propose({ name: "docs", use: "cli", scope: "shared" })).toMatchObject({ shared: "off", offNow: true, offAfter: false, opening: true });
  // 個別の指定が止めている名前の共通の「CLI に従う」は、この作業場所では変わらなくても、ほかでは接続しうる。
  expect(saveMcpRules("codex", "project", project, [office], snap(), { repo: true })).toBe("saved");
  expect(saveMcpRules("codex", "shared", project, [office], snap(), { docs: true, repo: true })).toBe("saved");
  expect(propose({ name: "repo", use: "cli", scope: "shared" })).toMatchObject({ offNow: true, offAfter: true, opening: true });
  expect(propose({ name: "repo", use: "default", scope: "project" })).toMatchObject({ offNow: true, offAfter: true, opening: false });
});

it("共通のオフは、ほかのフォルダの個別の指定と合わせて上限を超えるなら保存しない", () => {
  const other = buildOffice({ template: OFFICE_TEMPLATES[0], name: "Other", workspace: "D:/other", now: 2 });
  const otherTarget = projectTarget(other)!;
  const full = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ["o" + i, true]));
  expect(saveMcpRules("codex", "project", otherTarget, [other], mcpSnapshot("codex", otherTarget.root), full)).toBe("saved");
  // この作業場所では上限に届かないが、D:/other では33件になる。
  const offer = propose({ name: "docs", use: "off", scope: "shared" }) as McpProposal;
  expect(offer.offAfter).toBe(true);
  expect(saveMcpProposal(offer, [office])).toBe("limit");
  expect(mcpList(office, "codex")).toEqual([]);
  // ほかのフォルダの指定と重なる名前なら、件数は増えないので保存できる。
  const same = mcpView(office, "codex", ["o0"])!;
  expect(saveMcpProposal(mcpProposal(office, same, { name: "o0", use: "off", scope: "shared" }) as McpProposal, [office])).toBe("saved");
});

it("すでに上限を超えている作業場所でも、止める名前を増やさない変更は保存できる", () => {
  const other = buildOffice({ template: OFFICE_TEMPLATES[0], name: "Other", workspace: "D:/other", now: 2 });
  const otherTarget = projectTarget(other)!;
  const otherKey = sectionPreferenceKey(otherTarget.root, "mcp-codex")!;
  // この確かめを足す前に保存された記録：共通3件＋D:/other の個別31件＝34件。
  localStorage.setItem(mcpCommonKey("codex"), JSON.stringify({ a: true, b: true, c: true }));
  localStorage.setItem(otherKey, JSON.stringify(Object.fromEntries(Array.from({ length: 31 }, (_, i) => ["o" + i, true]))));
  expect(saveMcpRules("codex", "shared", project, [office], snap(), { b: true, c: true })).toBe("saved");
  expect(saveMcpRules("codex", "shared", project, [office], snap(), { b: true, c: true, d: true })).toBe("limit");
  // その作業場所の中でも、戻す操作は続けられ、足す操作は止まる。
  const there = () => mcpSnapshot("codex", otherTarget.root);
  const own = JSON.parse(localStorage.getItem(otherKey)!);
  delete own.o0;
  expect(saveMcpRules("codex", "project", otherTarget, [other], there(), own)).toBe("saved");
  expect(saveMcpRules("codex", "project", otherTarget, [other], there(), { ...own, x: true })).toBe("limit");
});

it("案を出した後に同じ会話の作業場所が変わったら、同じ場所とみなさない。カードは案ごとに作り直す", () => {
  const offer = propose({ name: "docs", use: "off", scope: "shared" }) as McpProposal;
  expect(mcpSamePlace(offer, office)).toBe(true);
  expect(mcpSamePlace(offer, { ...office, workspace: "D:/other" })).toBe(false);
  expect(mcpSamePlace(offer, { ...office, folderVisit: (office.folderVisit ?? "") + "-next" })).toBe(false);
  expect(mcpSamePlace(offer, { ...office, workspace: null })).toBe(false);
  const again = propose({ name: "docs", use: "off", scope: "shared" }) as McpProposal;
  expect(mcpOfferKey(again)).not.toBe(mcpOfferKey(offer));
  expect(mcpOfferKey(offer)).toBe(mcpOfferKey(offer));
});

it("組み込みの名前（valueOf など）のサーバーでも、共通に足すときはほかのフォルダの上限を確かめる", () => {
  const other = buildOffice({ template: OFFICE_TEMPLATES[0], name: "Other", workspace: "D:/other", now: 2 });
  const otherTarget = projectTarget(other)!;
  const full = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ["o" + i, true]));
  expect(saveMcpRules("codex", "project", otherTarget, [other], mcpSnapshot("codex", otherTarget.root), full)).toBe("saved");
  for (const name of ["valueOf", "toString", "hasOwnProperty"]) {
    const view = mcpView(office, "codex", [name])!;
    const offer = mcpProposal(office, view, { name, use: "off", scope: "shared" }) as McpProposal;
    expect(offer).toMatchObject({ shared: "cli", from: "cli" });
    expect(saveMcpProposal(offer, [office])).toBe("limit");
  }
  expect(mcpList(office, "codex")).toEqual([]);
});
