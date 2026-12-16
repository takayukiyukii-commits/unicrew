import type { Locale } from "../i18n";
import { unaskedNames } from "../provider-registry";
import { officeT } from "./i18n";

/** 「毎回聞く」でも許可を求めずに動く AI・動くことがある AI がいるときの説明（両方いれば2行）。いなければ空。 */
export function unaskedText(staff: readonly { provider: string }[], locale: Locale): string {
  return ([["auto.unasked", true], ["auto.unaskedSometimes", "sometimes"]] as const).flatMap(([key, kind]) => {
    const names = unaskedNames(staff, kind);
    return names.length ? [officeT(key, locale, { names: names.join(locale === "en" ? ", " : "・") })] : [];
  }).join("\n");
}
