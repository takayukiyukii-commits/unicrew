import type { AppSettings } from "../types";

export type CaptureFeedback = {
  sound?: "tone"|"pop"|"shutter";
  flash?: true;
  animate?: true;
};

export function captureFeedback(settings: AppSettings): CaptureFeedback {
  if (settings.windowCapture !== true) return {};
  const sound = settings.windowCaptureTone === "pop" || settings.windowCaptureTone === "shutter"
    ? settings.windowCaptureTone : "tone";
  return {
    ...(settings.windowCaptureSound === true ? {sound} : {}),
    ...(settings.windowCaptureFlash === true ? {flash:true} : {}),
    ...(settings.windowCaptureMotion === true ? {animate:true} : {}),
  };
}

// 静止画を受け取ったときの短い合図。音声ファイルや外部の音源を使わない。
export function playCaptureCue(kind: NonNullable<CaptureFeedback["sound"]> = "tone") {
  let context:AudioContext|undefined;
  try {
    const audio = new AudioContext();
    context = audio;
    function sound(start:number, from:number, to:number, seconds:number, last:boolean) {
      const wave = audio.createOscillator();
      const gain = audio.createGain();
      wave.type = kind === "shutter" ? "triangle" : "sine";
      const at=audio.currentTime+start;
      wave.frequency.setValueAtTime(from,at);
      wave.frequency.exponentialRampToValueAtTime(to,at+seconds);
      gain.gain.setValueAtTime(0.0001,at);
      gain.gain.exponentialRampToValueAtTime(0.045,at+0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001,at+seconds);
      wave.connect(gain).connect(audio.destination);
      if (last) wave.onended = () => void audio.close().catch(() => console.warn("撮影音の終了に失敗しました"));
      wave.start(at);
      wave.stop(at+seconds+0.005);
    }
    if (kind === "shutter") {
      sound(0,1400,290,0.038,false);
      sound(0.059,1100,230,0.05,true);
    } else if (kind === "pop") sound(0,390,855,0.09,true);
    else sound(0,880,880,0.09,true);
    // 自動再生が許可されず鳴らなかった場合も、後の操作で遅れて再生しない。
    if (audio.state === "suspended") void audio.close().catch(()=>console.warn("撮影音を破棄できませんでした"));
  } catch {
    if (context) void context.close().catch(()=>console.warn("撮影音を破棄できませんでした"));
    console.warn("撮影音が使えません");
  }
}
