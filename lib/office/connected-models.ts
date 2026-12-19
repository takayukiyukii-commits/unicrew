import { agentConnectedModels, agentNamedModels } from "../tauri";
import { connectedClaude, isModelProvider, namedModel, namedProvider, readCatalog, type ModelRow } from "./model-options";

// CLI が空のセッションを作る場合があるため、画面または操作の確認を受けたときだけ問い合わせる。
export async function connectedRows(provider: string, workspace: string, place?: string, profile?:string): Promise<ModelRow[]> {
  if (isModelProvider(provider)) {
    const catalog = readCatalog(provider, await (profile === undefined ? agentConnectedModels(provider, place) : agentConnectedModels(provider,place,profile)));
    if (!catalog || catalog.models.length > 256) throw new Error("FAILED");
    return catalog.models.filter((row) => provider !== "claude" || connectedClaude(row.id));
  }
  if ((profile !== undefined && provider !== "antigravity") || !namedProvider(provider)) throw new Error("FAILED");
  const raw = await agentNamedModels(provider, workspace, ...(profile===undefined ? [] : [profile]));
  if (!Array.isArray(raw) || raw.length > 256) throw new Error("FAILED");
  const ids: ModelRow[] = [];
  for (const id of new Set(raw)) {
    if (typeof id !== "string" || !id) continue;
    const model = provider + ":" + id;
    if (namedModel(model)) ids.push({ id:model, efforts:[] });
  }
  return ids;
}
