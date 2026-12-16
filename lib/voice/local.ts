// T3 Code 64fe9a63 の apps/server/src/speech/fillerWords.ts と
// apps/web/src/components/settings/VoiceSettingsPanel.tsx を日英の端末内用に変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { findHiddenChars } from "../hidden-chars";
import type { AppSettings } from "../types";

export const VOICE_MODELS = ["tiny", "base", "small"] as const;
export type VoiceModel = typeof VOICE_MODELS[number];
export const SPEECH_LANGUAGES = ["ja", "en", "auto", "translate"] as const;
export type SpeechLanguage = typeof SPEECH_LANGUAGES[number];
export type Spelling = { from: string; to: string };
export const MAX_SPELLINGS = 100;
export const TRANSCRIPT_LIMIT = 8000;
export type VoiceInventory = {
  whisper: boolean;
  ffmpeg: boolean;
  models: { model: VoiceModel; bytes: number; present: boolean; canDownload: boolean }[];
};

export const validModel = (model: unknown): model is VoiceModel =>
  VOICE_MODELS.some((name) => name === model);
export const validLanguage = (lang: unknown): lang is SpeechLanguage =>
  SPEECH_LANGUAGES.some((name) => name === lang);

export function speechLanguage(settings: AppSettings, locale: string): SpeechLanguage {
  if (settings.voiceLanguage === undefined) return locale === "ja" ? "ja" : "en";
  if (!validLanguage(settings.voiceLanguage)) throw Error("invalid");
  return settings.voiceLanguage;
}

export function checkedModel(settings: AppSettings, check: VoiceInventory): VoiceModel {
  if (settings.voiceInput !== "local") throw Error("changed");
  const model = settings.voiceModel ?? "base";
  if (!validModel(model)) throw Error("invalid");
  if (!check?.whisper || !check.ffmpeg) throw Error("tools");
  if (!check.models?.some((entry) => entry.model === model && entry.present)) throw Error("missing");
  return model;
}

export function validTranscript(text: string) {
  return !!text.trim() && text.length <= TRANSCRIPT_LIMIT
    && !/[\p{Cc}]/u.test(text.replace(/\r?\n|\t/g, "")) && !findHiddenChars(text).length;
}

export function normalizeSpeechTerm(value: unknown): string {
  if (typeof value !== "string" || value.length > 128 || /\p{Cc}/u.test(value) || findHiddenChars(value).length) return "";
  const normalized = value.replace(/\s+/g, " ").trim().normalize("NFC");
  return [...normalized].length <= 64 ? normalized : "";
}

export function spellings(input: unknown): Spelling[] {
  if (!Array.isArray(input) || input.length > MAX_SPELLINGS) return [];
  const seen = new Set<string>();
  const list: Spelling[] = [];
  for (const entry of input) {
    const from = normalizeSpeechTerm(entry?.from);
    const to = normalizeSpeechTerm(entry?.to);
    if (!from || !to || seen.has(from.toLowerCase())) continue;
    seen.add(from.toLowerCase());
    list.push({ from, to });
  }
  return list;
}

function escapePattern(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 語の途中で始まる物を除いて探す。後読み (?<!…) は、古い Mac で画面が動かなくなるので使わない。
function* wholeWords(text: string, pattern: RegExp, inWord: RegExp, checked = (_word: string) => true) {
  pattern.lastIndex = 0;
  for (let found; (found = pattern.exec(text)); ) {
    const { 0: word, index } = found;
    if (checked(word) && inWord.test(text.slice(Math.max(0, index - 2), index))) {
      pattern.lastIndex = index + (word.codePointAt(0)! > 0xffff ? 2 : 1);
    } else yield { word, start: index, end: index + word.length };
  }
}

function replaceWords(text: string, words: Iterable<{ word: string; start: number; end: number }>, to: (word: string) => string) {
  let result = "";
  let from = 0;
  for (const { word, start, end } of words) {
    result += text.slice(from, start) + to(word);
    from = end;
  }
  return result + text.slice(from);
}

// 英数字は単語単位。日本語は前後に助詞や助動詞が続くので区切りを要求しない。
function applyDictionary(text: string, entries: Spelling[]) {
  if (!entries.length) return text;
  const lookup = new Map(entries.map(({ from, to }) => [from.toLowerCase(), to]));
  const choices = entries.slice().sort((a, b) => b.from.length - a.from.length).map(({ from }) => {
    const right = /[\p{Script=Latin}\p{N}_]$/u.test(from) ? "(?![\\p{Script=Latin}\\p{N}_])" : "";
    return escapePattern(from) + right;
  });
  // 常に元の録音結果から1回だけ。以前の会話や置換後の文字を再変換しない。
  const pattern = new RegExp(choices.join("|"), "giu");
  return replaceWords(text, wholeWords(text, pattern, /[\p{Script=Latin}\p{N}_]$/u, (word) => /^[\p{Script=Latin}\p{N}_]/u.test(word)),
    (word) => lookup.get(word.toLowerCase()) ?? word);
}

const fillers = ["uh", "uhm", "umm", "uhh", "uhhh", "ehh", "ehm", "ahm", "hmm", "hm", "mmm", "um", "ah", "eh", "えーと", "ええと", "えーっと", "あのー"];
const inWord = /[\p{L}\p{N}_]$/u;
const fillerPattern = new RegExp(`(?:${fillers.join("|")})(?![\\p{L}\\p{N}_])[,、.。]?`, "giu");

export function formatSpeech(raw: string, settings: AppSettings): string {
  if (!validTranscript(raw)) throw Error("invalid");
  const original = raw.normalize("NFC").trim();
  let text = original;
  const cue = normalizeSpeechTerm(settings.voiceCue);
  if (cue) {
    const split = new RegExp(`${escapePattern(cue)}(?![\\p{L}\\p{N}_])[,、.。]?`, "giu");
    const last = text.slice(Array.from(wholeWords(text, split, inWord)).pop()?.end ?? 0).trim();
    if (last) text = last;
  }
  if (settings.voiceFillers === true) {
    text = replaceWords(text, wholeWords(text, fillerPattern, inWord), () => "").replace(/[^\S\r\n]{2,}/g, " ")
      .replace(/[^\S\r\n]*([\r\n])[^\S\r\n]*/g, "$1").trim();
  }
  const result = applyDictionary(text, spellings(settings.voiceDictionary));
  return validTranscript(result) ? result : original;
}

export type Insertion = { value: string; start: number; end: number };
export function insertSpeech(before: Insertion, current: string, text: string) {
  const { value, start, end } = before;
  if (value !== current || start < 0 || end < start || end > value.length) throw Error("changed");
  if (!validTranscript(text)) throw Error("invalid");
  return { value: value.slice(0, start) + text + value.slice(end), cursor: start + text.length };
}

// 端末には入力確定を示す改行・制御文字を渡さない。
export function terminalSpeech(text: string) {
  if (!validTranscript(text)) throw Error("invalid");
  return text.replace(/[\r\n\t\u2028\u2029]+/g, " ").trim();
}

const errors = {
  invalid: "voice.error.invalid", tools: "voice.error.tools", missing: "voice.error.missing",
  damaged: "voice.error.damaged", storage: "voice.error.storage", download: "voice.error.download",
  exists: "voice.error.exists", timeout: "voice.error.timeout", busy: "voice.error.busy",
  canceled: "voice.error.canceled", stop: "voice.error.stop", silent: "voice.error.silent",
  recognize: "voice.error.recognize", changed: "voice.error.changed", denied: "voice.error.denied",
  capture: "voice.error.capture", app: "voice.appOnly",
} as const;
export function voiceError(error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);
  return Object.hasOwn(errors, reason) ? errors[reason as keyof typeof errors] : errors.recognize;
}
