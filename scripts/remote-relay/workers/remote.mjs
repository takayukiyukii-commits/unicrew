// 外に置いた Workers の形の中継を相手にする道具（backend.mjs が UC_RELAY_BACKEND=remote のときに使う。試験と開発だけ）。
// 置く・消すは、ここではしない。UC_REMOTE_PROVIDER に渡した「置く役」に頼む：
//   fake＝手元の偽の相手（remote-fake.mjs。手元の wrangler dev を、外に置くときと同じ置き方で起こす。費用 0・外へ出さない）
//   それ以外＝置く役の台本の絶対の道。up(spec) が { origin, close } を返す（origin＝https://<名前>.workers.dev。close＝置いた物を消す）。
//   置く役の台本と、その鍵は、このリポジトリには入れていない。
// 置き方は1つだけ：管理の代わりの口（DEV_CONTROL=admin）・札の鍵は中で作る合成の値（DEV_KEYS=1）・
// 合い言葉（DEV_TOKEN）は起動のたびにここで作り、秘密（secrets）として置く役へ渡す（vars には入れない。画面・記録に出さない）。
// 時計を止める・何でも札・形のまま渡す・わざと失敗・偽の管理の HTTP の口は、この相手では使えない（頼まれたら、置く前に断る）。
// 置いた直後に毒味をする：合い言葉なし・違う合い言葉が断られること、試験だけの操作が合い言葉つきでも断られること。
// 1つでも通ったら、置いた物を消して誤りにする（試験の操作を全部受ける置き方の物を、外に置いたまま使わない）。
// 行き先の決まり：fake＝http://127.0.0.1:<口> か https://localhost:<口>／それ以外＝https://<名前>.workers.dev（口の番号なし）。
// 置く役がほかの行き先を返したら、使わずに消して断る。
// 置いた直後は、入口の機械によって返事が違うことがある（まだ知らない機械は、置いた物まで届かずに 404 を返す。実物で 2026-12-25 に見た）。
// 口が開いたあと、毎回あたらしい接続で、合い言葉つきの ping が続けて通るまで待ってから使う（線は毎回あたらしい接続なので、同じ見方で確かめる）。
// 「続けて 15 回」だけでは足りなかった：揺れている最中にも 15 回続くことがあり、使い始めたあとで 404 が出た（同じ日の通しで 3 件）。
// 実測（250 ms おきに 120〜180 秒）：置いてから約 25 秒まで揺れた回と、最初から揺れなかった回があり、揺れが止まったあとは 1 回も出なかった。
// だから、外の相手では「20 秒のあいだ 1 回も外れない」ことも求める（UC_REMOTE_QUIET_MS で変えられる）。
import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { baseConfig, limitVars, relayClient } from "./relay-client.mjs";

/**
 * 操作の口を、毎回あたらしい接続で 1 回たたいて、返事の状態だけを返す（つながらない・返事が来ないときは 0）。
 * fetch は接続を使い回すので、同じ機械の返事しか見えない
 */
function knockFresh(origin, headers) {
  const body = '{"op":"ping"}';
  return new Promise((done) => {
    const u = new URL("/dev/op", origin);
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(
      u,
      { method: "POST", agent: false, timeout: 10_000, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...headers } },
      (res) => {
        res.resume();
        res.once("end", () => done(res.statusCode ?? 0));
        res.once("error", () => done(0));
      },
    );
    req.once("timeout", () => req.destroy());
    req.once("error", () => done(0));
    req.end(body);
  });
}

/**
 * 入口が落ち着くまで待つ：knock（毎回あたらしい接続で、合い言葉つきの ping の状態を返す）が、続けて need 回以上、
 * しかも quiet ms 以上のあいだ、200 だけになるまで。1 回でも 200 でなければ、回数も時間も数え直す。
 * until（時刻）を過ぎたら誤りにする（揺れたままの入口を使い始めない）。
 * 返すのは、待った時間（ms）・続いていた 200 が途切れた回数（0＝最初から揺れなかった）・200 でなかった回数
 * @param {() => Promise<number>} knock
 * @param {{ need: number, quiet?: number, until: number, pause?: number }} o
 */
export async function settleDoor(knock, { need, quiet = 0, until, pause = 200, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const t0 = now();
  let flips = 0;
  let misses = 0;
  for (let run = 0, since = 0; ; ) {
    if ((await knock()) === 200) {
      if (run === 0) since = now();
      run += 1;
    } else {
      misses += 1;
      if (run > 0) flips += 1;
      run = 0;
    }
    if (run >= need && now() - since >= quiet) return { ms: now() - t0, flips, misses };
    if (now() > until) throw new Error("外に置いた中継の入口が落ち着かない（合い言葉つきの ping が、続けては通らない）");
    await wait(pause);
  }
}

/** 外の相手で「1 回も外れない」ことを求める長さ（ms）。渡されなければ 20 秒。数でない・負の値は、黙って既定にせず誤りにする */
export function quietMs(raw) {
  if (raw === undefined || raw === "") return 20_000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error("UC_REMOTE_QUIET_MS は 0 以上の数（ms）で渡す");
  return n;
}

/**
 * 断られることの確かめ：knock が 401 を返すまでやり直す（wait ms まで）。置いた物まで届かなかった返事（404 など）は、
 * 断られたことの確かめにならないので、やり直す。通った返事（2xx）が出たら、やり直さずにその状態を返す（呼び手が誤りにする）。
 * 時間までに 401 が出なければ、最後の状態を返す（これも、呼び手が誤りにする）
 * @param {() => Promise<number>} knock
 * @param {{ wait?: number, pause?: number }} [o]
 */
export async function refusedStatus(knock, { wait = 10_000, pause = 300 } = {}) {
  const end = Date.now() + wait;
  for (;;) {
    const status = await knock();
    if (status === 401 || (status >= 200 && status < 300) || Date.now() > end) return status;
    await new Promise((r) => setTimeout(r, pause));
  }
}

/** 外に置いたときに、合い言葉が合っていても断られなければならない操作（試験だけの操作） */
const CLOSED_OPS = [
  { op: "clock", now: 1 },
  { op: "failPush", pc: "pc-1", n: 1 },
  { op: "ticket", pc: "pc-1", device: "dev-a" },
  { op: "raw", pc: "pc-1", message: { t: "x" } },
  { op: "signed", pc: "pc-1", message: { t: "x" } },
];

/** 置く役が返した入口を確かめる。決まりに合わなければ誤り */
function checkedOrigin(origin, fake) {
  let u = null;
  try {
    u = new URL(origin);
  } catch {
    // 下で断る
  }
  if (!u || u.origin !== origin || u.username || u.password) throw new Error("置く役が返した入口が、行き先の形でない");
  if (fake) {
    const ok = Boolean(u.port) && ((u.protocol === "http:" && u.hostname === "127.0.0.1") || (u.protocol === "https:" && u.hostname === "localhost"));
    if (!ok) throw new Error("手元の偽の相手の入口は http://127.0.0.1:<口> か https://localhost:<口> だけ");
  } else if (u.protocol !== "https:" || u.port !== "" || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.workers\.dev$/.test(u.hostname)) {
    throw new Error("外に置いた中継の入口は https://<名前>.workers.dev だけ");
  }
  return u;
}

/**
 * @param {{ relayId?: string, owner?: string, perSec?: number, maxPerPc?: number, perDay?: number, keep?: number, maxTtlMs?: number,
 *   helloWaitMs?: number, maxWaiting?: number, hubTicketTtl?: number, hubDeviceTicketTtl?: number,
 *   port?: number, now?: number, persist?: string, hubHttp?: boolean, hubToken?: string }} [o]
 *   下の段（port・now・persist・hubHttp・hubToken）は、この相手では使えない。渡されたら、置く前に断る
 */
export async function startRemote(o = {}) {
  const want = process.env.UC_REMOTE_PROVIDER;
  if (!want) throw new Error("UC_REMOTE_PROVIDER（置く役：fake か、台本の絶対の道）が要る");
  // 黙って無視すると「止めた時計でも通った」「偽の管理の口でも通った」と読み違えるので、置く前に止める
  for (const [name, what] of [
    ["now", "時計を止めて始める"],
    ["persist", "状態を残すフォルダ"],
    ["pageDir", "開発用の端末ページ"],
    ["hubHttp", "偽の管理の HTTP の口"],
    ["hubToken", "偽の管理の HTTP の口の合い言葉"],
    ["port", "口の番号"],
  ])
    if (o[name] !== undefined && o[name] !== false && o[name] !== 0) throw new Error(`外に置いた中継では使えない：${what}（${name}）`);
  const fake = want === "fake";
  if (!fake && !isAbsolute(want)) throw new Error("UC_REMOTE_PROVIDER は fake か、置く役の台本の絶対の道");
  const provider = fake ? await import("./remote-fake.mjs") : await import(pathToFileURL(want).href);
  const relayId = o.relayId ?? "relay-0";
  const devToken = randomBytes(24).toString("base64url");
  const placed = await provider.up({
    config: baseConfig(),
    vars: { ...limitVars(o, relayId), DEV_CONTROL: "admin", DEV_KEYS: "1" },
    secrets: { DEV_TOKEN: devToken },
  });
  let closing = null;
  const close = () => (closing ??= Promise.resolve().then(() => placed.close()));
  try {
    const u = checkedOrigin(placed.origin, fake);
    const client = relayClient({ base: u.origin, devToken, relayId, admin: true, owner: o.owner });
    // 口が開くまで待つ（外に置いた直後は、名前が引けるようになるまで時間がかかる）
    const until = Date.now() + (Number(process.env.UC_REMOTE_READY_MS) || 180_000);
    for (;;) {
      try {
        if ((await client.op({ op: "ping" })) === true) break;
      } catch {
        // まだ
      }
      if (Date.now() > until) throw new Error("外に置いた中継の、操作の口が開かない");
      await new Promise((r) => setTimeout(r, 500));
    }
    // 入口が落ち着くまで待つ：毎回あたらしい接続で、合い言葉つきの ping が続けて通ること（1 回でも通らなければ、数え直す）。
    // 手元の偽の相手は機械が 1 つなので、道が通ることだけを 2 回で見る。外の相手は、15 回以上・20 秒のあいだ 1 回も外れないこと
    const need = Number(process.env.UC_REMOTE_SETTLE) || (fake ? 2 : 15);
    const quiet = fake ? 0 : quietMs(process.env.UC_REMOTE_QUIET_MS);
    const settled = await settleDoor(() => knockFresh(u.origin, { authorization: `Bearer ${devToken}` }), { need, quiet, until, pause: fake ? 200 : 250 });
    // 毒味：合い言葉なし・違う合い言葉は 401。試験だけの操作は、合い言葉が合っていても断られる。
    // 置いた物まで届かなかった返事（404 など）は、断られたことの確かめにならないので、401 が出るまでやり直す（10 秒まで）。
    // 通った返事（2xx）が 1 回でも出たら、やり直さずに誤りにする
    const refused = {
      none: await refusedStatus(() => knockFresh(u.origin, {})),
      wrong: await refusedStatus(() => knockFresh(u.origin, { authorization: `Bearer ${randomBytes(24).toString("base64url")}` })),
      closed: [],
    };
    if (refused.none !== 401 || refused.wrong !== 401) throw new Error(`置き方が違う：合い言葉なしの要求が断られない（${refused.none}・${refused.wrong}）`);
    for (const m of CLOSED_OPS) {
      const why = await client.op(m).then(
        () => null,
        (e) => String(e?.message ?? e),
      );
      if (why !== "この置き方では受けない操作") throw new Error(`置き方が違う：試験だけの操作（${m.op}）が断られない`);
      refused.closed.push(m.op);
    }
    await client.prepare();
    const secure = u.protocol === "https:";
    return {
      backend: "remote",
      /** 置く役（fake か、台本の道）。記録に、どの相手で確かめたかを残すため */
      provider: fake ? "fake" : "external",
      origin: u.origin,
      host: u.hostname,
      port: Number(u.port) || 443,
      secure,
      /** 線の入口（testkit の open に渡す） */
      wsBase: `${secure ? "wss" : "ws"}://${u.host}`,
      relayId,
      pid: process.pid,
      /** 置いた直後の毒味の結果（断られた要求の状態と、断られた操作の名前） */
      refused,
      /** 入口が落ち着くまで：口が開いてからの時間（ms）・続けて通っていた ping が途切れた回数（0＝最初から揺れなかった）・通らなかった回数 */
      settled,
      /** 手元の偽の相手のときだけ：起こした物の様子 */
      local: placed.local ?? null,
      ...client.api,
      close,
    };
  } catch (e) {
    // 片付けの失敗も呼び手に伝える。置く役が返す詳しいエラーには秘密が含まれる場合がある。
    try {
      await close();
    } catch {
      throw new Error("中継の起動と片付けの両方に失敗した。配置の残りを確認してください");
    }
    throw e;
  }
}
