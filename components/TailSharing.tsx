"use client";

import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { connectionError, readTailAddress } from "@/lib/office/owner-link";

interface Props {
  busy:boolean;
  // undefined は通常の共有。空文字は Tailscale を選択済みで、名前は未確認。
  name?:string;
  change:(value?:string)=>void;
}

export function TailSharing({busy,name,change}:Props){
  const {t}=useTranslation();
  const [checking,setChecking]=useState(false);
  const [error,setError]=useState("");
  async function inspect(){
    setChecking(true);
    setError("");
    change("");
    try{change(await readTailAddress())}
    catch(e){setError(connectionError(e))}
    finally{setChecking(false)}
  }
  return <div className="space-y-2">
    <label className="flex items-start gap-2">
      <input data-tail-toggle="" type="checkbox" checked={name!==undefined} disabled={checking||busy}
        onChange={e=>{setError("");change(e.target.checked?"":undefined)}}/>
      {t("devices.tailChoice")}
    </label>
    {name!==undefined&&<div className="space-y-2 rounded-xl border border-[var(--color-border)] p-3">
      <p>{t("devices.tailExplain")}</p>
      <button className="min-h-9 rounded-lg border border-[var(--color-border)] px-3 text-xs font-medium disabled:opacity-50"
        type="button" data-tail-check="" disabled={checking||busy} onClick={()=>void inspect()}>
        {t(checking?"devices.working":"devices.tailFind")}
      </button>
      {error&&<p data-tail-error="" role="alert">{error}</p>}
      {name&&<div data-tail-disclosure="" className="space-y-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-[var(--color-text)]">
        <p>{t("devices.tailPrivacy")}</p>
        <strong dir="ltr" className="block break-all">{name}</strong>
      </div>}
    </div>}
  </div>;
}
