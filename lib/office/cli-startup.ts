import type { CliProvider } from "../tauri";

// 画面では選択肢だけを持つ。CLIに渡す値と組み合わせはデスクトップ側でも固定している。
export const startupDescriptions = {
  noChrome: "--no-chrome",
  noTelemetry: "DISABLE_TELEMETRY=1",
  noAutoUpdate: "DISABLE_AUTOUPDATER=1",
  noSearch: '-c web_search="disabled"',
  noAnalytics: "-c analytics.enabled=false",
  noGitLocks: "GIT_OPTIONAL_LOCKS=0",
  noGitPrompt: "GIT_TERMINAL_PROMPT=0",
} as const;

export type StartupOption = keyof typeof startupDescriptions;
export function startupOptions(provider:CliProvider): StartupOption[] {
  const git:StartupOption[]=["noGitLocks","noGitPrompt"];
  switch(provider) {
    case "claude": return ["noChrome","noTelemetry","noAutoUpdate",...git];
    case "codex": return ["noSearch","noAnalytics",...git];
    default: return [];
  }
}

export function validStartup(provider:CliProvider, input:unknown) {
  if(input===undefined)return true;
  const possible=startupOptions(provider);
  return Array.isArray(input)&&input.length<=possible.length&&new Set(input).size===input.length&&
    input.every(id=>possible.includes(id));
}
