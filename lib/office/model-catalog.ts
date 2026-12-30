import { agentModelCatalog } from "../tauri";
import { modelTitle, readCatalog, type ExtraModel, type ModelCatalog, type ModelProvider } from "./model-options";
import { catalogRound, keepCatalog } from "./wsl-catalog";

// 開いたときに調べる。同時に同じ一覧を開いた場合は CLI の問い合わせをまとめる。
const reading = new Map<string, Promise<ModelCatalog | null>>();
export function loadModelCatalog(provider: ModelProvider, requested?: ExtraModel, place?: string, profile?:string) {
  const round = place === undefined ? 0 : catalogRound();
  const key = JSON.stringify([provider, requested, place, round, profile]);
  const pending = reading.get(key);
  if (pending) return pending;
  const model = requested ? modelTitle(requested) : undefined;
  const next = (profile === undefined ? agentModelCatalog(provider,model,place) : agentModelCatalog(provider,model,place,profile))
    .then((raw) => {
      const catalog = readCatalog(provider, raw, requested);
      if (place !== undefined && catalog) keepCatalog(place, catalog, round);
      return catalog;
    })
    .catch((error) => { console.warn("CLI のモデル一覧を確認できませんでした", error); return null; })
    .finally(() => reading.delete(key));
  reading.set(key, next);
  return next;
}
