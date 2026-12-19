// 画面で明示した内容だけを渡す。接続先と利用できる組み合わせは本体も別に検査する。
import { isTauri, type KeySlot } from "./tauri";
import type { AppSettings } from "./types";

export const AUDIO = {
  openaiAudio: { to:"OpenAI", model:"gpt-transcribe", slot:"openai" },
  grokAudio: { to:"xAI", model:"grok-voice-transcribe-2.0", slot:"xai" },
  scribe: { to:"ElevenLabs", model:"scribe_v2", slot:"elevenlabs" },
  routerScribe: { to:"OpenRouter → ElevenLabs", model:"elevenlabs/scribe-v2", slot:"openrouter" },
  routerWhisper: { to:"OpenRouter → Groq", model:"openai/whisper-large-v3-turbo", slot:"openrouter" },
} as const;
export const READING = {
  elevenVoice: { to:"ElevenLabs", model:"eleven_multilingual_v2", slot:"elevenlabs", voices:["george"] },
  routerVoice: { to:"OpenRouter → ElevenLabs", model:"elevenlabs/eleven-v3", slot:"openrouter", voices:["george","sarah"] },
  grokVoice: { to:"xAI", model:"Grok TTS", slot:"xai", voices:["eve","luna"] },
} as const;
export const WRITING = {
  openaiText: { to:"OpenAI", model:"gpt-5.4-nano-2026-03-17", slot:"openai" },
  claudeText: { to:"Anthropic", model:"claude-haiku-5-5", slot:"anthropic" },
} as const;

export type AudioRoute = keyof typeof AUDIO;
export type ReadRoute = keyof typeof READING;
export type WriterRoute = keyof typeof WRITING;
export type Route = AudioRoute | ReadRoute | WriterRoute;
export type VoiceService = { input?: AudioRoute | "runner"; reader?: ReadRoute; voice?: string };
export type ReviewAnswer = { text?: string; audio?: string; input?: number; output?: number; read?: number; write?: number };
type Destination = { to:string; model:string; slot:KeySlot };
export const SERVICES: Record<Route,Destination> = { ...AUDIO,...READING,...WRITING };
export const isAudio = (v:unknown):v is AudioRoute => typeof v==="string" && Object.hasOwn(AUDIO,v);
export const isReader = (v:unknown):v is ReadRoute => typeof v==="string" && Object.hasOwn(READING,v);
export function serviceLabel(route:Route) {
  return SERVICES[route].to + " · " + SERVICES[route].model;
}
export function voiceService(settings:Pick<AppSettings,"voiceServices"|"voiceInput">): VoiceService {
  const {input,reader,voice}=settings.voiceServices??{};
  const out:VoiceService={};
  if(settings.voiceInput===undefined && (isAudio(input)||input==="runner")) out.input=input;
  if(isReader(reader)&&typeof voice==="string"&&(READING[reader].voices as readonly string[]).includes(voice)) {
    out.reader=reader;
    out.voice=voice;
  }
  return out;
}
export function apiIssue(e:unknown):string {
  switch(String(e instanceof Error?e.message:e)){
    case "API_CANCELLED": return "paid.cancelled";
    case "API_BUSY": return "paid.busy";
    case "API_INVALID": return "paid.invalid";
    case "KEY_INVALID": case "KEY_UNAVAILABLE":return "paid.noKey";
    default:return "paid.uncertain";
  }
}

export async function invokeReviewed(id:string, route:Route, body:string, voice?:string, current?:()=>boolean) {
  if(!isTauri()||!Object.hasOwn(SERVICES,route)||!body.trim())throw Error("API_INVALID");
  const {invoke}=await import("@tauri-apps/api/core");
  if(current&&!current())throw Error("API_CANCELLED");
  const answer=await invoke<ReviewAnswer>("api_once",{id,request:{route,body,model:SERVICES[route].model,...(voice?{voice}:{})}});
  if(isReader(route)?typeof answer?.audio!=="string":typeof answer?.text!=="string")throw Error("API_UNCONFIRMED");
  return answer;
}
export async function cancelReviewed(id:string){
  const {invoke}=await import("@tauri-apps/api/core");
  return invoke<boolean>("api_stop",{id});
}
