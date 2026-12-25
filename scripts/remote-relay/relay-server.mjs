// 試験と開発で使う手元の中継を1つ動かす（127.0.0.1 だけ・費用 0）。
// 使い方: node scripts/remote-relay/relay-server.mjs
// 相手は UC_RELAY_BACKEND で選ぶ（backend.mjs）：
//   node（既定）＝手元の中継（relay.mjs）と偽の UNIHUB（hub.mjs）。外へつながない
//   workers＝Workers＋Durable Objects の形の中継を、手元の wrangler dev で起こす（UC_WRANGLER に wrangler の bin/wrangler.js の道が要る）
//   remote＝外に置いた Workers の形の中継（置く・消すは UC_REMOTE_PROVIDER の「置く役」。fake＝手元の偽の相手）。
//     最初の返事に、線の入口の名前（host）と、TLS でつなぐか（secure）が付く。時計・形のまま渡す操作・偽の管理の HTTP の口は無い
// 標準入力の1行1件の JSON で操作する（試験の台本だけが使う）。返事は標準出力に1行1件。どちらの相手でも、同じ操作・同じ返事。
// 札の鍵は、起動のたびに作る合成の値（workers は UC_WORKERS_STATE のフォルダに残る。無ければ一時フォルダに置いて、終わるときに消す）。
// UC_HUB_STORE（node だけ）＝本人の部屋の台帳を残すファイル。UC_DEVICE_PAGE（手元の node・workers）＝端末のページ（開発用）を配るフォルダ。
// UC_MAX_TTL_MS＝札の最長の期限（既定 10 分。PC の札も同じ。開発で長くつなぐときだけ伸ばす）。
// UC_HELLO_WAIT_MS＝つないでから名乗るまで待つ時間（既定 10 秒）。UC_MAX_WAITING＝PC 1台あたり、名乗る前の線を同時に何本まで待つか（既定 16）。
// UC_PER_DAY＝偽の UNIHUB が、PC 1台あたり 1 日に受ける端末の登録の数（既定 20。長い通しが、登録の流れを最後まで動かすために増やす）。
// UC_CLOCK_LAG_MS（node だけ・試験だけ）＝中継と偽の UNIHUB の時計を、その分（ミリ秒）だけ遅らせる。PC の時計とのずれを作って、
//   札の期限の境目（中継は札を通し、PC が断る）を再現するのに使う。
// UC_PC_TICKET_FILE＝PC の札の送り元（本番では UNIHUB の別の線）の代わり。UC_PC_TICKET_PC（既定 pc-dev）の PC 用の札を作り、
//   {"ticket": …} の形で、起動のときと札の期限の半分ごとに書き直す（UNICREW の UNICREW_REMOTE_RELAY_DEV_TICKET_FILE に同じ道を渡す）。
//   書き直せなかったら、誤りの種類だけを標準エラーに1行出して、1 秒ごとにやり直す（札の値は出さない）。
// 標準入力が終わったら、そこまでに受け取った操作に返事をしてから、起こしたものを止めて終わる（終了コード 0）。
//   終わる前に、書いた返事が標準出力の先へ渡り終わるのを待つ。入力が終わって 10 秒たっても返事の終わらない操作があるときは、
//   標準エラーに1行出して、待たずに止め、誤り（終了コード 1）で終わる。
//   親が先にいなくなって返事を書けなくなったときも、起こしたものを止めてから、誤りで終わる。
//   {"id":1,"op":"pcTicket","pc":"pc-1"} / {"id":2,"op":"deviceTicket","pc":"pc-1","device":"…"} / {"id":3,"op":"conns","pc":"pc-1"}
//   {"id":4,"op":"log"} / {"id":5,"op":"quit"}
//   {"id":6,"op":"ownerRevoke","pc":"pc-1","device":"…"}（device を付けなければ全部）/ {"id":7,"op":"ownerRaw","pc":"pc-1","message":{…}}
//   {"id":8,"op":"jwks"}（PC へ渡す信頼の一覧）/ {"id":9,"op":"setLimits","pc":"pc-1","remote":true,"control":false}
//   {"id":10,"op":"enroll","pc":"pc-1","public":"<端末の公開鍵 base64url>","access":"view"}
//   {"id":11,"op":"rotatePrepare"} / {"id":12,"op":"rotatePromote"} / {"id":13,"op":"rotatePrune"}
//   {"id":14,"op":"registerPc","pc":"pc-1"}（workers だけ意味がある：偽の管理の口は、登録した PC にだけ札を出す。node では何もしない）
//   {"id":15,"op":"room","pc":"pc-1"}（部屋の様子を数だけ：つながっている端末の数。workers では、部屋がメモリへ起きた時刻 woke・
//     部屋が持っている線の数 lines と sockets・名乗る前の線の数 waiting も返す。node では null）
//   {"id":16,"op":"closeOf","conn":"a-1"}（その接続が閉じた理由を、中継の記録から引く。閉じた跡が無ければ null）
import { createInterface } from "node:readline";
import { renameSync, writeFileSync } from "node:fs";
import { startBackend } from "./backend.mjs";

const n = (name) => (process.env[name] ? Number(process.env[name]) : undefined);
const maxTtl = n("UC_MAX_TTL_MS") ?? 10 * 60_000;
const capped = (name) => (n(name) === undefined ? undefined : Math.min(n(name), maxTtl));
const relay = await startBackend({
  port: n("UC_PORT") || undefined,
  perSec: n("UC_PER_SEC"),
  maxPerPc: n("UC_MAX_PER_PC"),
  helloWaitMs: n("UC_HELLO_WAIT_MS"),
  maxWaiting: n("UC_MAX_WAITING"),
  perDay: n("UC_PER_DAY"),
  lagMs: n("UC_CLOCK_LAG_MS"),
  maxTtlMs: maxTtl,
  storePath: process.env.UC_HUB_STORE || undefined,
  persist: process.env.UC_WORKERS_STATE || undefined,
  // 偽の管理の HTTP の口（信頼の一覧と札）。UC_HUB_HTTP=1 のときだけ開く。UC_HUB_TOKEN は札を取るときの合い言葉（合成の値）
  hubHttp: process.env.UC_HUB_HTTP === "1",
  hubToken: process.env.UC_HUB_TOKEN || undefined,
  // 札の長さ（偽の管理の /hub/pc-ticket・/hub/device-ticket）と、端末のページ（開発用）を配るフォルダ。どれも指定したときだけ
  hubTicketTtl: capped("UC_PC_TICKET_TTL_MS"),
  hubDeviceTicketTtl: capped("UC_DEVICE_TICKET_TTL_MS"),
  pageDir: process.env.UC_DEVICE_PAGE || undefined,
});
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
// 終わる前に、書いた返事が標準出力の先へ渡り終わるのを待つ。パイプへの書き込みは、Windows 以外では後から行われるので、
// 待たずに process.exit すると最後の返事が欠ける。5 秒たっても渡り切らない・書けないときは、誤りで終わる
const finish = async (code) => {
  const sent = await Promise.race([
    new Promise((done) => process.stdout.write("", (e) => done(!e))),
    new Promise((done) => setTimeout(() => done(false), 5_000)),
  ]);
  if (!sent) process.stderr.write("標準出力へ書いた返事を、最後まで渡せなかった\n");
  process.exit(sent ? code : 1);
};
const ticketFile = process.env.UC_PC_TICKET_FILE;
let ticketTimer = null;
let closing = null;
if (ticketFile) {
  const pc = process.env.UC_PC_TICKET_PC || "pc-dev";
  const ttl = Math.min(n("UC_PC_TICKET_TTL_MS") ?? 5 * 60_000, maxTtl);
  const every = Math.max(1_000, Math.floor(ttl / 2));
  const write = async () => {
    // 一時ファイルに書いてから名前を替える（UNICREW が半端な中身を読まない）
    writeFileSync(ticketFile + ".tmp", JSON.stringify({ ticket: await relay.pcTicket({ pc, ttl }) }));
    renameSync(ticketFile + ".tmp", ticketFile);
  };
  try {
    await write();
  } catch {
    // 最初の1回を書けないなら始めない。起こしたもの（workers なら wrangler）を残さずに、誤りで終わる
    try {
      await relay.close();
    } catch {
      process.stderr.write("中継の片付けに失敗した。配置が残っていないか確認してください\n");
    }
    process.stderr.write("最初の札を保存できませんでした\n");
    await finish(1);
  }
  // 書き直せなかったことを黙って流さない（PC は古い札のまま、期限が切れてつなぎ直せなくなる）。
  // 出すのは誤りの種類だけ（札の値は出さない）。同じ種類が続くあいだは1回だけ出して、1 秒ごとにやり直す
  let failing = null;
  const again = (ms) => {
    if (!closing) ticketTimer = setTimeout(tick, ms);
  };
  const tick = async () => {
    try {
      await write();
      if (failing) process.stderr.write("PC の札のファイルを書き直せるようになった\n");
      failing = null;
      again(every);
    } catch (e) {
      const why = String(e?.code ?? e?.name ?? "error");
      if (!closing && why !== failing) process.stderr.write(`PC の札のファイルを書き直せなかった（${why}）。1 秒ごとにやり直す\n`);
      failing = why;
      again(1_000);
    }
  };
  again(every);
}
// 外に置いた相手（remote）のときだけ、線の入口の名前と、TLS でつなぐか、入口が落ち着くまでの様子を足す（127.0.0.1 の相手では、口の番号だけで足りる）
out({
  ready: true,
  port: relay.port,
  pid: process.pid,
  backend: relay.backend,
  ...(relay.host ? { host: relay.host, secure: relay.secure, provider: relay.provider, settled: relay.settled } : {}),
});

const ops = {
  pcTicket: (m) => relay.pcTicket(m),
  deviceTicket: (m) => relay.deviceTicket(m),
  forgedTicket: (m) => relay.forgedTicket(m),
  registerPc: async (m) => {
    await relay.registerPc(m.pc);
    return true;
  },
  conns: (m) => relay.conns(m.pc),
  // 部屋の様子（数だけ）。長い通しが、何もしないあいだに部屋がメモリから降りて起き直した回数を数えるのに使う
  room: async (m) => {
    const r = relay.room ? await relay.room(m.pc) : null;
    return { conns: await relay.conns(m.pc), woke: r?.woke ?? null, sockets: r?.sockets ?? null, lines: r?.lines ?? null, waiting: r?.waiting ?? null };
  },
  ownerRevoke: (m) => relay.ownerRevoke(m),
  ownerRaw: (m) => relay.ownerRaw(m),
  ownerSigned: (m) => relay.ownerSigned(m),
  ownerState: (m) => relay.ownerState(m),
  jwks: () => relay.hub.jwks(),
  setLimits: (m) => relay.hub.setLimits(m),
  enroll: (m) => relay.hub.enroll(m),
  rotatePrepare: () => relay.hub.rotate.prepare(),
  rotatePromote: () => relay.hub.rotate.promote(),
  rotatePrune: () => relay.hub.rotate.prune(),
  hubState: (m) => relay.hub.state(m.pc),
  counts: () => relay.counts(),
  log: () => relay.logLines(),
  // その接続が閉じた理由（中継の記録から）。長い通しが、閉じたことだけでなく「なぜ閉じたか」を確かめるのに使う
  // （期限切れで閉じたのを、取り消しで閉じたと読み違えない）。閉じた跡が無ければ null
  closeOf: (m) => relay.closeOf(m.conn),
};
const shutdown = () => {
  // 同期の例外も非同期の失敗も、配置側の詳細を出さず、終了コードで親に伝える。
  closing ??= Promise.resolve().then(() => relay.close()).then(() => true, () => {
    process.stderr.write("中継の片付けに失敗した。配置が残っていないか確認してください\n");
    return false;
  });
  if (ticketTimer) clearTimeout(ticketTimer);
  return closing;
};
// 親（試験）が先にいなくなると、標準出力・標準エラーへ書けなくなる（EPIPE）。聞き手がいないと、その場で落ちて、起こしたものを止める処理に届かない
// （workers の形で測ると、wrangler は自分で終わったが、作業の場所が残った）。標準出力へ書けなくなったら、起こしたものを止めてから誤りで終わる。
// 標準エラーへ書けないことは、知らせる相手がいないので流す
process.stdout.on("error", () => shutdown().finally(() => process.exit(1)));
process.stderr.on("error", () => {});
// 親（試験）が先に終わったら、起こしたもの（workers なら wrangler）を残さない。
// 入力が終わっても、そこまでに受け取った操作には返事をしてから終わる（下の読み取りが終わったところで止める）。
// 返事が 10 秒たっても終わらない操作があるときだけ、待たずに止める。ふつうの終わりと見分けられるように、標準エラーに1行出して、誤りで終わる
let answered = false;
process.stdin.on("end", () => {
  setTimeout(() => {
    // 受け取った操作には全部返事をして、止めている途中なら、下の終わり方に任せる
    if (answered) return;
    process.stderr.write("入力が終わって 10 秒たっても、返事の終わらない操作がある。待たずに止めて、誤りで終わる\n");
    shutdown().finally(() => finish(1));
  }, 10_000);
});
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    continue;
  }
  if (m?.op === "quit") {
    // 止めてから返事をして、読み取りを抜ける（終わり方は下の1か所）
    const ok = await shutdown();
    out({ id: m.id, ok, value: ok });
    break;
  }
  const op = ops[m?.op];
  if (!op) {
    out({ id: m?.id ?? null, ok: false, error: "知らない操作" });
    continue;
  }
  try {
    out({ id: m.id, ok: true, value: await op(m) });
  } catch (e) {
    out({ id: m.id, ok: false, error: String(e?.message ?? e) });
  }
}
// 入力が終わった・quit を受け取った（受け取った操作には、上で全部返事をした）
answered = true;
await finish((await shutdown()) ? 0 : 1);
