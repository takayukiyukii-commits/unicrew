"use client";

import { useOfficeT } from "@/lib/office/i18n";
import type { TokenCounts } from "@/lib/office/usage";

/** 合計だけ届いた分を入出力に振り分けない。費用だけならトークンを0と断定しない。 */
export function TokenAmounts({ counts }: { counts: TokenCounts }) {
  const { t, locale } = useOfficeT();
  return <>
    {!!(counts.input || counts.output) && <p>{t("usage.tokens", {
      input: counts.input.toLocaleString(locale), output: counts.output.toLocaleString(locale),
    })}</p>}
    {!!counts.unsplit && <p>{t("usage.unsplit", { n: counts.unsplit.toLocaleString(locale) })}</p>}
  </>;
}
