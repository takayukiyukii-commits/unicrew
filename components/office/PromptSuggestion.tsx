"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { useOfficeT } from "@/lib/office/i18n";
import { dismissSuggestion, offeredSuggestion } from "@/lib/office/prompt-suggestion";
import type { BossMessage, Office, OfficeRun } from "@/lib/office/types";

export function PromptSuggestion({office,run,insert}:{
  office:Office;run:OfficeRun;insert:(value:string)=>boolean;
}) {
  const {t}=useOfficeT();
  const [dismissed,dismiss]=useState<BossMessage>();
  const offer=offeredSuggestion(office,run);
  if(!offer || offer.reply===dismissed)return null;
  const hide=()=>{dismissSuggestion(offer.reply);dismiss(offer.reply);};
  return <div data-follow-suggestion className="mb-2 flex min-w-0 items-start gap-1 text-xs">
    <button type="button" className="min-w-0 flex-1 rounded-lg border border-current/20 px-2.5 py-1.5 text-left hover:bg-current/5"
      onClick={()=>{if(insert(offer.value))hide();}}>
      <span className="block font-semibold">{t("nextSuggestion.use")}</span>
      <bdi className="block [overflow-wrap:anywhere]">{offer.value}</bdi>
    </button>
    <button type="button" className="rounded-lg p-2 hover:bg-current/5" onClick={hide} aria-label={t("nextSuggestion.skip")}>
      <X className="h-4 w-4" aria-hidden />
    </button>
  </div>;
}
