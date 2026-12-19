"use client";

import { useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { askUser } from "@/lib/ask-user";
import { askBefore, prompts, type Confirmation } from "@/lib/office/close-confirm";
import type { AppSettings } from "@/lib/types";

export function CloseConfirm({settings,change}:{
  settings:AppSettings; change:(key:Confirmation,value:boolean|undefined)=>void;
}) {
  const {t}=useTranslation();
  const [waiting,setWaiting]=useState(false);
  const root=useRef<HTMLFieldSetElement>(null);
  async function apply(key:Confirmation, enabled:boolean) {
    if (waiting) return;
    if (!enabled && prompts[key]) {
      const before=root.current;
      setWaiting(true);
      try {
        if (!await askUser(t(key==="confirmThreadDelete" ? "check.skipDelete" : "check.skipTerminal")) ||
            !before?.isConnected || root.current!==before) return;
      } finally { setWaiting(false); }
    }
    change(key,enabled===prompts[key]?undefined:enabled);
  }
  return <fieldset ref={root} className="space-y-1" disabled={waiting}>
    <legend className="font-medium">{t("check.before")}</legend>
    {(Object.keys(prompts) as Confirmation[]).map(key=>
      <label key={key} className="flex items-start gap-2 py-1">
        <input className="mt-1" type="checkbox" role="switch" data-testid={"setting-"+key} checked={askBefore(settings,key)}
          onChange={e=>void apply(key,e.target.checked)} />
        {t(`settingsItem.${key}`)}
      </label>)}
    <p className="text-xs text-[var(--color-muted)]">{t("check.protected")}</p>
  </fieldset>;
}
