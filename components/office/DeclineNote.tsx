"use client";

import { useState } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import { shareable } from "@/lib/office/shareable";
import { SteadyButton } from "./Steady";

type Props = {
  disabled: boolean;
  available: boolean;
  name: string;
  onStop: () => void;
  onDecision: (allow: boolean, note?: string) => void;
};

/** 理由を書く間は「許可する」を外す。閉じた文・別の操作への返信は持ち越さない。 */
export function DeclineNote({ disabled, available, name, onStop, onDecision }: Props) {
  const { t } = useOfficeT();
  const [text, setText] = useState<string | null>(null);
  const editing = text !== null && available;
  const good = shareable(text, 2000);
  return <div className="mt-2 flex flex-wrap gap-2">
    {editing ? <>
      <label className="block w-full text-xs">
        {t("perm.explain", {name})}
        <textarea value={text} data-decline-note="" rows={2} maxLength={2000} disabled={disabled}
          className="mt-1 block w-full rounded border bg-white p-2 text-sm text-slate-900"
          onKeyDown={e => e.stopPropagation()} onChange={e => setText(e.target.value)} />
      </label>
      {text.trim() && !good && <p className="w-full text-xs" role="alert">{t("perm.check")}</p>}
      <SteadyButton disabled={disabled || !good} className="crew-decision-primary"
        onPress={() => onDecision(false, text.trim())}>{t("perm.sendInstead")}</SteadyButton>
      <button type="button" className="crew-decision-secondary" onClick={() => setText(null)}>{t("setup.cancel")}</button>
    </> : <>
      <SteadyButton disabled={disabled} onPress={() => onDecision(true)} className="crew-decision-primary">{t("perm.allow")}</SteadyButton>
      <button type="button" disabled={disabled} onClick={() => onDecision(false)} className="crew-decision-secondary">{t("perm.deny")}</button>
      {available && <button type="button" disabled={disabled} onClick={() => setText("")}
        className="crew-decision-secondary">{t("perm.instead")}</button>}
    </>}
    <button type="button" data-stop-job="" disabled={disabled} onClick={onStop} className="crew-decision-secondary">
      {t("perm.stop")}
    </button>
  </div>;
}
