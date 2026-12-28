"use client";

import { SettingGroup, SettingTile, SettingRow } from "@/components/SettingsLayout";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { askUser } from "@/lib/ask-user";
import { forgetKey, keyState, saveKey, type KeySlot, type KeyState } from "@/lib/tauri";
import type { AppSettings } from "@/lib/types";
import {
  AUDIO, READING, SERVICES, isAudio, isReader, serviceLabel, voiceService,
  type AudioRoute, type ReadRoute, type VoiceService,
} from "@/lib/reviewed-api";

const action="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs disabled:opacity-50";
const select="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[12.5px]";
const names:Record<KeySlot,string>={openai:"OpenAI",anthropic:"Anthropic",openrouter:"OpenRouter",xai:"xAI",elevenlabs:"ElevenLabs",gemini:"Gemini"};

export function ApiRegistration({slot,disabled=false}:{slot:KeySlot;disabled?:boolean}){
  const {t}=useTranslation();
  const [state,setState]=useState<KeyState|undefined>();
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const field=useRef<HTMLInputElement>(null);
  const lock=useRef(false);
  useEffect(()=>{
    let open=true;
    keyState(slot).then(value=>{if(open)setState(value);}).catch(()=>{if(open)setNotice("settings.keyReadFailed");});
    return ()=>{open=false;};
  },[slot]);
  async function change(remove:boolean){
    const input=field.current;
    if(disabled||lock.current||!input||state===undefined)return;
    const value=remove ? "" : input.value.trim();
    if (!remove&&!value)return;
    setBusy(true);lock.current=true;setNotice("");
    try {
      if((remove||state)&&!await askUser(t(remove?"keyStore.removeConfirm":"paid.replace",{name:names[slot]}))) return;
      if(!input.isConnected||field.current!==input)return;
      if(remove) await forgetKey(slot);
      else await saveKey(slot,value);
      input.value="";
      setState(remove?null:value.startsWith("op://")?"vault":"device");
      setNotice(remove?"keyStore.removed":"settings.keySaved");
    }catch{setNotice(remove?"keyStore.removeFailed":"paid.keyFailed");}
    finally{lock.current=false;setBusy(false);}
  }
  return <details data-api-registration={slot} className="min-w-0 space-y-2 text-xs">
    <summary className="cursor-pointer"><SettingTile item="voiceKey" />{names[slot]} · {t(state===undefined?"paid.checkKey":"keyStore."+(state??"empty"))}</summary>
    <p>{t("paid.keyHelp")}</p>
    <input className={select} ref={field} type="password" maxLength={512} autoComplete="off" spellCheck={false}
      aria-label={names[slot]+" API"} disabled={disabled||busy||state===undefined} />
    <div className="flex flex-wrap gap-2">
      <button type="button" data-store-key="" className={action} disabled={disabled||busy||state===undefined}
        onClick={()=>void change(false)}>{t("paid.register")}</button>
      {state&&<button type="button" className={action} disabled={disabled||busy} onClick={()=>void change(true)}>{t("settings.openaiKey.remove")}</button>}
    </div>
    {notice&&<p role="status">{t(notice)}</p>}
  </details>;
}

export function VoiceDestinations({settings,update}:{
  settings:AppSettings;update:(patch:Partial<AppSettings>)=>boolean;
}) {
  const {t}=useTranslation();
  const chosen=voiceService(settings);
  const voices=chosen.reader?READING[chosen.reader].voices:[];
  const input = settings.voiceInput===undefined;
  const slots=new Set<KeySlot>();
  if(isAudio(chosen.input)) slots.add(SERVICES[chosen.input].slot);
  if(chosen.reader) slots.add(SERVICES[chosen.reader].slot);
  function save(value:VoiceService) {
    update({voiceServices:value.reader||value.input?value:undefined});
  }
  return <SettingGroup item="voiceServices" data-voice-services="" heading={
    <h4 data-testid="setting-voiceServices" tabIndex={-1}>{t("settingsItem.voiceServices")}</h4>}>
    <p className="text-xs leading-relaxed">{t("paid.voiceAbout")}</p>
    <SettingRow item="voiceInput">
      <span>{t("paid.dictation")}</span>
      <select data-audio-service="" className={select} disabled={!input} value={chosen.input??""}
        onChange={e=>{const value=e.target.value;save({...chosen,input:isAudio(value)||value==="runner"?value:undefined});}}>
        <option value="">{t("paid.noRemote")}</option>
        <option value="runner">RUNner → UNIHUB → OpenAI</option>
        {(Object.keys(AUDIO) as AudioRoute[]).map(key=><option key={key} value={key}>{serviceLabel(key)}</option>)}
      </select>
    </SettingRow>
    {!input&&<p className="text-xs">{t("paid.local")}</p>}
    <SettingRow item="readAloud">
      <span>{t("paid.reader")}</span>
      <select data-voice-service="" className={select} value={chosen.reader??""}
        onChange={e=>{
          const key=e.target.value;
          save({...chosen,reader:isReader(key)?key:undefined,voice:isReader(key)?READING[key].voices[0]:undefined});
        }}>
        <option value="">{t("paid.system")}</option>
        {(Object.keys(READING) as ReadRoute[]).map(key=><option key={key} value={key}>{serviceLabel(key)}</option>)}
      </select>
    </SettingRow>
    {!!voices.length&&<SettingRow item="voiceServices">
      <span>{t("paid.voice")}</span>
      <select className={select} data-voice-name="" value={chosen.voice}
        onChange={e=>save({...chosen,voice:e.target.value})}>
        {voices.map(v=><option value={v} key={v}>{v}</option>)}
      </select>
    </SettingRow>}
    {chosen.reader&&!settings.readAloud&&<p className="text-xs">{t("paid.readerOff")}</p>}
    {chosen.input==="runner"&&<p className="text-xs">{t("paid.runner")}</p>}
    {[...slots].map(slot=>slot==="openai"?<p key={slot} className="text-xs">{t("paid.openaiKey")}</p>:<ApiRegistration key={slot} slot={slot}/>)}
  </SettingGroup>;
}
