/**
 * 端末の側の Noise の口（型と、まわりの小さな部品）。暗号そのものはここに無い。
 *
 * - 握手と暗号化は、PC 側と同じライブラリ snow を WebAssembly にしたもの（scripts/remote-relay/device-noise/）がする。
 *   ここでは、その口の形（NoiseSession）だけを決め、呼ぶ側が実物を渡す（試験では偽物を渡せる）。
 * - 前置き（prologue）と端末の番号の作り方は、PC 側（src-tauri/src/remote_relay/noise.rs）と同じ。
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { decodeBase64Url, encodeBase64Url } from "../protocol";

/** 1 つの接続ぶんの握手と暗号化。失敗したら投げる（そのあとは使えない。つなぎ直す） */
export interface NoiseSession {
  /** 握手の 1 通目 */
  first(): Uint8Array;
  /** PC の返事（握手の 2 通目）を読む */
  finish(reply: Uint8Array): void;
  seal(plain: Uint8Array): Uint8Array;
  open(sealed: Uint8Array): Uint8Array;
  /** 使い終わった（WebAssembly の側の鍵の置き場を返す）。無い実装もある */
  free?(): void;
}
/** 握手を始める（端末の静的秘密鍵・PC の静的公開鍵・前置き） */
export type NoiseStart = (privateKey: Uint8Array, remotePublic: Uint8Array, prologue: Uint8Array) => NoiseSession;

export const PROLOGUE_TAG = "uc-remote-noise-v1";
/** ChaChaPoly の印の長さ */
export const TAG_LEN = 16;
export const KEY_LEN = 32;

/** 握手の前置き：接続・端末・PC の番号を結び付ける（別の接続・別の PC 宛ての握手を使い回せない） */
export function prologue(conn: string, device: string, pc: string): Uint8Array {
  return new TextEncoder().encode([PROLOGUE_TAG, conn, device, pc].join("\0"));
}

/** 端末の番号＝端末の静的公開鍵（32 バイト）の SHA-256 を base64url（パディングなし） */
export function deviceIdFor(publicKey: Uint8Array): string | null {
  return publicKey.length === KEY_LEN ? encodeBase64Url(sha256(publicKey)) : null;
}

/**
 * 札（JWS compact）の期限（ミリ秒）を読む。署名は確かめない：確かめるのは中継と PC で、端末は「いつ取り替えるか」を知るためだけに読む。
 * 読めなければ null。
 */
export function ticketExp(ticket: string): number | null {
  const parts = ticket.split(".");
  if (parts.length !== 3) return null;
  const body = decodeBase64Url(parts[1]);
  if (!body) return null;
  try {
    const claims: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    const exp = (claims as { exp?: unknown } | null)?.exp;
    return typeof exp === "number" && Number.isSafeInteger(exp) && exp > 0 ? exp : null;
  } catch {
    return null;
  }
}
