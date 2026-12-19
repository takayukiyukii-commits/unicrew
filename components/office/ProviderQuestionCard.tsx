"use client";

import { useState } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import { canAnswerProvider, type ProviderPick, type ProviderQuestion } from "@/lib/office/provider-question";
import { shareable } from "@/lib/office/shareable";
import { SteadyButton } from "./Steady";

type Props = {
  name: string;
  questions: ProviderQuestion[];
  onAnswer: (picks: ProviderPick[] | null) => void;
  stopping: boolean;
  onStop: () => void;
};

// 回答は画面内でだけ保持。数字キーで選んでも「回答を送る」までは送らない。
export function ProviderQuestionCard({name, questions, onAnswer, stopping, onStop}: Props) {
  const {t}=useOfficeT();
  const [picks,setPicks]=useState<ProviderPick[]>(()=>questions.map(()=>({selected:[]})));
  function change(i:number, fn:(before:ProviderPick)=>ProviderPick) {
    setPicks(old=>old.map((v,j)=>j===i?fn(v):v));
  }
  function toggle(i:number,n:number) {
    change(i,old=>{
      if (!questions[i].multiple) return {selected:[n]};
      const selected=old.selected.includes(n)?old.selected.filter(x=>x!==n):[...old.selected,n];
      return {...old,selected};
    });
  }
  const title=t("providerQuestion.title",{name});
  return <div className="crew-decision" data-decision="question" role="group" aria-label={title}>
    <div className="text-[13px] font-bold">{title}</div>
    <div className="unipilot-scroll mt-1 max-h-[min(38vh,24rem)] space-y-3 overflow-y-auto break-words text-[13px]">
      {questions.map(({header,question,options,multiple,write,min,max},i)=>{
        const answer=picks[i];
        return <fieldset key={i} className="min-w-0" onKeyDown={e=>{
          if (e.target instanceof HTMLButtonElement && !e.altKey && !e.metaKey && !e.ctrlKey &&
              !e.shiftKey && !e.repeat && /^[1-9]$/.test(e.key) && Number(e.key)<=options.length) {
            e.preventDefault(); e.stopPropagation();
            toggle(i,Number(e.key)-1);
          }
        }}>
          <legend className="mb-1 w-full whitespace-pre-wrap font-medium">
            {header && <span className="me-2 text-xs font-bold">{header}</span>}{question}
            {multiple && <span className="ms-2 text-xs">{min && max ? t("providerQuestion.range",{min,max}) : t("providerQuestion.multiple")}</span>}
          </legend>
          {options.map(({label,description,preview},j)=>{
            const active=answer.selected.includes(j);
            return <button key={j} type="button" aria-pressed={active} data-option={j+1}
              className={"mb-1 block w-full whitespace-pre-wrap rounded-md border px-2 py-1.5 text-start "+
                (active?"border-sky-500 bg-sky-500/10 font-bold":"border-current/20 hover:bg-sky-500/5")}
              onClick={()=>toggle(i,j)}>
              <span className="me-1 text-xs">{j+1}.</span>{label}
              {description && <span className="block text-xs font-normal">{description}</span>}
              {preview && <span className="mt-1 block border-s-2 ps-2 font-mono text-xs font-normal">{preview}</span>}
            </button>;
          })}
          {write && <label className="mt-1 block text-xs">{t("providerQuestion.other")}
            <textarea className="mt-1 block w-full rounded-md border border-current/25 bg-transparent p-2"
              rows={1} maxLength={800} value={answer.text??""} autoComplete="off" spellCheck={false}
              onChange={e=>{
                const text=e.currentTarget.value;
                change(i,old=>({selected:multiple||!text?old.selected:[],...(text?{text}:{})}));
              }}/>
            {answer.text && !shareable(answer.text,800) && <span role="alert">{t("providerQuestion.invalid")}</span>}
          </label>}
        </fieldset>;
      })}
    </div>
    <p className="mt-1 text-xs">{t("providerQuestion.hint")} {questions.some(q=>q.options.length>1) && t("providerQuestion.keys")}</p>
    <div className="mt-2 flex flex-wrap gap-2">
      <SteadyButton disabled={stopping||!canAnswerProvider(questions,picks)} onPress={()=>onAnswer(picks)}
        className="crew-decision-primary">{t("providerQuestion.send")}</SteadyButton>
      <button type="button" className="crew-decision-secondary" disabled={stopping} onClick={()=>onAnswer(null)}>
        {t("providerQuestion.skip")}
      </button>
      <button type="button" data-stop-job="" className="crew-decision-secondary" disabled={stopping} onClick={onStop}>
        {t("perm.stop")}
      </button>
    </div>
  </div>;
}
