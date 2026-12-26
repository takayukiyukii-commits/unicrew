import { shareable } from "../office/shareable";
import { webUrl } from "../web-address";
import {
  counts, flags, failures, type Failure, type InspectionIdentity, type InspectionRequest, type InspectionResult,
  type InspectionScope, type PageFacts,
} from "./types";

export const maxPages = 10;
export const maxInspectionDuration = 22 * 86_400_000;
const restricted = /\/(?:auth(?:orize|entication)?|oauth\d*|sso|sign[-_]?in|log[-_]?(?:in|out)|sign[-_]?out|(?:auth[-_]?)?callback|admin|(?:reset[-_]?)?password|password[-_]?reset|private|verify|magic[-_]?link|(?:access[-_]?)?token|secret|invite|checkout|confirm|unsubscribe|(?:delete|remove)(?:[-_]?account)?|ログイン|パスワード|退会|決済)(?:\.[a-z0-9]{1,8})?(?:\/|$)/i;
const credentialPath = /\/(?:sessions?|password[-_]reset|reset)\/[^/]|\/(?:access|key|payment|pay)\/(?:[a-z0-9_-]{20,}|new|sign|redeem|complete)(?:\/|$)/i;

// ログイン用・署名付き・状態変更用の URL を履歴にも点検要求にも使わない。
// アドレスは本人の指定のみ。リンクをたどった範囲拡大はしない。
function publicUrl(input: unknown): URL | "protected" | undefined {
  if (!shareable(input, 1024) || /[?#\s]|%(?:2f|5c|2e|25)|\/\.{1,2}(?:\/|$)/iu.test(input)) return;
  const url = webUrl(input);
  if (!url || url.protocol !== "https:" || url.port || url.href.length > 1024 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]+$/i.test(url.hostname) ||
      /\.(?:local|localhost|internal|lan|home|localdomain|onion|test|invalid)$/i.test(url.hostname)) return;
  let path: string;
  try { path = decodeURIComponent(url.pathname); } catch { return; }
  if (!/^\/[\p{L}\p{M}\p{N}./_@!()+,・、。！「」『』【】（）〜ー-]*$/u.test(path)) return;
  if (!shareable(path) || restricted.test(path) || credentialPath.test(path) ||
      path.split("/").some(segment => /^[a-z0-9_]{32,}$/i.test(segment) && /\d/.test(segment) && /[a-z]/i.test(segment))) return "protected";
  return url;
}

export function inspectionUrl(input: unknown): URL | undefined {
  const result = publicUrl(input);
  return result === "protected" ? undefined : result;
}

export function validId(value: unknown): value is string {
  return shareable(value, 128) && /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(value);
}

export function validIdentity(scope: InspectionIdentity): boolean {
  return !!scope && validId(scope.jobId) && validId(scope.profileId) &&
    typeof scope.site === "string" && inspectionUrl(scope.site)?.origin === scope.site;
}

export function validScope(scope: InspectionScope): boolean {
  return validIdentity(scope) && Number.isSafeInteger(scope.expiresAt) && scope.expiresAt > 0 &&
    scope.expiresAt <= Date.now() + maxInspectionDuration;
}

export function sameScope(a: InspectionIdentity, b: InspectionIdentity): boolean {
  return a.jobId === b.jobId && a.site === b.site && a.profileId === b.profileId;
}

export function identityOf({ jobId, site, profileId }: InspectionIdentity): InspectionIdentity {
  return { jobId, site, profileId };
}

export function scopeOf(scope: InspectionScope): InspectionScope {
  return { ...identityOf(scope), expiresAt: scope.expiresAt };
}

export function invalidPage(scope: InspectionScope, lines: readonly string[]) {
  let count = 0;
  for (const [index, value] of lines.entries()) {
    if (!value.trim()) continue;
    if (++count > maxPages) return { index, reason: "count" as const };
    const parsed = webUrl(value.trim());
    if (!parsed || parsed.protocol !== "https:") return { index, reason: "https" as const };
    if (parsed.origin !== scope.site) return { index, reason: "site" as const };
    if (/[?#]/.test(value)) return { index, reason: "query" as const };
    const result = publicUrl(value.trim());
    if (result === "protected") return { index, reason: "url" as const };
    if (!result) return { index, reason: "format" as const };
  }
}

export function planInspection(scope: InspectionScope, urls: readonly string[]): InspectionRequest[] {
  if (!validScope(scope) || !Array.isArray(urls) || !urls.length || urls.length > maxPages) return [];
  const pages = new Set<string>();
  for (const value of urls) {
    const url = inspectionUrl(value);
    if (!url || url.origin !== scope.site) return [];
    pages.add(url.href);
  }
  return [...pages].map(url => ({ ...scopeOf(scope), mode: "public", readOnly: true, url }));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= Date.now() + 5000;
}

export function failureOf(reason: unknown): Failure {
  return failures.find(value => value === reason) ?? "unavailable";
}

function readCounts<K extends string>(input: unknown, keys: readonly K[]) {
  if (!isRecord(input)) return;
  const out = {} as Record<K, number>;
  for (const key of keys) {
    const n = input[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 1_000_000) return;
    out[key] = n;
  }
  return out;
}

function readFacts(raw: unknown): PageFacts | undefined {
  const numbers = readCounts(raw, counts);
  if (!isRecord(raw) || !numbers || !numbers.width || numbers.callsToAction > 1000) return;
  const facts = numbers as PageFacts;
  for (const key of flags) {
    const flag = raw[key];
    if (typeof flag !== "boolean") return;
    facts[key] = flag;
  }
  return facts;
}

// 呼び出し元が Job と許可の有効性を照合した後、固定の項目だけを詰め直す。
// WebView の返答・エラー・古い保存形式をそのまま履歴や UI へ出さない。
export function makeInspectionResult(request: InspectionRequest, raw: unknown, observedAt = Date.now()): InspectionResult {
  if (!validScope(request) || request.mode !== "public" || request.readOnly !== true ||
      planInspection(request, [request.url])[0]?.url !== request.url || !request.url) return { ok: false, reason: "scope" };
  if (!isRecord(raw) || raw.ok !== true) return { ok: false, reason: failureOf(isRecord(raw) && raw.reason) };
  for (const key of ["jobId", "site", "profileId", "url", "expiresAt"] as const) {
    if (key in raw && raw[key] !== request[key]) return { ok: false, reason: "scope" };
  }
  if (raw.status === 401 || raw.status === 403) return { ok: false, reason: "auth" };
  const facts = readFacts(raw.facts);
  if (!facts || !validTime(observedAt)) return { ok: false, reason: "unavailable" };
  const result: InspectionResult = { ...scopeOf(request), ok: true, url: request.url, observedAt, facts };
  const console = readCounts(raw.console, ["errors", "warnings"]);
  const network = readCounts(raw.network, ["requests", "failed", "clientErrors", "serverErrors"]);
  if (console) result.console = console;
  if (network && network.clientErrors + network.serverErrors + network.failed <= network.requests) result.network = network;
  const status = raw.status;
  if (typeof status === "number" && Number.isInteger(status) && status >= 200 && status <= 599) result.status = status;
  return result;
}
