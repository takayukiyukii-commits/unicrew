// T3 Code 64fe9a63 packages/shared/src/cloneUrl.ts の cloneUrlRepositoryPath と
// packages/client-runtime/src/operations/projects.ts の normalizePastedCloneUrl、
// getCloneDirectoryPath。HTTPS に限定し、確認前の保存場所にも同じ規則を使う。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;

export interface RepositoryInput {
  folder: string;
  url: string | null;
  grouped: boolean;
}

export interface RepositoryPlan extends RepositoryInput {
  destination: string;
  identity: string;
}

export function cloneSource(input: string, grouped: boolean) {
  const source = input.trim();
  if (!source || source.length > 2048) return null;
  const match = /^https:\/\/([^/]+)\/(.+?)\/?$/i.exec(source);
  const host = match ? match[1].toLowerCase() : "github.com";
  const path = match ? match[2] : source;
  if (host.startsWith("-") || device.test(host) || host.length + path.length + 9 > 2048) return null;
  const labels = host.split(".");
  const parts = path.split("/");
  if (parts.length < 2 || (!match && parts.length !== 2) || labels.length < 2 || host.length > 253 ||
    !/^[a-z][a-z0-9-]*$/.test(labels.at(-1)!) ||
    labels.some((s) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) return null;
  parts[parts.length - 1] = parts.at(-1)!.replace(/\.git$/, "");
  if ([host, ...parts].some((s) => !/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,252}$/.test(s) || s.endsWith(".") || device.test(s))) return null;
  return {
    url: `https://${host}/${path}`,
    relative: grouped ? [host, ...parts].join("/") : parts.at(-1)!,
  };
}

export function destinationPreview(parent: string, relative: string) {
  const separator = parent.includes("\\") ? "\\" : "/";
  return parent.replace(/[\\/]+$/, "") + separator + relative.replaceAll("/", separator);
}

export async function planRepository(request: RepositoryInput) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<RepositoryPlan>("plan_repository_start", { request });
}

export async function createRepository(plan: RepositoryPlan) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("apply_repository_start", { plan });
}
