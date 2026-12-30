"use client";

import Image from "next/image";
import { useState, type ReactNode } from "react";
import { providerInfo } from "@/lib/provider-registry";
import { knownAgent } from "@/lib/office/agents";

const icons: Record<string, string> = JSON.parse(process.env.NEXT_PUBLIC_UNICREW_AGENT_ICONS ?? "{}");

// 表示名が本体。読み込めない場合は空の枠も残さない。色や縦横比を変えずに表示する。
export function AgentIcon({ provider, size = 16, fallback = null }: { provider: unknown; size?: number; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string>();
  if (!knownAgent(provider) || provider === failed) return fallback;
  const src = icons[provider];
  if (!src || !/^data:image\/(?:png|svg\+xml);base64,/.test(src)) return fallback;
  return <Image unoptimized src={src} width={size} height={size} alt="" aria-hidden="true"
    data-agent-icon={provider} className={fallback ? "shrink-0 object-contain" : "mr-1.5 inline-block shrink-0 align-[-0.17em] object-contain"}
    style={{ width: size, height: size }} onError={() => setFailed(provider)} />;
}

// 他社の製品の印を、配布元の原本のまま出す（出典・利用条件・許可の状態は brand-marks/sources.json）。
// 出すのは、AI とモデルを選ぶ所、設定の「AI の接続とモデル」、契約の残りを並べる使用量の一覧だけ。ほかの画面には出さない。
// box＝20px の欄に置くときの幅と高さ。ほかの大きさの欄でも、同じ割合で置く（色・形・縦横比は変えない）。
// 原本に含まれる透明な余白は、削らずに欄の外へはみ出させる。名前は、その余白の外に出す。
// 暗い背景用の原本がある印は、背景の明暗（data-canvas-side）で入れ替える。控えの無い会社は、代わりの印（fallback）で示す。
type Mark = { light: string; dark?: string; box: [number, number]; least?: true };
const official: Record<string, Mark> = JSON.parse(process.env.NEXT_PUBLIC_UNICREW_OFFICIAL_MARKS ?? "{}");
const original = /^data:image\/(?:svg\+xml|png);base64,/;

/** size＝印の大きさ、slot＝欄の一辺（印より広く取るとき）、inline＝文の中で名前の前に置く */
export function OfficialMark({ provider, size = 16, slot = size, inline = false, fallback = null }: {
  provider: unknown; size?: number; slot?: number; inline?: boolean; fallback?: ReactNode;
}) {
  if (!knownAgent(provider) || !Object.hasOwn(official, provider)) return fallback;
  const mark = official[provider];
  if (!original.test(mark.light) || (mark.dark !== undefined && !original.test(mark.dark))) return fallback;
  const scale = mark.least ? Math.max(1, size / 20) : size / 20;
  // 欄の真ん中に、端数を出さずに置く
  const [width, height] = mark.box.map(n => slot + 2 * Math.round((n * scale - slot) / 2));
  const image = (src: string, side: "light" | "dark" | "both") => <Image unoptimized src={src} width={width} height={height} alt="" aria-hidden="true"
    data-mark-side={side} style={{ width, height }} className={"max-w-none object-contain " +
      (side === "light" ? "[[data-canvas-side=dark]_&]:hidden" : side === "dark" ? "hidden [[data-canvas-side=dark]_&]:block" : "")} />;
  return <span data-official-mark={provider} style={{ width: slot, height: slot }}
    className={"inline-grid shrink-0 place-content-center place-items-center" + (inline ? " mr-2 align-[-0.17em]" : "")}>
    {image(mark.light, mark.dark ? "light" : "both")}
    {mark.dark && image(mark.dark, "dark")}
  </span>;
}

// 印の画像の代わりに、2文字とモデルのカテゴリ色を使う。
export function AgentMark({provider}: {provider: unknown}) {
  if (!knownAgent(provider)) return <b className="agent-mark" aria-hidden>?</b>;
  const info = providerInfo(provider);
  return <AgentIcon provider={provider} fallback={<b aria-hidden className="agent-mark" data-family={info.category}>
    {provider==="codex" ? "Cx" : info.name.slice(0,2)}
  </b>}/>;
}
