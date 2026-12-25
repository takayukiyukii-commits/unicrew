// 偽の UNIHUB（本人の部屋と管理の代わり）。手元だけ・費用 0・外へつながない。本番の UNIHUB の代わりに試験と開発で使う。
// することは次だけ。
// - 札を出す（鍵の束 makeKeyRing。鍵はメモリにだけ置き、起動し直すと作り直す＝前の札は通らなくなる）
// - 本人の部屋の台帳：PC ごとに番号つきで「取り消し」「組織の制限」「端末の登録」を積み、PC が当てはめた番号を覚える。
//   台帳はファイルに保存する（storePath）。起動し直しても、番号と、PC へ届けていない分は残る
// - 端末の登録：1日の上限（perDay）を数え、PC へ「許すのを待つ端末」として渡す（PC は自動で許さない）
// - 組織の制限：remote（遠隔を使ってよいか）・control（操作してよいか）
// 鍵・札・端末の公開鍵の値は記録（log）に出さない。台帳のファイルにも鍵・札は入れない（端末の公開鍵は秘密ではないので入る）。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { KEEP, emptyLedger, makeLedger, plain } from "./ledger.mjs";
import { makeKeyRing, trustFrom } from "./ticket.mjs";

// 台帳の決まり（番号・残す件数・1日の上限・PC へ渡す形）は ledger.mjs（Workers の本人の部屋と同じファイル）
export { KEEP } from "./ledger.mjs";

/**
 * @param {{ clock?: { now: () => number }, storePath?: string, perDay?: number, keep?: number,
 *   ticketTtlMs?: number, maxTtlMs?: number }} [o]
 */
export function createHub(o = {}) {
  const clock = o.clock ?? { now: () => Date.now() };
  const ticketTtlMs = o.ticketTtlMs ?? 5 * 60_000;
  const ring = makeKeyRing({ clock, maxTtlMs: o.maxTtlMs ?? 10 * 60_000 });
  /** @type {{ owners: Record<string, { seq: number, applied: number, log: any[], enrolls: number[] }> }} */
  let db = { owners: {} };
  if (o.storePath) {
    try {
      const v = JSON.parse(readFileSync(o.storePath, "utf8"));
      if (v && typeof v === "object" && v.owners && typeof v.owners === "object") db = v;
    } catch {
      // 無い・読めない：空の台帳から始める（読めないファイルは上書きする前に名前を変えて残す）
      try {
        renameSync(o.storePath, `${o.storePath}.broken-${clock.now()}`);
      } catch {
        // 無かった
      }
    }
  }
  const save = () => {
    if (!o.storePath) return;
    mkdirSync(dirname(o.storePath), { recursive: true });
    const tmp = `${o.storePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(db));
    renameSync(tmp, o.storePath);
  };
  const ledger = makeLedger({
    clock,
    perDay: o.perDay ?? 20,
    keep: o.keep ?? KEEP,
    get: (pc) => {
      if (!db.owners[pc]) db.owners[pc] = emptyLedger();
      return db.owners[pc];
    },
    save,
  });
  /** @type {Set<(pc: string, message: any) => void>} */
  const listeners = new Set();
  let trust = trustFrom(ring.jwks());
  const refresh = () => {
    trust = trustFrom(ring.jwks());
  };

  /**
   * PC へ渡す形（ledger.mjs の plain）に署名を付ける。外側の値は中継が読むためのもの。PC は署名（jws）の中身だけを使う
   * （中継が値を書き換えた・作った知らせを、PC は受けない）。
   */
  const signed = (pc, m) => ({ ...m, jws: ring.signOwner({ pc, ...m }) });
  /** 台帳に積んだ1件を、線のある PC へ渡す */
  function push(pc, e) {
    let delivered = false;
    for (const f of listeners) if (f(pc, signed(pc, plain(e)))) delivered = true;
    return { seq: e.seq, delivered };
  }

  return {
    /** 確かめる側（中継）が使う表。鍵を取り替えると作り直す */
    trust: () => trust,
    /** PC へ渡す信頼の一覧（JWKS。公開鍵だけ） */
    jwks: () => ring.jwks(),
    /** 鍵の取り替え（約束は ticket.mjs の makeKeyRing） */
    rotate: {
      prepare: () => {
        const kid = ring.prepare();
        refresh();
        return kid;
      },
      promote: () => {
        const kid = ring.promote();
        refresh();
        return kid;
      },
      prune: () => {
        ring.prune();
        refresh();
        return ring.jwks().keys.length;
      },
      currentKid: () => ring.currentKid(),
    },
    deviceTicket: ({ pc, relay, device, gen = 0, ttl = ticketTtlMs }) => ring.issue({ pc, relay, device, gen, exp: clock.now() + ttl }),
    pcTicket: ({ pc, relay, ttl = ticketTtlMs }) => ring.issue({ pc, relay, device: "-", role: "pc", gen: 0, exp: clock.now() + ttl }),

    /** 取り消し（device を付けなければ全部） */
    revoke: (m) => push(m.pc, ledger.revoke(m)),
    /** 組織の制限（UNIHUB が正本。変わったら PC へ押す） */
    setLimits: (m) => push(m.pc, ledger.setLimits(m)),
    /**
     * 端末の登録（本番ではログイン＋パスキーのあと）。PC へは「許すのを待つ端末」として渡す。
     * @returns {{ ok: true, seq: number, delivered: boolean } | { ok: false, why: "bad_key" | "too_many_today" }}
     */
    enroll: (m) => {
      const r = ledger.enroll(m);
      return r.ok ? { ok: true, ...push(m.pc, r.entry) } : r;
    },

    /** PC が当てはめたと名乗った番号を覚える（名乗り・一覧のたび）。下がることはない */
    ack: (pc, applied) => ledger.ack(pc, applied),
    /**
     * PC がまだ当てはめていない分（applied より新しい分）を順に。台帳から外した分より前しか当てはめていなければ、
     * 先頭に「全部の取り消し」（番号はいちばん新しい外した番号）を置く（広げない側）。
     */
    pending: (pc, applied) => ledger.pending(pc, applied).map((m) => signed(pc, m)),
    /** 一覧に重ねる取り消し（applied より新しい取り消しだけ。外した分より前なら全部） */
    revokesAfter: (pc, applied) => ledger.revokesAfter(pc, applied),
    /** 試験だけ：任意の中身に署名した知らせ（流し直し・番号の無いもの・範囲の外の番号を、署名つきで試す） */
    signedRaw: ({ pc, message }) => signed(pc, message),
    state: (pc) => ledger.state(pc),
    /** 中継が PC へ渡す口をつなぐ。返り値の関数で外す。f は渡せたら true を返す */
    subscribe: (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
  };
}
