"use client";

import { agentTitle, knownAgent } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import { categoryLabel, CATEGORY_ORDER, PROVIDER_CATEGORY } from "@/lib/providerCategories";
import { SELECTABLE_PROVIDERS, type Provider } from "@/lib/types";
import { AgentIcon } from "./AgentIcon";

export function ProviderSelect({ value, onChange, label }: { value: Provider; onChange: (p: Provider) => void; label?: string }) {
  const { t, locale } = useOfficeT();
  return (
    <span className="flex min-w-0 items-center gap-1"><AgentIcon provider={value} size={18} />
    <select aria-label={label} value={knownAgent(value) ? value : ""} onChange={(e) => { if (knownAgent(e.target.value)) onChange(e.target.value); }} className="w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[13px] text-[var(--color-text)] focus-visible:outline">
      {!knownAgent(value) && <option value="" disabled>{t("staff.unset")}</option>}
      {CATEGORY_ORDER.slice()
        .sort((a, b) => (a === "claude_family" ? -1 : b === "claude_family" ? 1 : 0))
        .map((cat) => (
          <optgroup key={cat} label={categoryLabel(cat, locale)}>
            {SELECTABLE_PROVIDERS
              .filter((p) => PROVIDER_CATEGORY[p] === cat)
              .map((p) => (
                <option key={p} value={p}>
                  {agentTitle(p)}
                </option>
              ))}
          </optgroup>
        ))}
    </select>
    </span>
  );
}
