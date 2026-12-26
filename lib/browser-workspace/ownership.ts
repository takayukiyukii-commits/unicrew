import type { OfficeRun } from "../office/types";
import { turnMatches } from "../office/jobs";
import { shareable } from "../office/shareable";
import { maxInspectionDuration } from "../site-inspection/boundary";

// 依頼本文・プロジェクト名は権限の根拠にも、認証側の識別子にも使わない。
// 並行実行しない仕事には jobId がない。時刻もないときは割り当てない。
export function jobKey(run: OfficeRun | null, lead: string) {
  if (!run || run.stopping?.includes(lead) || run.leadTurn && !turnMatches(run, run.leadTurn)) return;
  const staff = run.staff[lead];
  // 合図なしの返答は本人の番。明示停止では started が落ちる（engine.stop）。
  if (!staff || staff.status === "done" || (staff.status === "idle" && !staff.started)) return;
  const id = run.jobId ?? run.jobAt ?? run.usage.startedAt;
  if (!id) return;
  return JSON.stringify([run.officeId, lead, id, run.jobRev ?? 0]);
}

export class BrowserJob {
  readonly id = crypto.randomUUID();
  // 公開ページの点検だけに使う。最長7日おき3回。タブや仕事の終了が先ならその時点で無効。
  readonly inspectionUntil = Date.now() + maxInspectionDuration;
  constructor(readonly key: string, readonly lead: string, readonly name: string) {}
  static forRun(run: OfficeRun, lead: string) {
    const key = jobKey(run, lead);
    const title = run.usage.title;
    if (!key) return;
    return new BrowserJob(key, lead, !run.usage.titlePrivate && !run.usage.titleDirect &&
      shareable(title, 200) ? title.replace(/\s+/g, " ").slice(0, 48) : "");
  }
  parked(run: OfficeRun | null) {
    return !!run?.jobs?.some(job => !job.state &&
      JSON.stringify([run.officeId, this.lead, job.id, job.rev ?? 0]) === this.key);
  }
}

export type BrowserState = "ready" | "working" | "waiting" | "failed" | "stopped" | "expired";
export type WorkspaceEvent = { at: number; kind: string; state: BrowserState };

// 検査・依頼用のURLに認証の戻り値を受け入れない。符号化された名前も正規化して調べる。
const reserved = /(?:^|[_-])(?:token|auth|authorization|access_token|session(?:id)?|sid|pass(?:word|code)?|otp|key|code|secret|credential|cookie|api_?key|signature|sig|ticket|assertion|samlresponse|state|jwt)(?:$|[_-])/i;
export function publicAddress(url: URL) {
  try {
    const params = new URLSearchParams(url.search);
    const fragment = decodeURIComponent(url.hash.slice(1));
    const hashParams = new URLSearchParams(fragment.replace(/^.*?\?/, ""));
    return ![...params.keys(), ...hashParams.keys()].some((key) => reserved.test(key)) &&
      !/(?:^|[?&#;])(?:[^?&#;=]*(?:token|password|session|secret|signature|api_?key)|code|key|sig|auth|otp)=/i
        .test(decodeURIComponent(url.search) + "#" + fragment) &&
      !/(?:^|\/)(?:oauth2?|sso|auth)\/(?:callback|token|authorize)(?:\/|$)/i.test(decodeURIComponent(url.pathname));
  } catch {
    return false;
  }
}
