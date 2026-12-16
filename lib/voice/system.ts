/**
 * OS の音声入力（Windows は Win+H）の入口。OS の設定によっては声が外へ出るので、呼ぶ所をここ1つにして、
 * 「この端末で文字にする」を選んだ人の声が、どこから始めても外へ出ないようにする。
 */
import { useSyncExternalStore } from "react";
import { subscribeSettings } from "@/lib/settings-store";
import { loadSettings, SETTINGS_KEY } from "@/lib/storage";
import { isTauri } from "@/lib/tauri";
import type { AppSettings } from "@/lib/types";
import { armVoiceSend, disarmVoiceSend } from "@/lib/voice-send";
import { keepsVoiceLocal } from "@/lib/voice-transcribe";

/** started＝OS の音声入力を開いた／local＝声を外へ出さない設定なので、開いていない */
export type DictationStart = "started" | "local";

/** 保存した設定が壊れていると loadSettings は初期値を返す。そのときも、外へ出さない側に倒す */
function voiceStaysHere(): boolean {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw !== null) {
      const saved: unknown = JSON.parse(raw);
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) return true;
    }
    return keepsVoiceLocal(loadSettings());
  } catch {
    return true;
  }
}

/** 呼ぶ直前に、保存済みの設定を読み直す */
export async function startSystemDictation(): Promise<DictationStart> {
  const { invoke } = await import("@tauri-apps/api/core");
  if (voiceStaysHere()) return "local";
  disarmVoiceSend();
  await invoke("start_voice_typing");
  // ここから一定時間、「送信」と言ったら送る（キーボードの「送信」では送らない）
  armVoiceSend();
  return "started";
}

/** 右Alt の短押しが使える所か（OS の音声入力を呼べるのは Windows だけ） */
export const tapAvailable = () => typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

/** 右Alt を短く押すと話しながら入る、がオンか */
export const tapEnabled = (settings: Pick<AppSettings, "pttTap">) => tapAvailable() && settings.pttTap !== false;

/** 案内に「短く押すと」を書いてよいか（声を外へ出さない人には書かない） */
export function useTapDictation(): boolean {
  return useSyncExternalStore(subscribeSettings, () => isTauri() && tapEnabled(loadSettings()) && !voiceStaysHere(), () => false);
}
