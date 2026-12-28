// 手元の通し試験だけで使う。HTTP 入口は本番と同じ。保存の検査は件数だけを返す。
import { Admission as BaseAdmission, OwnerRoom as BaseOwner, PcRoom as BasePc } from "./entry.mjs";
export { default } from "./entry.mjs";

export class Admission extends BaseAdmission {
  setTime(at) { this.intake.now = at === null ? Date.now : () => at; }
  async starts() { return (await this.ctx.storage.get("starts"))?.length ?? 0; }
  async mode(limit) {
    this.trip();
    return super.mode(limit);
  }
  async reserve(limit) {
    this.trip();
    return super.reserve(limit);
  }
  trip() {
    if (!this.fail) return;
    this.fail = false;
    throw new Error("受付の模擬障害");
  }
  failNext() { this.fail = true; }
  instance() { return this.identity ??= crypto.randomUUID(); }
  restart() { this.ctx.abort(); }
}

async function saved(storage) {
  return { rows: (await storage.list()).size, alarm: await storage.getAlarm() };
}

export class OwnerRoom extends BaseOwner {
  saved() { return saved(this.ctx.storage); }
}

export class PcRoom extends BasePc {
  saved() { return saved(this.ctx.storage); }
  sampleTicket(pc, ttl = 300_000) {
    return this.env.SIGNER.issue({ pc, relay: this.env.RELAY_ID, device: "-", role: "pc", gen: 0,
      registration: this.registration, exp: Date.now() + ttl });
  }
  async expireNow() {
    const at = await this.ctx.storage.getAlarm();
    if (!at) throw new Error("期限がありません");
    this.clock.now = () => at;
    await this.alarm();
    return at;
  }
}
