"use client";

import { useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { priceFields, priceTargets, updateRate, type PriceField, type PriceTarget } from "@/lib/office/pricing";
import { usePrices } from "@/lib/office/use-prices";

export const priceLabels: Record<PriceTarget, string> = {
  "claude.opus": "Claude Opus", "claude.sonnet": "Claude Sonnet", "claude.haiku": "Claude Haiku", codex: "Codex", cursor: "Cursor",
  gemini: "Gemini", qwen: "Qwen",
};

function RateInput({ target, field, value }: { target: PriceTarget; field: PriceField; value?: number }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const original = useRef<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"invalid" | "storage" | "changed" | null>(null);
  async function save() {
    if (draft === null || busy) return;
    setBusy(true);
    try {
      const result = await updateRate(target, field, original.current, draft);
      setError(result === "saved" ? null : result);
      if (result === "invalid") return;
      setDraft(null);
    } catch {
      setError("storage");
    } finally { setBusy(false); }
  }
  return (
    <label className="flex min-w-0 flex-col gap-1">
      {t("price." + field)}
      <input aria-label={t("price." + field)} inputMode="decimal" type="text" className="min-w-0 rounded-md border px-2 py-1.5 aria-invalid:border-red-600"
        disabled={busy} aria-invalid={error === "storage" || error === "invalid"} maxLength={18} placeholder={t("price.blank")}
        value={draft ?? value ?? ""} onChange={(e) => {
          if (draft === null) original.current = value;
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === "Escape" && draft !== null) {
            e.preventDefault(); e.stopPropagation(); setDraft(null); setError(null);
          }
        }}
        onBlur={() => void save()} />
      {error && <span role="alert" className="text-red-700">
        {error !== "changed" && <span>{t("price.unsaved")}</span>} {t("price." + error)}
      </span>}
    </label>
  );
}

export function PriceSettings() {
  const { t } = useTranslation();
  const [target, setTarget] = useState<PriceTarget>("claude.sonnet");
  const prices = usePrices();
  return (
    <section className="space-y-3 rounded-xl border border-[var(--color-border)] p-4 text-[13px]">
      <h4 className="font-semibold">{t("settingsNav.usage")}</h4>
      <p>{t("price.explain")}</p>
      <label className="flex flex-wrap items-center gap-2">{t("price.model")}
        <select data-testid="setting-prices" className="rounded-md border bg-[var(--color-surface)] px-2 py-1.5" value={target}
          onChange={(e) => setTarget(e.target.value as PriceTarget)}>
          {priceTargets.map((id) => <option key={id} value={id}>{priceLabels[id]}</option>)}
        </select>
      </label>
      {!prices ? <p role="alert">{t("price.storage")}</p> :
        <div className="grid gap-3 sm:grid-cols-2">
          {priceFields.filter((field) => field !== "write" || target.startsWith("claude.") || target === "cursor").map((field) =>
            <RateInput key={target + field} target={target} field={field} value={prices[target]?.[field]} />)}
        </div>}
      <p className="text-xs leading-relaxed text-[var(--color-secondary-text)]">{t("price.help")}</p>
    </section>
  );
}
