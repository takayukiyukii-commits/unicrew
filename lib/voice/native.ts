import { isTauri } from "../tauri";
import type { VoiceInventory, VoiceModel, SpeechLanguage } from "./local";

export async function voiceInventory(): Promise<VoiceInventory> {
  if (!isTauri()) throw Error("app");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<VoiceInventory>("voice_models");
}

async function request<T>(command: "voice_download_model" | "transcribe_local" | "voice_live", data: Record<string, string>, signal: AbortSignal, id: string = crypto.randomUUID()) {
  if (!isTauri()) throw Error("app");
  const { invoke } = await import("@tauri-apps/api/core");
  signal.throwIfAborted();
  const cancel = () => {
    void invoke<boolean>("cancel_local_voice", { id }).catch(() => console.warn("voice.cancel"));
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await invoke<T>(command, { id, ...data });
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export const downloadVoiceModel = (model: VoiceModel, signal: AbortSignal) =>
  request<void>("voice_download_model", { model }, signal);
export const transcribeLocal = (model: VoiceModel, language: SpeechLanguage, pcm: string, signal: AbortSignal) =>
  request<string>("transcribe_local", { model, language, pcm }, signal);

export type LivePart = { text: string; state: "loading" | "on" };
/** 話しながら文字にする裏方を1つ始める。result は、finish で渡した全体の文字（裏方が終わってから決まる） */
export function openLive(model: VoiceModel, language: SpeechLanguage, signal: AbortSignal) {
  const id = crypto.randomUUID();
  const call = async <T>(command: "voice_live_push" | "voice_live_finish" | "cancel_local_voice", data: Record<string, string> = {}) => {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>(command, { id, ...data });
  };
  return {
    result: request<string>("voice_live", { model, language }, signal, id),
    push: (pcm: string) => call<LivePart>("voice_live_push", { pcm }),
    finish: (pcm: string) => call<void>("voice_live_finish", { pcm }),
    cancel: () => call<boolean>("cancel_local_voice"),
  };
}
