import type { Language } from "@/lib/site-inspection";

export function stamp(time: number, language: Language) {
  return new Date(time).toLocaleString(language === "ja" ? "ja-JP" : "en-US", {
    dateStyle: "medium", timeStyle: "medium",
  });
}
