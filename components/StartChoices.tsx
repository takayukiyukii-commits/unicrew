"use client";

import { useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { isSetUp, isUsable, providerInfo, type ProviderAssessment } from "@/lib/provider-registry";
import { CATEGORY_COLORS, categoryLabel, type ProviderCategory } from "@/lib/providerCategories";
import type { Provider } from "@/lib/types";
import { agentTitle } from "@/lib/office/agents";

/** 準備したい種類と、最初の会話に使うAIを分ける。導入済みだけのAIを接続済みに数えない。 */
export function StartChoices({ list, choose, prepare, free }: {
  list: ProviderAssessment[] | null;
  choose?: (provider: Provider) => void;
  prepare: (category: ProviderCategory) => void;
  free?: () => void;
}) {
  const { t, locale } = useTranslation();
  const [selected, setSelected] = useState<Provider>();
  const found = list?.filter((item) => isSetUp(item.state))
    .sort((a,b) => Number(isUsable(b.state)) - Number(isUsable(a.state))) ?? [];
  const current = found.find((item) => item.id === selected) ?? (!selected ? found[0] : undefined);
  return <div className="mb-4 space-y-4" data-start-choices="">
    {free && <button type="button" data-start-free="" onClick={free}
      className="w-full rounded-xl bg-[var(--color-accent)] px-4 py-3.5 text-sm font-semibold text-white hover:opacity-90">
      {t("officeDelivery.freeSetup")}
    </button>}
    {choose && !!found.length && <div className="space-y-2">
      <label className="block text-[13px] font-medium">
        {t("walkthrough.firstAgent")}
        <select data-start-ready="" className="mt-1 block w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] p-2.5"
          value={current?.id ?? ""} onChange={(e) => setSelected(found.find((item) => item.id === e.target.value)?.id)}>
          {!current && <option value="" disabled>{t("walkthrough.chooseAgain")}</option>}
          {found.map((item) => <option key={item.id} value={item.id}>
            {agentTitle(item.id,providerInfo(item.id).name)} · {t("providerOverview.state."+item.state)}
          </option>)}
        </select>
      </label>
      {current?.state === "installed" && <p className="text-xs">{t("walkthrough.onlyInstalled")}</p>}
      <button type="button" data-start-with="" disabled={!current} onClick={() => current && choose(current.id)}
        className="flex w-full items-center justify-center gap-2 rounded-lg border border-[var(--color-border)] px-3 py-2.5 text-[13px] font-semibold hover:bg-[var(--color-surface)] disabled:opacity-50">
        {t("walkthrough.useFirst")}<ArrowRight size={15} aria-hidden />
      </button>
    </div>}
    <div>
      <p className="mb-2 text-[13px] font-semibold">{t("walkthrough.connectGroup")}</p>
      <div className="grid grid-cols-2 gap-2">
        {(["claude_family","openai_family","google_family","open_local"] as const).map((id) => {
          const name = id === "openai_family" ? "Codex" : id === "google_family" ? "Gemini" : categoryLabel(id,locale);
          const provider = id === "claude_family" ? "claude" : id === "openai_family" ? "codex" : id === "google_family" ? "gemini" : null;
          return <button key={id} type="button" data-prepare-kind={id} onClick={() => prepare(id)}
            className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--color-border)] px-3 py-2.5 text-start text-[13px] font-medium hover:bg-[var(--color-surface)]">
            <span aria-hidden className="h-2 w-2 rounded-full" style={{background:CATEGORY_COLORS[id]}} />
            {name}
            {found.some((item) => item.id === provider && isUsable(item.state)) &&
              <Check size={14} aria-label={t("providerOverview.state.ready")} />}
          </button>;
        })}
      </div>
    </div>
  </div>;
}
