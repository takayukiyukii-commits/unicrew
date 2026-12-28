// 本人の部屋（1人に1つ）。持つもの：登録した PC の一覧・区分（無料／RUNner 利用中）・PC ごとの台帳（ledger.mjs）。
// 本文・秘密鍵は持たない。台帳に鍵・札は入れない（端末の公開鍵は秘密ではないので入る）。
// - 登録できる PC：無料は 3台まで、RUNner 利用中は上限なし（設計 7-1）。外した PC は数えない
// - 登録が上限を超えているあいだ（RUNner 利用中に 4台以上を登録してから無料に戻ったとき）：使える PC は、本人が選んだ分
//   （選んでいなければ、登録した順に上限まで）。それ以外の PC への新しい接続は、PC の部屋が choose_pcs で断る。
//   登録は消さない・つながっている線は切らない・選び直しはいつでもできる（設計 7-3 の 2 と 3）
// - 台帳に積んだ1件は、鍵の部屋で署名を付けて、その PC の部屋（中継）へ押す。PC の線が無ければ、つなぎ直したときに PC の部屋が取りに来る
// - 押し出しが失敗したら（部屋どうしの呼び出しの誤り）、目覚まし（alarm）でやり直す。
//   失敗したままの PC へ次の1件を積んだときは、まだ渡していない分を番号の順に全部押す（後の番号を先に渡さない）
// 区分の正本は UNIHUB。管理から届いた写しを使う。
import { DurableObject } from "cloudflare:workers";
import { production } from "../production/intake.mjs";
import { KEEP, emptyLedger, makeLedger, plain } from "../../ledger.mjs";
import { clockOf, devState, num, stubs } from "./env.mjs";

/** 無料で登録できる PC の数（設計 7-1） */
export const FREE_PCS = 3;
/** 登録・結び直しからこの時間（ms）のうちは、UNIHUB の一覧に無くても外さない（UNIHUB が一覧を作った後で登録したかもしれない） */
const SETTLE_MS = 60_000;
/** 押し出しのやり直しの回数の上限（これを超えたら、PC がつなぎ直したときに渡る分に任せる） */
const MAX_TRIES = 8;

const emptyMeta = () => ({ plan: "free", pcs: [], active: [], retry: [], tries: 0 });

export class OwnerRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.clock = clockOf(env);
    /** @type {Map<string, { seq: number, applied: number, log: any[], enrolls: number[] }>} */
    this.cache = new Map();
    this.dirty = new Set();
    this.queue = Promise.resolve();
    this.meta = emptyMeta();
    this.ledger = makeLedger({
      clock: this.clock,
      perDay: num(env.PER_DAY, 20),
      keep: num(env.KEEP, KEEP),
      get: (pc) => this.cache.get(pc),
      save: (pc) => this.dirty.add(pc),
    });
    ctx.blockConcurrencyWhile(async () => {
      this.meta = { ...this.meta, ...((await ctx.storage.get("meta")) ?? {}) };
    });
  }

  /** 台帳に積む操作は1つずつ順に（押し出しの順番を番号の順にそろえる） */
  run(fn) {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  has(pc) {
    return this.meta.pcs.some((p) => p.id === pc);
  }

  async load(pc) {
    if (this.cache.has(pc)) return;
    const saved = await this.ctx.storage.get(`led:${pc}`);
    // 待っている間に、ほかの呼び出しが先に読み込んでいたら、そちら（書き換え済みかもしれない）を使う
    if (!this.cache.has(pc)) this.cache.set(pc, saved ?? emptyLedger());
  }

  async flush() {
    const list = [...this.dirty];
    this.dirty.clear();
    for (const pc of list) if (this.cache.has(pc)) await this.ctx.storage.put(`led:${pc}`, this.cache.get(pc));
  }

  saveMeta() {
    return this.ctx.storage.put("meta", this.meta);
  }

  /** 登録できる PC の上限（上限なしは null） */
  limit() {
    return this.meta.plan === "runner" ? null : FREE_PCS;
  }

  /**
   * いま使える PC（設計 7-3 の 3）。登録が上限の中なら、登録した PC の全部。
   * 超えているあいだは、本人が選んだ分（選んでいない・選んだ PC を全部外したときは、登録した順に上限まで）
   */
  usable() {
    const ids = this.meta.pcs.map((p) => p.id);
    const lim = this.limit();
    if (lim === null || ids.length <= lim) return ids;
    const chosen = (this.meta.active ?? []).filter((id) => ids.includes(id)).slice(0, lim);
    return chosen.length ? chosen : ids.slice(0, lim);
  }

  /** 画面に出す数：区分・上限（上限なしは null）・登録した PC・いま使える PC */
  async info() {
    return { plan: this.meta.plan, limit: this.limit(), pcs: this.meta.pcs.map((p) => p.id), usable: this.usable() };
  }

  /**
   * 使う PC を選ぶ（選び直しはいつでも）。登録した PC だけ・無料の上限（3台）まで。空の一覧は「選んでいない」に戻す。
   * 登録は変えない。効くのは、登録が上限を超えているあいだだけ（上限の中なら、登録した PC は全部使える）。
   * @returns {Promise<{ ok: true, usable: string[] } | { ok: false, why: "not_registered" | "pc_limit" }>}
   */
  choosePcs({ pcs }) {
    return this.run(async () => {
      const ids = [...new Set(Array.isArray(pcs) ? pcs.filter((x) => typeof x === "string") : [])];
      if (ids.some((id) => !this.has(id))) return { ok: false, why: "not_registered" };
      if (ids.length > FREE_PCS) return { ok: false, why: "pc_limit" };
      this.meta.active = ids;
      await this.saveMeta();
      return { ok: true, usable: this.usable() };
    });
  }

  /**
   * PC の部屋が、端末の新しい接続を入れる前に聞く：この PC は、いま使える PC か。
   * 順番待ち（run）には入れない（読むだけ。PC の部屋を待たせない）。
   * @returns {Promise<{ ok: true } | { ok: false, why: "not_registered" | "choose_pcs" }>}
   */
  async gate({ pc }) {
    if (!this.has(pc)) return { ok: false, why: "not_registered" };
    return this.usable().includes(pc) ? { ok: true } : { ok: false, why: "choose_pcs" };
  }

  /** 区分の写しを変える（正本は UNIHUB）。無料に戻しても、登録した PC は消さない */
  setPlan({ plan }) {
    return this.run(async () => {
      const next = plan === "runner" ? "runner" : "free";
      if (this.meta.plan === next) return next;
      this.meta.plan = next;
      await this.saveMeta();
      return this.meta.plan;
    });
  }

  /**
   * PC を登録する。無料は 3台まで。ほかの人が登録した PC は登録できない。
   * live＝UNIHUB に登録が残っている PC（枠が足りないときの片付けに使う。trim）
   * @returns {Promise<{ ok: true, added: boolean } | { ok: false, why: "pc_limit" | "taken" }>}
   */
  addPc({ owner, pc, binding, live }) {
    return this.run(async () => {
      // 一覧で外した PC を次の定期照会で勝手に復活させない。結び直しには新しい本人確認が要る。
      if (binding && this.meta.removed?.[pc] === binding) return { ok: false, why: "removed" };
      await this.trimNow(owner, live, pc);
      const current = this.meta.pcs.find((p) => p.id === pc);
      if (current) {
        // 旧形式の登録に初めて更新が来たときも、同じ本人と確認してから印を付ける。
        if (!current.registration && production(this.env)) {
          const r = await stubs(this.env).pc(pc).setOwner({ pc, owner });
          if (!r.ok || !r.registration) return { ok: false, why: "taken" };
          current.registration = r.registration;
          await this.saveMeta();
        }
        if (binding && current.binding !== binding) {
          current.binding = binding;
          current.at = this.clock.now();
          await this.saveMeta();
        }
        return { ok: true, added: false, ...(current.registration ? { registration: current.registration } : {}) };
      }
      const lim = this.limit();
      if (lim !== null && this.meta.pcs.length >= lim) return { ok: false, why: "pc_limit" };
      const r = await stubs(this.env).pc(pc).setOwner({ pc, owner });
      if (!r.ok) return { ok: false, why: "taken" };
      const registration = r.registration ? { registration: r.registration } : {};
      this.meta.pcs.push({ id: pc, at: this.clock.now(), ...registration, ...(binding ? { binding } : {}) });
      if (this.meta.removed) delete this.meta.removed[pc];
      await this.saveMeta();
      return { ok: true, added: true, ...registration };
    });
  }

  // PC 側の始末が全て済むまで一覧を保つ。一部だけ失敗しても、同じ依頼でやり直せる。
  forget({ owner }) {
    return this.run(async () => {
      const pcs = new Set([...this.meta.pcs.map((p) => p.id), ...Object.keys(this.meta.removed ?? {})]);
      await Promise.all([...pcs].map((pc) => stubs(this.env).pc(pc).forget({ owner })));
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.cache.clear();
      this.dirty.clear();
      this.meta = emptyMeta();
      return { ok: true };
    });
  }

  /**
   * PC を外す（数えなくなる）。その PC の台帳の中身（取り消し・端末の公開鍵・登録の数）を捨て、PC の線を閉じる。
   * 番号だけは残す：同じ PC を登録し直したとき、PC が覚えている番号より小さい番号を振ると、PC はその知らせを古いものとして捨てる。
   * 外す前に当てはめていない分があった PC には、登録し直したあとの名乗りで「全部の取り消し」が渡る（ledger.mjs の pending）
   */
  removePc({ owner, pc }) {
    return this.run(async () => {
      const binding = this.meta.pcs.find((p) => p.id === pc)?.binding;
      if (binding) {
        this.meta.removed ??= {};
        this.meta.removed[pc] = binding;
      }
      if (this.has(pc)) {
        await this.drop(owner, pc);
        return { ok: true, removed: true };
      }
      // 前の依頼が PC の部屋の片付けだけ失敗していたときは、同じ依頼でやり直せる
      if (this.meta.removed?.[pc]) await stubs(this.env).pc(pc).clearOwner({ pc, owner });
      return { ok: true, removed: false };
    });
  }

  /** 一覧から消し、台帳の中身を捨てて、PC の線を閉じる。順番待ち（run）の中から呼ぶ */
  async drop(owner, pc) {
    await this.load(pc);
    const seq = this.cache.get(pc).seq;
    const binding = this.meta.pcs.find((p) => p.id === pc)?.binding;
    this.meta.pcs = this.meta.pcs.filter((p) => p.id !== pc);
    this.meta.active = (this.meta.active ?? []).filter((p) => p !== pc);
    this.meta.retry = this.meta.retry.filter((p) => p !== pc);
    this.cache.delete(pc);
    this.dirty.delete(pc);
    // 手元で前回の最終番号まで受け取っていても、登録し直したときに旧端末の許可を残さない。
    if (binding) await this.ctx.storage.put(`led:${pc}`, { ...emptyLedger(), seq: seq + 1, log: [{ kind: "revoke", seq: seq + 1, device: null }] });
    else if (seq > 0) await this.ctx.storage.put(`led:${pc}`, { ...emptyLedger(), seq });
    else await this.ctx.storage.delete(`led:${pc}`);
    await this.saveMeta();
    await stubs(this.env).pc(pc).clearOwner({ pc, owner });
  }

  /**
   * 枠が足りないとき（4台目が来た・無料に戻って上限を超えている）だけ、UNIHUB での登録が終わった PC の分を空ける。
   * 期限が切れた PC と、外した知らせが中継に届かなかった PC がこれに当たる。画面の一覧に出ないので、本人は選んで外せない。
   * 足りている間は残す：同じ PC が戻ったとき、スマホの許可をそのまま使える。
   * 外した印（removed）は付けない：UNIHUB に登録がある PC なら、次の照会で自分で戻れる。
   */
  trim({ owner, live }) {
    return this.run(() => this.trimNow(owner, live));
  }

  async trimNow(owner, live, adding) {
    const lim = this.limit();
    const more = adding === undefined || this.has(adding) ? 0 : 1;
    if (!live || lim === null || this.meta.pcs.length + more <= lim) return;
    const until = this.clock.now() - num(this.env.SETTLE_MS, SETTLE_MS);
    for (const p of this.meta.pcs.filter((p) => p.id !== adding && p.at < until && !live.includes(p.id))) await this.drop(owner, p.id);
  }

  /**
   * 台帳に積んだ1件を、署名を付けて PC の部屋へ押す。返り値＝番号と、PC の線へ渡せたか。
   * 前の押し出しが失敗したままの PC には、まだ渡していない分を番号の順に全部押す：後の番号だけを先に渡すと、
   * PC は番号を進め、先の1件（取り消しでも）を古いものとして捨てる。PC の部屋は、渡し済みの番号をもう一度は渡さない
   */
  async push(pc, e) {
    try {
      if (this.env.DEV_CONTROL === "1" && devState.failPush > 0) {
        devState.failPush -= 1;
        throw new Error("試験：押し出しの失敗");
      }
      const s = stubs(this.env);
      const behind = this.meta.retry.includes(pc);
      const list = behind ? this.ledger.pending(pc, this.cache.get(pc).applied) : [plain(e)];
      const signed = await s.keys().signOwner(pc, list);
      if (!signed?.length) throw new Error("鍵が無い");
      // まとめて1回で渡す（PC の部屋が、番号の順に1件ずつ扱う）
      const delivered = (await s.pc(pc).ownerPush({ pc, list: signed })).delivered === true;
      if (behind) {
        this.meta.retry = this.meta.retry.filter((p) => p !== pc);
        await this.saveMeta();
      }
      return { seq: e.seq, delivered };
    } catch {
      // 台帳には積んである。目覚ましでやり直す（PC がつなぎ直したときにも渡る）
      if (!this.meta.retry.includes(pc)) this.meta.retry.push(pc);
      this.meta.tries = 0;
      await this.saveMeta();
      await this.ctx.storage.setAlarm(Date.now() + 1000);
      return { seq: e.seq, delivered: false };
    }
  }

  /**
   * 台帳に積んで、PC の部屋へ押す操作の共通の形。登録した PC だけ。1つずつ順に（積む→押すを1つの順番待ちの中で終える）。
   * make＝台帳に積む関数。返すのは、積んだ1件か、{ ok: false, why }（積まなかった）か、{ ok: true, entry }（端末の登録）
   */
  write(pc, make) {
    return this.run(async () => {
      if (!this.has(pc)) return { ok: false, why: "not_registered" };
      await this.load(pc);
      const made = make();
      if (made.unchanged) return { ok: true };
      await this.flush();
      if (made.ok === false) return made;
      const r = await this.push(pc, made.entry ?? made);
      return made.entry ? { ok: true, ...r } : r;
    });
  }

  /** 取り消し（device を付けなければ全部） */
  revoke(m) {
    return this.write(m.pc, () => {
      const row = this.cache.get(m.pc);
      if (row.devices) row.devices = row.devices.filter((d) => m.device && d.id !== m.device);
      return this.ledger.revoke(m);
    });
  }

  /** 組織の制限（UNIHUB が正本。変わったら PC へ押す） */
  setLimits(m) {
    return this.write(m.pc, () => this.ledger.setLimits(m));
  }

  // 管理から同じ制限が届くたびに、台帳の番号を増やさない。
  syncLimits(m) {
    return this.write(m.pc, () => {
      const row = this.cache.get(m.pc);
      if (row.limits?.remote === m.remote && row.limits.control === m.control) return { unchanged: true };
      row.limits = { remote: m.remote, control: m.control };
      return this.ledger.setLimits(m);
    });
  }

  async registeredDevices({ pc }) {
    if (!this.has(pc)) return [];
    await this.load(pc);
    return this.cache.get(pc).devices ?? [];
  }

  /** 端末の登録（本番ではログイン＋パスキーのあと）。PC へは「許すのを待つ端末」として渡す */
  enroll(m) {
    return this.write(m.pc, () => {
      // PC 側が保存して復元できる登録数。無料で使える PC の台数とは別に数える。
      const devices = this.cache.get(m.pc).devices ?? [];
      if (m.device && devices.length >= 64 && !devices.some((d) => d.id === m.device)) {
        return { ok: false, why: "device_limit" };
      }
      const result = this.ledger.enroll(m);
      if (result.ok && m.device) {
        const row = this.cache.get(m.pc);
        row.devices = (row.devices ?? []).filter((d) => d.id !== m.device);
        row.devices.push({ id: m.device, access: m.access });
      }
      return result;
    });
  }

  /**
   * PC の前で断った・外した端末を、登録の一覧から外す（次に札を求めたスマホへ「取り消し」が伝わる）。
   * PC はもう当てはめているので、台帳に積まず、PC へ押し返さない（世代を上げず、ほかの端末を切らない）。
   */
  dropDevice({ pc, device }) {
    return this.run(async () => {
      if (!this.has(pc)) return;
      await this.load(pc);
      const row = this.cache.get(pc);
      const left = (row.devices ?? []).filter((d) => d.id !== device);
      if (left.length === (row.devices ?? []).length) return;
      row.devices = left;
      this.dirty.add(pc);
      await this.flush();
    });
  }

  /**
   * PC の部屋が、名乗り・一覧のときに取りに来る：PC が当てはめたと名乗った番号を覚え（下がることはない）、
   * PC がまだ当てはめていない分（署名つき）と、一覧に重ねる取り消しを返す。
   * 覚えるのを先にする：台帳より新しい番号を名乗った PC には、その先から数える（あとで覚えると、あいだに積んだ1件が古い番号になり、PC が捨てる）。
   * 順番待ち（run）には入れない（PC の部屋が待っている間に、こちらが PC の部屋を待つと、互いに待ち合って止まるため）。
   */
  async sync({ pc, applied }) {
    if (!this.has(pc)) return { pending: [], revokes: [] };
    await this.load(pc);
    if (!this.has(pc)) return { pending: [], revokes: [] };
    this.ledger.ack(pc, applied);
    const revokes = this.ledger.revokesAfter(pc, applied);
    const list = this.ledger.pending(pc, applied);
    await this.flush();
    const pending = await stubs(this.env).keys().signOwner(pc, list);
    if (!pending) throw new Error("鍵が無い");
    return { pending, revokes };
  }

  async state({ pc }) {
    if (!this.has(pc)) return { seq: 0, applied: 0, kept: 0 };
    await this.load(pc);
    return this.ledger.state(pc);
  }

  /** 押し出しのやり直し：PC がまだ当てはめていない分を順に押す（PC の部屋が、渡し済みの番号は捨てる） */
  alarm() {
    return this.run(async () => {
      const s = stubs(this.env);
      if (!this.meta.retry.length) return;
      const again = [];
      for (const pc of this.meta.retry) {
        if (!this.has(pc)) continue;
        try {
          await this.load(pc);
          const list = await s.keys().signOwner(pc, this.ledger.pending(pc, this.cache.get(pc).applied));
          if (!list) throw new Error("鍵が無い");
          if (list.length) await s.pc(pc).ownerPush({ pc, list });
        } catch {
          again.push(pc);
        }
      }
      this.meta.retry = again;
      this.meta.tries = again.length ? this.meta.tries + 1 : 0;
      await this.saveMeta();
      if (again.length && this.meta.tries < MAX_TRIES) await this.ctx.storage.setAlarm(Date.now() + Math.min(60_000, 1000 * 2 ** this.meta.tries));
    });
  }
}
