import { probeForChat } from "../../provider-probe";
import { isSetUp, type ProviderState } from "../../provider-registry";
import type { Agent, AgentOffer, FileRule, Why } from "../../remote/desk/contract";
import { SELECTABLE_PROVIDERS, type Provider } from "../../types";
import { agentTitle, knownAgent } from "../agents";
import { savedCodexPlace } from "../codex-place";
import { leadOf } from "../engine";
import { loadModelCatalog } from "../model-catalog";
import { copyModelChoice, isModelChoice, isModelProvider, modelRows, modelTitle, namedProvider, staffChoice,
  type ChatModel, type ModelCatalog, type ModelChoice, type ModelProvider, type ModelRow } from "../model-options";
import { initialList, parseModelList, pickerModels, readModelList } from "../model-preferences";
import { initialAgent, startDefaults, startSnapshot, type StartAgent } from "../new-chat";
import type { Office, Staff } from "../types";
import { keptCatalog } from "../wsl-catalog";
import { PAPER_BYTES, PAPER_COUNT } from "./papers";
import type { DeskSource } from "./source";

/** 確かめ直すまでの時間。端末が見ているあいだだけ確かめる。 */
const FRESH_MS = 10 * 60_000;
const states = new Map<Provider, ProviderState>();
const catalogs = new Map<ModelProvider, ModelCatalog | null>();
let checkedAt = -Infinity;
let checking = false;

async function readRows(provider: ModelProvider) {
  // 止まっている WSL を、端末が見ただけで起こさない
  if (provider === "codex" && savedCodexPlace() !== undefined) return;
  const extra = provider === "claude" ? parseModelList(provider, readModelList(provider))?.extra : undefined;
  const catalog = await loadModelCatalog(provider, extra);
  if (catalog || !catalogs.has(provider)) catalogs.set(provider, catalog);
}

/** この PC で使える AI を確かめる。1つずつ調べて、PC の作業を重くしない。 */
export function checkAgents(now = Date.now()) {
  if (checking || now - checkedAt < FRESH_MS) return;
  checking = true;
  void (async () => {
    try {
      for (const provider of SELECTABLE_PROVIDERS) {
        const state = await probeForChat(provider).catch(() => "unknown" as const);
        // 今回だけ調べられなかった AI は、前に分かった結果を残す
        if (state !== "unknown" || !states.has(provider)) states.set(provider, state);
        if (isModelProvider(provider) && isSetUp(state)) await readRows(provider);
      }
    } finally {
      checkedAt = Date.now();
      checking = false;
    }
  })();
}

const standard = (provider: Provider, model: ChatModel) => model === "codex-default" || model === "live:default" || model === `${provider}:`;

function rowsOf(provider: Provider, current?: ChatModel): ModelRow[] {
  const prefs = parseModelList(provider, readModelList(provider)) ?? initialList();
  if (isModelProvider(provider)) {
    const place = provider === "codex" ? savedCodexPlace() : undefined;
    return pickerModels(modelRows(provider, place === undefined ? catalogs.get(provider) : keptCatalog(place)), prefs, current);
  }
  if (!namedProvider(provider)) return [];
  // 一覧を取り寄せると、接続先に空の会話ができる AI がある。本人が PC で選んだことのある名前だけを出す
  const names = new Set([...prefs.favorites, ...prefs.order, ...(current ? [current] : [])]);
  return pickerModels([...names].map((id) => ({ id, efforts: [] })), prefs, current);
}

/** 端末から資料を付けられる AI か。会話のフォルダの外を読めると分かっている AI だけ（WSL の Codex からは、この PC の置き場が見えない）。 */
export const paperRule = (provider: Provider): FileRule | null =>
  provider === "claude" || (provider === "codex" && savedCodexPlace() === undefined) ? { count: PAPER_COUNT, bytes: PAPER_BYTES } : null;

/** 端末で選べる AI とモデル。PC の選ぶ画面と同じ順で、隠したモデルは出さない。office は、いまの AI を必ず残す会話。 */
export function agentOffers(source: DeskSource): AgentOffer[] {
  const leads = [source.open()].flatMap((office) => office && leadOf(office) || []);
  return SELECTABLE_PROVIDERS.flatMap((provider): AgentOffer[] => {
    const state = states.get(provider), lead = leads.find((staff) => staff.provider === provider);
    if (!lead && !(state && isSetUp(state))) return [];
    const models = rowsOf(provider, lead && staffChoice(lead)?.model).filter(({ id }) => !standard(provider, id))
      .map(({ id, efforts }) => ({ id, name: modelTitle(id), ...(efforts.length ? { efforts } : {}) }));
    return [{ provider, name: agentTitle(provider), ready: state === "ready" ? true : null, models, files: paperRule(provider) }];
  });
}

export const choiceOf = (staff: Staff): StartAgent => {
  const choice = staffChoice(staff);
  return { provider: staff.provider, ...(choice ? { choice: copyModelChoice(choice) } : {}) };
};
/** 端末に見せる選び方。model が無ければ、その AI の標準。 */
export function agentOf({ provider, choice }: StartAgent): Agent {
  return choice && !standard(provider, choice.model)
    ? { provider, model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}) } : { provider };
}

/** 新しい会話で最初に選ばれている AI。設定で決めていなければ、PC で開いている会話と同じ AI。 */
export function defaultAgent(source: DeskSource, root: string | null): StartAgent {
  const snapshot = startSnapshot(root);
  const chosen = startDefaults(snapshot.project)?.agent ?? startDefaults(snapshot.shared)?.agent;
  if (chosen) return chosen;
  const open = source.open(), lead = open && leadOf(open);
  return lead && knownAgent(lead.provider) ? choiceOf(lead) : initialAgent("claude");
}

/** 端末で選んだ AI を、いま出している候補と照らして、会話に入れる形にする。now は、いまの選び方。 */
export function pickAgent(source: DeskSource, agent: Agent | undefined, now: StartAgent): StartAgent | Why {
  if (agent !== undefined && (!agent || !knownAgent(agent.provider) || agent.account !== undefined)) return "bad";
  const provider = agent && knownAgent(agent.provider) ? agent.provider : now.provider, state = states.get(provider);
  if (state && state !== "unknown" && !isSetUp(state)) {
    // PC でサインインし直したあとの一通を、古い結果で断り続けない
    checkedAt = -Infinity;
    return "not_ready";
  }
  const shown = agentOf(now);
  // 端末に出していない設定（文脈の長さなど）も、選び直していなければ保つ
  if (!agent || (agent.provider === shown.provider && agent.model === shown.model && agent.effort === shown.effort)) return now;
  const offer = agentOffers(source).find((item) => item.provider === provider);
  if (!offer) return "not_ready";
  if (agent.model === undefined) return agent.effort === undefined ? initialAgent(provider) : "bad";
  const row = offer.models.find((model) => model.id === agent.model);
  const choice = { model: agent.model, ...(agent.effort === undefined ? {} : { effort: agent.effort }) } as ModelChoice;
  if (!row || (agent.effort !== undefined && !row.efforts?.includes(agent.effort)) || !isModelChoice(choice, provider)) return "changed";
  return { provider, choice };
}

/**
 * 自動の分担に入れる2人。ログイン済みと確かめられて、この PC の会話で使ったことのある、ほかの AI を先に。
 * 足りなければ取りまとめ役と同じ AI にする（使ったことのない会社の AI へ、本人の文を黙って渡さない）。
 */
export function teamAgents(source: DeskSource, lead: StartAgent): StartAgent[] {
  const used = new Set(source.list().flatMap((office: Office) => office.staff.map((staff) => staff.provider)));
  const others = SELECTABLE_PROVIDERS.filter((provider) => provider !== lead.provider && used.has(provider) && states.get(provider) === "ready" &&
    (provider !== "codex" || savedCodexPlace() === undefined));
  return [...others.map(initialAgent), lead, lead].slice(0, 2);
}
