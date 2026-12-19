"use client";

import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import type { McpProposal, McpUse } from "@/lib/office/mcp-tools";

/** AI が出した MCP の変更案（追補630）。本人が対象と前後を確かめてから保存する。 */
export function McpReview({ offer, save, cancel }: {
  offer: McpProposal;
  save: (offer: McpProposal) => string;
  cancel: () => void;
}) {
  const { t } = useOfficeT();
  const { t: tr } = useTranslation();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  // 同じ失敗が続いても読み上げ直すよう、押すたびに知らせの欄を作り直す。
  const [tries, setTries] = useState(0);
  // 読んだ後に設定が変わった案は、もう一度押しても同じ結果になるので保存を止める。
  const [stale, setStale] = useState(false);
  const label = t("mcpOffer.title");
  const plain = (use: "off" | "cli") => t(use === "off" ? "mcpOffer.off" : "mcpOffer.cli");
  const value = (use: McpUse) => use === "default" ? tr(offer.scope === "chat" ? "skillSettings.inherit" : "projectPrefs.use", { value: plain(offer.shared) }) : plain(use);
  const here = (off: boolean) => t(off ? "mcpOffer.hereOff" : "mcpOffer.hereOn");
  // 止める案は確認なしで保存できる。使わせる方向になりうる案は、作業内容が届きうることを確かめてから。
  const opening = offer.opening;
  return <section aria-label={label} className="mb-2 max-h-[32dvh] overflow-y-auto rounded-xl bg-[var(--crew-compose)] p-3 text-sm [overflow-wrap:anywhere]">
    <strong>{label}</strong>
    <dl className="my-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
      <dt>{t("mcpOffer.agent")}</dt><dd>{agentTitle(offer.provider)}</dd>
      <dt>{t("mcpOffer.server")}</dt><dd><bdi className="font-medium">{offer.name}</bdi></dd>
      <dt>{t("mcpOffer.scope")}</dt>
      <dd>{offer.scope === "chat" ? tr("skillSettings.chat") : offer.scope === "project" && offer.target ? <bdi>{offer.target.root}</bdi> : tr("skillSettings.shared")}</dd>
      <dt>{t("mcpOffer.change")}</dt><dd><span>{value(offer.from)}</span> → <strong>{value(offer.use)}</strong></dd>
      <dt>{t("mcpOffer.here")}</dt><dd><span>{here(offer.offNow)}</span> → <strong>{here(offer.offAfter)}</strong></dd>
    </dl>
    {offer.scope === "shared" && <p className="my-1 text-xs">{t("mcpOffer.sharedNote")}</p>}
    <p className="my-1 text-xs">{t("mcpOffer.note")}</p>
    {opening && !stale && <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
      <span>{t("mcpOffer.confirm", { server: offer.name, agent: agentTitle(offer.provider) })}</span>
    </label>}
    {error && <p key={tries} role="alert">{error}</p>}
    <div className="mt-2 flex flex-wrap gap-3">
      <button type="button" className="font-semibold underline disabled:opacity-50" disabled={stale || (opening && !confirmed)}
        onClick={() => {
          const result = save(offer);
          if (result === "saved") return;
          setConfirmed(false);
          setTries((n) => n + 1);
          if (result === "failed") return setError(tr("projectPrefs.failed"));
          if (result === "limit") return setError(t(offer.scope === "shared" ? "mcpOffer.limitShared" : "mcpOffer.limit"));
          setStale(true);
          setError(t("mcpOffer.stale"));
        }}>{t("mcpOffer.save")}</button>
      <button type="button" className="underline" onClick={cancel}>{t("mcpOffer.cancel")}</button>
    </div>
  </section>;
}
