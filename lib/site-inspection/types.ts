// ページ側で集計を完了する。自由文・入力値・通信先・画像・識別用の文字列は受け取らない。
export const flags = [
  "description", "viewport", "canonical", "noIndex", "ogTitle", "ogDescription", "ogImage",
  "overflow", "mixedContent", "placeholder", "measurement", "privacy", "terms", "commerce",
  "price", "trial", "contact", "proof", "faq", "form", "ctaAboveFold", "truncated",
] as const;
export const counts = [
  "titleLength", "bodyLength", "width", "headings", "brokenImages", "missingAlt",
  "brokenLinks", "localLinks", "callsToAction",
] as const;
export type PageFacts = Record<typeof flags[number], boolean> & Record<typeof counts[number], number>;

export type InspectionIdentity = Readonly<{ jobId: string; site: string; profileId: string }>;
export type InspectionScope = InspectionIdentity & Readonly<{ expiresAt: number }>;
export type InspectionRequest = InspectionScope & { url: string; mode: "public"; readOnly: true };
export type CheckPermission = (request: InspectionRequest) => boolean;
export const failures = ["blocked", "auth", "scope", "expired", "unsupported", "timeout", "offline", "cancelled", "unavailable"] as const;
export type Failure = typeof failures[number];
export type Observation = InspectionScope & {
  ok: true;
  url: string;
  observedAt: number;
  facts: PageFacts;
  status?: number;
  console?: { errors: number; warnings: number };
  // failed は応答のない通信。HTTP の 4xx・5xx と重複させない。
  network?: { requests: number; failed: number; clientErrors: number; serverErrors: number };
};
export type InspectionResult = Observation | { ok: false; reason: Failure };

// 取得側も実行直前と直後に仕事・区画・許可と遷移先を照合する。認証を要求する操作はない。
export type InspectPage = (request: InspectionRequest, signal: AbortSignal) => Promise<InspectionResult>;
export type InspectionRecord = Observation | (InspectionScope & {
  ok: false; url: string; attemptedAt: number; reason: Failure;
});
