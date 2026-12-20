"use client";

import Image from "next/image";
import { useState, type ReactNode } from "react";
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
