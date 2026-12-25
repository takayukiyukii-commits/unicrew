// 本人の部屋の台帳（PC ごと）の決まりそのもの（置き場所に依らない部分）。
// 偽の UNIHUB（hub.mjs＝ファイルに残す）と、Workers の本人の部屋（workers/src/owner-room.mjs＝Durable Object に残す）が、同じこのファイルを使う。
// 台帳は PC ごとに番号つきで「取り消し」「組織の制限」「端末の登録」を積み、PC が当てはめた番号を覚える。
// 署名はここではしない（鍵を持たない）。PC へ渡す形（plain）にして返し、呼ぶ側が署名する。
// 台帳に鍵・札は入れない（端末の公開鍵は秘密ではないので入る）。

/** 台帳に残す件数（PC ごと）。これより古い分は外し、外した分より前しか当てはめていない PC には「全部の取り消し」を渡す */
export const KEEP = 1000;
const DAY = 24 * 60 * 60 * 1000;
const PUBLIC_RE = /^[A-Za-z0-9_-]{43}$/;

/** 空の台帳（PC 1台ぶん） */
export const emptyLedger = () => ({ seq: 0, applied: 0, log: [], enrolls: [] });

/** 台帳の1件を、PC へ渡す形にする（署名の前の形。外側の値は中継が読むためのもの） */
export function plain(e) {
  if (e.kind === "revoke") return { t: "revoke", seq: e.seq, device: e.device };
  if (e.kind === "limits") return { t: "limits", seq: e.seq, remote: e.remote, control: e.control };
  return { t: "enroll", seq: e.seq, public: e.public, access: e.access };
}

/**
 * @param {{
 *   clock: { now: () => number }, perDay?: number, keep?: number,
 *   get: (pc: string) => { seq: number, applied: number, log: any[], enrolls: number[] },
 *   save: (pc: string) => void,
 * }} o get＝その PC の台帳（無ければ作って返す）。save＝その PC の台帳を変えたあとに呼ぶ
 */
export function makeLedger(o) {
  const { clock, get, save } = o;
  const perDay = o.perDay ?? 20;
  const keep = o.keep ?? KEEP;

  function append(pc, entry) {
    const ow = get(pc);
    ow.seq += 1;
    const e = { ...entry, seq: ow.seq };
    ow.log.push(e);
    if (ow.log.length > keep) ow.log.splice(0, ow.log.length - keep);
    save(pc);
    return e;
  }

  return {
    /** 取り消し（device を付けなければ全部）。返り値＝積んだ1件 */
    revoke: ({ pc, device = null }) => append(pc, { kind: "revoke", device: typeof device === "string" ? device : null }),
    /** 組織の制限（UNIHUB が正本。変わったら PC へ押す）。remote を止めると control も止まる */
    setLimits: ({ pc, remote, control }) => append(pc, { kind: "limits", remote: remote !== false, control: control !== false && remote !== false }),
    /**
     * 端末の登録（本番ではログイン＋パスキーのあと）。PC へは「許すのを待つ端末」として渡す。1日の上限（perDay）を数える。
     * @returns {{ ok: true, entry: any } | { ok: false, why: "bad_key" | "too_many_today" }}
     */
    enroll: ({ pc, public: pub, access = "control" }) => {
      if (typeof pub !== "string" || !PUBLIC_RE.test(pub)) return { ok: false, why: "bad_key" };
      const ow = get(pc);
      const now = clock.now();
      ow.enrolls = ow.enrolls.filter((t) => now - t < DAY);
      if (ow.enrolls.length >= perDay) return { ok: false, why: "too_many_today" };
      ow.enrolls.push(now);
      return { ok: true, entry: append(pc, { kind: "enroll", public: pub, access: access === "view" ? "view" : "control" }) };
    },
    /** PC が当てはめたと名乗った番号を覚える（名乗り・一覧のたび）。下がることはない */
    ack: (pc, applied) => {
      const ow = get(pc);
      if (!Number.isSafeInteger(applied) || applied <= ow.applied) return;
      ow.applied = applied;
      // PC が台帳より新しい番号を名乗った（台帳を保存せずに起動し直した）：次の番号を PC が捨てないよう、その先から数える
      if (applied > ow.seq) ow.seq = applied;
      save(pc);
    },
    /**
     * PC がまだ当てはめていない分（applied より新しい分）を順に（署名の前の形）。台帳から外した分より前しか当てはめていなければ、
     * 先頭に「全部の取り消し」（番号はいちばん新しい外した番号）を置く（広げない側）。
     */
    pending: (pc, applied) => {
      const ow = get(pc);
      const first = ow.log[0]?.seq ?? ow.seq + 1;
      const out = [];
      if (applied < first - 1) out.push(plain({ kind: "revoke", seq: first - 1, device: null }));
      for (const e of ow.log) if (e.seq > applied) out.push(plain(e));
      return out;
    },
    /** 一覧に重ねる取り消し（applied より新しい取り消しだけ。外した分より前なら全部） */
    revokesAfter: (pc, applied) => {
      const ow = get(pc);
      const first = ow.log[0]?.seq ?? ow.seq + 1;
      const out = applied < first - 1 ? [{ device: null }] : [];
      for (const e of ow.log) if (e.kind === "revoke" && e.seq > applied) out.push({ device: e.device });
      return out;
    },
    state: (pc) => {
      const ow = get(pc);
      return { seq: ow.seq, applied: ow.applied, kept: ow.log.length };
    },
  };
}
