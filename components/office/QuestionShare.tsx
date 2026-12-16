import { useState, useSyncExternalStore } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import { loadOffices } from "@/lib/office/store";
import { currentShare, destination, shareQuestion, stopShare, takeAnswer, watchShare } from "@/lib/office/question-share";
import type { BossMessage, Office } from "@/lib/office/types";

export function IncomingQuestion({ office, disabled, insert }: {
  office: Office; disabled: boolean; insert: (text: string) => void;
}) {
  const { t } = useOfficeT();
  const share = useSyncExternalStore(watchShare, currentShare, () => null);
  if (!share || share.target !== office.id || share.answer) return null;
  return <div className="mb-2 flex flex-wrap gap-3 text-sm">
    <button type="button" className="underline disabled:opacity-50" disabled={disabled}
      onClick={() => insert(t("questionShare.prompt"))}>{t("questionShare.prompt")}</button>
    <button type="button" className="underline" onClick={() => stopShare(share.id)}>{t("questionShare.cancel")}</button>
  </div>;
}

export function QuestionShare({ office, question, disabled, insert }: {
  office: Office; question: BossMessage; disabled: boolean; insert: (text: string) => void;
}) {
  const { t } = useOfficeT();
  const share = useSyncExternalStore(watchShare, currentShare, () => null);
  const [options, setOptions] = useState<Office[]>([]);
  const [selected, setSelected] = useState("");
  const [failed, setFailed] = useState(false);
  const mine = share?.source === office.id && share.question.id === question.id;
  const target = options.find((o) => o.id === selected);
  return <details className="mt-2 text-sm" onToggle={(e) => {
    if (e.currentTarget.open) {
      setOptions(loadOffices().filter((o) => o.id !== office.id && destination(o)));
      setSelected("");
      setFailed(false);
    }
  }}>
    <summary className="cursor-pointer">{t(share?.answer && mine ? "questionShare.draft" : "questionShare.ask")}</summary>
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {share ? <>
        {!mine ? <p>{t("questionShare.busy")}</p> : <>
          <strong className="break-all">{share.label}</strong>
          {share.answer ? <>
            <p className="w-full whitespace-pre-wrap break-words">{share.answer}</p>
            <button type="button" className="underline disabled:opacity-50" disabled={disabled} onClick={() => {
              const answer = takeAnswer(share.id);
              if (answer) insert(answer); else setFailed(true);
            }}>{t("questionShare.use")}</button>
          </> : <p>{t("questionShare.help")}</p>}
        </>}
        <button type="button" className="underline" onClick={() => stopShare(share.id)}>{t("questionShare.cancel")}</button>
      </> : options.length ? <>
        <select className="max-w-full rounded bg-inherit" aria-label={t("questionShare.choose")} value={selected}
          onChange={(e) => setSelected(e.target.value)}>
          <option value="">{t("questionShare.choose")}</option>
          {options.map((o, i) => <option key={o.id} value={o.id}>{i + 1}. {destination(o)?.label} · {o.id}</option>)}
        </select>
        <button type="button" className="underline disabled:opacity-50" disabled={!target}
          onClick={() => target && setFailed(!shareQuestion(office, question, target))}>{t("questionShare.share")}</button>
      </> : <p>{t("questionShare.none")}</p>}
      {failed && <p role="alert">{t("questionShare.changed")}</p>}
    </div>
  </details>;
}
