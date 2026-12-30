// 端末で選べる AI と、新しい会話に入る担当。
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProviderState } from "../../provider-registry";
import type { Office } from "../types";
import { sharedStartKey } from "../new-chat";
import { deskFixture, makeOffice } from "./desk.fixture";

const probe = vi.hoisted(() => ({ states: {} as Record<string, string>, calls: [] as string[] }));
vi.mock("../../provider-probe", () => ({ probeForChat: vi.fn(async (id: string) => {
  probe.calls.push(id);
  return probe.states[id] ?? "not_installed";
}) }));
vi.mock("../model-catalog", () => ({ loadModelCatalog: vi.fn(async (provider: string) =>
  provider === "claude" ? { version: "1", models: [{ id: "claude-opus-5-5", efforts: ["low", "high"] }] } : null) }));

const withLead = (id: string, provider: Office["staff"][number]["provider"]) => {
  const office = makeOffice(id);
  return { ...office, staff: office.staff.map((staff) => ({ ...staff, provider })) };
};
const at = Date.now();
async function checked(states: Record<string, ProviderState>, others: Office[] = []) {
  vi.resetModules();
  probe.states = states;
  probe.calls = [];
  const agents = await import("./agents");
  const box = deskFixture(others);
  agents.checkAgents(at);
  await vi.waitFor(() => expect(probe.calls).toContain("pi"));
  await new Promise((done) => setTimeout(done, 5));
  return { ...box, ...agents };
}
beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

it("この PC で使える AI だけを出し、サインインを確かめられた物だけを「使える」とする", async () => {
  const { source, agentOffers, checkAgents } = await checked({ claude: "ready", codex: "needs_login", grok: "installed", gemini: "not_installed" });
  const offers = agentOffers(source);
  expect(offers.map(({ provider, ready }) => [provider, ready])).toEqual(expect.arrayContaining([["claude", true], ["grok", null]]));
  expect(offers.map((offer) => offer.provider)).not.toEqual(expect.arrayContaining(["codex"]));
  expect(offers.map((offer) => offer.provider)).not.toEqual(expect.arrayContaining(["gemini"]));
  for (const { models } of offers) for (const model of models) expect(model.id).not.toMatch(/:$|^codex-default$|^live:default$/);
  // 端末が見ているあいだも、10分は調べ直さない
  probe.calls = [];
  checkAgents(at + 60_000);
  expect(probe.calls).toEqual([]);
  checkAgents(Date.now() + 11 * 60_000);
  expect(probe.calls).toEqual(["claude"]);
});

it("資料を付けられるのは、会話のフォルダの外を読める AI だけ。WSL の Codex には付けさせない", async () => {
  const { source, agentOffers } = await checked({ claude: "ready", codex: "ready", grok: "installed" });
  const files = () => Object.fromEntries(agentOffers(source).map((offer) => [offer.provider, !!offer.files]));
  expect(files()).toMatchObject({ claude: true, codex: true, grok: false });
  localStorage.setItem("unicrew.settings.v2", JSON.stringify({ codexWsl: "Ubuntu" }));
  expect(files()).toMatchObject({ claude: true, codex: false, grok: false });
});

it("最初の AI は、PC で決めた標準、無ければ開いている会話と同じ物", async () => {
  const { source, defaultAgent, agentOf } = await checked({ claude: "ready", codex: "ready" });
  expect(agentOf(defaultAgent(source, "D:/sample")).provider).toBe("claude");
  localStorage.setItem(sharedStartKey, JSON.stringify({ agent: { provider: "codex", choice: { model: "codex-default" } } }));
  expect(agentOf(defaultAgent(source, "D:/sample"))).toEqual({ provider: "codex" });
});

it("選んだ AI を候補と照らし、使えない物・隠した物は理由を返す", async () => {
  const { source, defaultAgent, pickAgent, agentOffers } = await checked({ claude: "ready", codex: "needs_login", grok: "installed" });
  const now = defaultAgent(source, "D:/sample");
  expect(pickAgent(source, undefined, now)).toBe(now);
  const claude = agentOffers(source).find((offer) => offer.provider === "claude")!, model = claude.models[0];
  expect(model).toMatchObject({ id: "claude-opus-5-5", efforts: ["low", "high"] });
  expect(pickAgent(source, { provider: "claude", model: model.id, effort: model.efforts![0] }, now)).toMatchObject({ provider: "claude", choice: { model: model.id, effort: model.efforts![0] } });
  expect(pickAgent(source, { provider: "grok" }, now)).toMatchObject({ provider: "grok" });
  expect(pickAgent(source, { provider: "claude", model: "no-such-model" }, now)).toBe("changed");
  expect(pickAgent(source, { provider: "claude", model: model.id, effort: "no-such" }, now)).toBe("changed");
  expect(pickAgent(source, { provider: "claude", account: "other" }, now)).toBe("bad");
  expect(pickAgent(source, { provider: "unknown" }, now)).toBe("bad");
  expect(pickAgent(source, { provider: "codex" }, now)).toBe("not_ready");
});

it("自動の分担には、使ったことがありサインイン済みの AI だけを入れる", async () => {
  const { source, defaultAgent, teamAgents } = await checked({ claude: "ready", codex: "ready", grok: "installed", antigravity: "ready" },
    [withLead("x", "codex"), withLead("g", "grok")]);
  const lead = defaultAgent(source, "D:/sample");
  // antigravity は使ったことが無い、grok はサインインを確かめられない
  expect(teamAgents(source, lead).map((agent) => agent.provider)).toEqual(["codex", "claude"]);
  const alone = await checked({ claude: "ready" });
  expect(alone.teamAgents(alone.source, lead).map((agent) => agent.provider)).toEqual(["claude", "claude"]);
});
