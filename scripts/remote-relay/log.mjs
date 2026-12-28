// 中継の記録。受け取れるのは決まった種類・結果・数だけ。
// 文字列の項目は種類と結果の一覧からしか選べないので、札・中身・鍵が入る道が無い。番号は短いハッシュにする。
import { createHash } from "node:crypto";

export const KINDS = new Set(["connect", "reject", "close", "revoke", "rate", "register", "forward", "ticket"]);
export const RESULTS = new Set([
  "ok",
  "revoked",
  "bad_ticket",
  "wrong_relay",
  "expired",
  "old_gen",
  "unknown_pc",
  "too_many",
  "too_big",
  "too_fast",
  "rate_limited",
  "replaced",
  "failed",
  "bad_message",
  "timeout",
  "choose_pcs",
]);
const FIELDS = new Set(["id", "result", "size", "count"]);

export function hashId(id) {
  return createHash("sha256").update("uc-relay-log\0").update(String(id)).digest("hex").slice(0, 12);
}

export function makeLog(clock, { keep = 5000 } = {}) {
  const lines = [];
  return {
    lines,
    /**
     * @param {string} kind KINDS のどれか
     * @param {{ id?: unknown, result?: string, size?: number, count?: number }} f
     */
    write(kind, f = {}) {
      if (!KINDS.has(kind)) throw new Error("記録できない種類");
      for (const key of Object.keys(f)) if (!FIELDS.has(key)) throw new Error("記録できない項目");
      const rec = { at: clock.now(), kind };
      if (f.id !== undefined) rec.id = hashId(f.id);
      if (f.result !== undefined) {
        if (!RESULTS.has(f.result)) throw new Error("記録できない結果");
        rec.result = f.result;
      }
      for (const key of ["size", "count"]) {
        if (f[key] === undefined) continue;
        if (!Number.isFinite(f[key])) throw new Error("数でない値");
        rec[key] = f[key];
      }
      if (keep === 0) return;
      if (lines.length >= keep) lines.shift();
      lines.push(JSON.stringify(rec));
    },
  };
}
