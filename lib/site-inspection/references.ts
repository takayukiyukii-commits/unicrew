import { isRecord, planInspection, sameScope } from "./boundary";
import { boundedRead } from "./run";
import type { InspectionRequest, InspectionScope } from "./types";

type Control = { tag?: string; role?: string; label?: string };
const roles = ["button", "link", "tab", "checkbox", "textbox", "combobox", "radio"] as const;
type Role = typeof roles[number];

function roleOf(control: Control): Role | undefined {
  const role = roles.find(role => role === control.role);
  if (role) return role;
  if (control.tag === "a") return "link";
  if (control.tag === "button") return "button";
  if (control.tag === "select") return "combobox";
  if (control.tag === "textarea") return "textbox";
}

export type SnapshotReader = (request: InspectionRequest, signal: AbortSignal) =>
  Promise<InspectionScope & { url: string; ok: true; controls: Control[] } | { ok: false }>;

// 無効な参照を再使用しない。現在の一覧の番号だけを返し、再選択と別の操作確認を必須にする。
// 前回のラベルも新しいラベルも、候補や証跡には出さない。操作用の関数を受け取らない。
export async function recoverReference(
  scope: InspectionScope, url: string, previous: Control, readSnapshot: SnapshotReader, signal: AbortSignal,
) {
  const candidates: { ordinal: number; role: Role; sameLabel: boolean }[] = [];
  const result = { requiresReview: true, candidates } as const;
  const [request] = planInspection(scope, [url]);
  const role = roleOf(previous);
  if (!role || !request || request.url !== url || request.expiresAt <= Date.now()) return result;
  const read = await boundedRead(s => readSnapshot({ ...request }, s), signal, request.expiresAt);
  if (signal.aborted || !("value" in read) || request.expiresAt <= Date.now()) return result;
  const snapshot = read.value;
  if (!snapshot?.ok || !sameScope(request, snapshot) || snapshot.expiresAt !== request.expiresAt ||
    snapshot.url !== url || !Array.isArray(snapshot.controls)) return result;
  snapshot.controls.slice(0, 25).forEach((control, index) => {
    if (isRecord(control) && roleOf(control) === role) {
      candidates.push({ ordinal: index + 1, role, sameLabel: !!previous.label && control.label === previous.label });
    }
  });
  candidates.sort((a, b) => Number(b.sameLabel) - Number(a.sameLabel));
  candidates.length = Math.min(5, candidates.length);
  return result;
}
