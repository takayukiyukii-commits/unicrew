// 金額は UTC の月累計（米ドルの100万分の1）。時刻は受付の部屋で決める。
export const HELLO_WINDOW = 10_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const monthOf = (now) => new Date(now).toISOString().slice(0, 7);
const priority = ["ok", "late", "warn", "blind", "stop", "halt"];

export function production(env) {
  return env.RELAY_STAGE === "production";
}

export function control(env) {
  return env.ADMISSION.get(env.ADMISSION.idFromName("intake"));
}

// 開け閉め（INTAKE）と月の上限は、受付の Worker に届いているいまの値を部屋へ渡して決める。
// 部屋は、設定を変えたあとも最長5分は前の設定のまま動くので、部屋の側の値は見ない。
export function limitOf(env) {
  const limit = Number(env.MONTHLY_LIMIT_MICRO_USD);
  if (!positive(limit)) throw new Error("月の上限が未設定です");
  return limit;
}

export async function admission(env, action) {
  if (!production(env) || !["relayPc", "relayDevice", "relayEnroll"].includes(action)) return "accept";
  if (env.INTAKE !== "open") return "closed";
  // 受付に聞けないときは halt と区別できない。管理の呼び元に 503 を返して再試行させる。
  return control(env).mode(limitOf(env));
}

export function deploymentMatches(env, url) {
  return production(env) && ["open", "closed"].includes(env.INTAKE) &&
    !["DEV_KEYS", "DEV_TOKEN", "DEV_CONTROL", "KEYS", "HUB_TOKEN", "HUB_HTTP", "DEVICE_PAGE", "RELAY_SIGNING_PEM"]
      .some((key) => env[key] !== undefined) &&
    /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(env.RELAY_HOST ?? "") && url.hostname === env.RELAY_HOST &&
    url.protocol === "https:" && !url.port && !url.search && /^[A-Za-z0-9_-]{1,64}$/.test(env.RELAY_ID ?? "") &&
    env.RELAY_MANAGEMENT === "1" && typeof env.RELAY_MANAGEMENT_TOKEN === "string" && !!env.RELAY_MANAGEMENT_TOKEN &&
    !!env.PC_ROOM && !!env.OWNER_ROOM && !!env.SIGNER && !!env.ADMISSION &&
    Number(env.HELLO_WAIT_MS) === HELLO_WINDOW && Number(env.MAX_TTL_MS) === 300_000;
}

const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k));
const month = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
export function validReading(input) {
  return input === null || (exact(input, ["month", "spent"]) && typeof input.month === "string" &&
    month.test(input.month) && Number.isSafeInteger(input.spent) && input.spent >= 0);
}

const count = (s) => /^(0|[1-9][0-9]*)$/.test(s) && Number.isSafeInteger(Number(s));
export function validEvent(event) {
  if (typeof event !== "string" || event.length > 48) return false;
  const parts = event.split("/");
  if (parts.length !== 3 || !count(parts[2])) return false;
  if (month.test(parts[0])) return ["warn", "stop", "halt"].includes(parts[1]) && parts[2] !== "0";
  return ["late", "blind"].includes(parts[0]) && count(parts[1]) &&
    Number(parts[1]) <= 8_640_000_000_000_000 && Number(parts[2]) <= 100_000_000 &&
    (parts[0] === "blind" || (parts[1] !== "0" && Number(parts[2]) < 3));
}

// 月が替わっても最後に読めた時刻は保つ。記録のない初回だけは UTC の通算日で数える。
export function levels(reading, now, limit) {
  const month = monthOf(now);
  const spent = reading?.month === month ? reading.spent : 0;
  const at = reading?.month ? reading.at : 0;
  const elapsed = now - at;
  const money = spent >= 3 * limit ? "halt" : spent >= limit ? "stop" : spent >= limit - Math.floor(limit / 5) ? "warn" : "ok";
  const meter = !at || elapsed < 0 || elapsed >= 72 * HOUR ? "blind" : elapsed >= 3 * HOUR ? "late" : "ok";
  const notices = [];
  // 上限も番号に入れる。上げたあとに新しい上限へ近づいたことも、小さい上限で知らせを試したあとの本物も届く。
  if (money !== "ok") notices.push({ level: money, event: month + "/" + money + "/" + limit });
  if (meter !== "ok") {
    const delay = !at ? 0 : meter === "late" ? 3 * HOUR : 72 * HOUR;
    const day = Math.max(0, Math.floor((elapsed - delay) / DAY));
    notices.push({ level: meter, event: meter + "/" + at + "/" + day });
  }
  notices.sort((a, b) => priority.indexOf(b.level) - priority.indexOf(a.level));
  return { level: notices[0]?.level ?? "ok", notices };
}

export class Intake {
  constructor(storage, env, now = Date.now) {
    this.storage = storage;
    this.env = env;
    this.now = now;
  }

  // 運営が見るだけの口。計測の時計も、知らせの台帳も動かさない。
  async state(limit) {
    const reading = await this.storage.get("reading");
    return { level: levels(reading, this.now(), limit).level, month: reading?.month ?? null,
      spent: reading?.spent ?? null, at: reading?.at ?? null };
  }

  // 配信確認は、段階ごとに最後の1件だけを持つ（月の3段階は月と上限、計測の遅れは日ごとに番号が変わる）。
  async usage(input, limit) {
    if (!validReading(input)) throw new Error("計測の形が違います");
    return this.storage.transaction(async (tx) => {
      const now = this.now();
      let reading = await tx.get("reading");
      if (input && input.month === monthOf(now)) {
        const previous = reading?.month === input.month ? reading.spent : 0;
        reading = { month: input.month, spent: Math.max(previous, input.spent), at: now };
        await tx.put("reading", reading);
      }
      const { level, notices } = levels(reading, now, limit);
      const ledger = await tx.get("notices") ?? {};
      const notice = notices.find((n) => {
        const last = ledger[n.level];
        return last?.event !== n.event || !last.delivered;
      }) ?? null;
      if (notice && ledger[notice.level]?.event !== notice.event) {
        ledger[notice.level] = { event: notice.event, delivered: false };
        await tx.put("notices", ledger);
      }
      return { ok: true, level, notice };
    });
  }

  async acknowledge(event) {
    return this.storage.transaction(async (tx) => {
      // 返した番号だけを確認済みにする。送信中に段階が変わっても、他の段階の確認は消さない。
      const ledger = await tx.get("notices") ?? {};
      const found = Object.values(ledger).find((n) => n.event === event);
      if (found && !found.delivered) {
        found.delivered = true;
        await tx.put("notices", ledger);
      }
      return { ok: true };
    });
  }

  async mode(limit, tx = this.storage, now = this.now()) {
    const { level } = levels(await tx.get("reading"), now, limit);
    if (level === "halt") return "closed";
    return level === "stop" || level === "blind" ? "renew" : "accept";
  }

  async reserve(limit) {
    const max = Number(this.env.MAX_NEW_PER_10S);
    if (!positive(max) || max > 1000) throw new Error("入場枠が未設定です");
    return this.storage.transaction(async (tx) => {
      const now = this.now();
      if (await this.mode(limit, tx, now) !== "accept") return null;
      const recent = (await tx.get("starts") ?? []).filter((at) => at + HELLO_WINDOW > now);
      if (recent.length >= max) return null;
      recent.push(now);
      await tx.put("starts", recent);
      return now;
    });
  }
}
