// T3 Code 64fe9a63 packages/shared/src/readAloud.ts の文章の分け方を利用。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function replyParts(value: string, limit = 180) {
  if (!Number.isSafeInteger(limit) || limit < 2) throw Error("invalid");
  let rest = value.trim();
  const chunks: string[] = [];
  while (rest.length > limit) {
    const part = rest.slice(0, limit);
    const sentence = [...part.matchAll(/[.!?؟۔](?:\s|$)|[。！？]["'”’）」』]?/gu)].at(-1);
    let at = sentence ? sentence.index + sentence[0].length : part.lastIndexOf(" ");
    if (at <= 0) at = limit;
    if (/[\uD800-\uDBFF]/.test(rest[at - 1] ?? "")) at--;
    chunks.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export function localVoice(voices: readonly SpeechSynthesisVoice[], text: string, locale: string) {
  const lang = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
    ? "ja" : /[a-z]/i.test(text) ? "en" : locale;
  return voices.find((voice) => voice.localService === true && voice.lang.split(/[-_]/)[0].toLowerCase() === lang);
}

type Issue = "voice.noReader" | "voice.readError";
let stopCurrent: (() => void) | undefined;

// 読み上げを始めるのはボタンを押した時だけ。OS任せの既定の声には戻さない。
export function speakReply(text: string, locale: string, done: (issue?: Issue) => void) {
  stopCurrent?.();
  const synth = window.speechSynthesis;
  const chunks = replyParts(text);
  let index = 0;
  let stopped = false;
  let active = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (issue?: Issue) => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    synth?.removeEventListener("voiceschanged", start);
    document.removeEventListener("visibilitychange", hide);
    if (stopCurrent === stop) stopCurrent = undefined;
    if (active) synth.cancel();
    done(issue);
  };
  const stop = () => finish();
  const hide = () => { if (document.hidden) stop(); };
  function start() {
    if (stopped || active) return;
    try {
      const voices = synth.getVoices();
      if (!voices.length && index === 0) return;
      clearTimeout(timer);
      const voice = localVoice(voices, text, locale);
      if (!voice) return finish("voice.noReader");
      synth.removeEventListener("voiceschanged", start);
      const part = chunks[index++];
      if (!part) return finish();
      const message = new SpeechSynthesisUtterance(part);
      message.voice = voice;
      message.lang = voice.lang;
      message.onend = () => {
        if (stopped) return;
        active = false;
        start();
      };
      message.onerror = () => finish("voice.readError");
      active = true;
      synth.speak(message);
    } catch {
      finish("voice.readError");
    }
  }
  if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
    done("voice.noReader");
    return () => {};
  }
  stopCurrent = stop;
  document.addEventListener("visibilitychange", hide);
  synth.addEventListener("voiceschanged", start);
  timer = setTimeout(() => finish("voice.noReader"), 2500);
  start();
  return stop;
}
