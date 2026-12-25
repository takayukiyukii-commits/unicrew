// Workers＋Durable Objects の形の中継を、手元の wrangler dev（中身は workerd）で起こして操作する道具。
// backend.mjs が UC_RELAY_BACKEND=workers のときに使う（試験 relay.test.mjs・workers.test.mjs と、開発用の relay-server.mjs）。
// 127.0.0.1 だけ・費用 0・ログインなし・外へ出さない（wrangler の利用状況の送信も止める）。
// wrangler はこのリポジトリの依存に入れていない。UC_WRANGLER に、別の場所へ入れた wrangler の bin/wrangler.js の道を渡す。
// 鍵は、起動のたびに鍵の部屋が作る合成の値（--persist-to のフォルダに残る。フォルダを消せば消える）。
// wrangler の作業用のファイル（.wrangler）は、リポジトリの中に作らせない：設定の写しを状態のフォルダの中に置き、そこを作業の場所にする。
// 作業の場所は、起動のたびに新しい名前で作り、終わるときに自分が作ったそのフォルダだけを消す（前からあるフォルダには触らない）。
// 道（UC_WRANGLER・UC_WORKERS_TMP・状態のフォルダ）は、始めに絶対の道にする（wrangler は作業の場所へ移って動くため）。
// 置く設定の読み方・渡す値・操作の口の呼び方は relay-client.mjs（外に置いた中継を相手にする remote.mjs と同じもの）。
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { baseConfig, limitVars, relayClient } from "./relay-client.mjs";

function freePort() {
  return new Promise((done, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
}

/**
 * 手元の wrangler dev を1本起こす：置く設定（wrangler.jsonc）と、渡された値（vars）だけで動かす。
 * 起きるのは待たない（呼び手が waitUp に、自分の確かめ方を渡して待つ）。
 * @param {{ vars: Record<string, string>, port?: number, persist?: string, pageDir?: string }} o
 *   persist＝状態を残すフォルダ（渡さなければ一時フォルダを作り、stop で消す）
 */
export async function launchDev(o) {
  if (!process.env.UC_WRANGLER) throw new Error("UC_WRANGLER（wrangler の bin/wrangler.js の道）が要る");
  const wrangler = resolve(process.env.UC_WRANGLER);
  const port = o.port || (await freePort());
  const base = resolve(process.env.UC_WORKERS_TMP || tmpdir());
  mkdirSync(base, { recursive: true });
  const temp = o.persist ? null : mkdtempSync(join(base, "uc-workers-"));
  const persist = o.persist ? resolve(o.persist) : temp;
  mkdirSync(persist, { recursive: true });
  // wrangler は、設定ファイルのあるフォルダに作業用のファイル（.wrangler。束ねた台本・控え）を作る。
  // 設定の写し（入口の台本を絶対の道で指したもの）を状態のフォルダの中に置いて、そこを作業の場所にする。
  // 作業の場所は毎回べつの名前で作り、終わるときにそれだけを消す（状態のフォルダに前からある物は、名前が似ていても消さない）
  const project = mkdtempSync(join(persist, "wrangler-project-"));
  const config = baseConfig();
  // 既定の配置設定にはページを入れない。手元用の設定でだけ Worker が先に名前・種類を照合する。
  if (o.pageDir) config.assets = { binding: "DEVICE_PAGE", directory: resolve(o.pageDir), html_handling: "none", run_worker_first: true };
  writeFileSync(join(project, "wrangler.json"), JSON.stringify(config));
  const args = [wrangler, "dev", "--config", join(project, "wrangler.json"), "--port", String(port), "--ip", "127.0.0.1", "--inspector-port", "0", "--show-interactive-dev-session=false", "--persist-to", persist];
  for (const [k, v] of Object.entries(o.vars)) args.push("--var", `${k}:${v}`);
  const child = spawn(process.execPath, args, {
    cwd: project,
    // 外へ出すもの・余計に開くものを止める：利用状況の送信／版の確かめ（題字を出さなければ問い合わせない）／
    // 接続元の情報の取り寄せ（cf.json。既定では Cloudflare から取り寄せて、接続元の地域・郵便番号・緯度経度の入った控えを作業の場所に残す）／
    // 保存場所をのぞく口と、通信の控え（/cdn-cgi/local/explorer。Durable Objects の保存場所へ問い合わせる口がある＝鍵の部屋も同じ並び）
    env: {
      ...process.env,
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_HIDE_BANNER: "true",
      CLOUDFLARE_CF_FETCH_ENABLED: "false",
      // 万一取り寄せたときも、控えの置き場所は作業の場所の中（リポジトリの中に置かせない）
      CLOUDFLARE_CF_FETCH_PATH: join(project, "cf.json"),
      WRANGLER_CACHE_DIR: join(project, "cache"),
      X_LOCAL_EXPLORER: "false",
      X_LOCAL_OBSERVABILITY: "false",
      CI: "1",
      FORCE_COLOR: "0",
      WRANGLER_LOG_PATH: join(persist, "wrangler-logs"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  const exited = new Promise((done) => child.once("exit", done));

  async function stop() {
    if (child.exitCode === null) {
      // wrangler は workerd を子に持つ。自分が起こしたこの1本を、子ごと止める（番号で指す。名前では止めない）
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else child.kill("SIGTERM");
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    }
    try {
      // 一時フォルダは丸ごと消す。渡された状態のフォルダは残し、その中の wrangler の作業の場所だけを消す
      rmSync(temp ?? project, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
    } catch {
      // 消せなかったフォルダは残す（中身は合成の値だけ）
    }
  }

  /** 起きるのを待つ：test が true を返すまで。wrangler が終わった・時間までに起きないときは誤り（止めて片付けるのは呼び手） */
  async function waitUp(test, ms = 90_000) {
    const until = Date.now() + ms;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`wrangler dev が終わった\n${output.slice(-2000)}`);
      try {
        if (await test()) return;
      } catch {
        // まだ
      }
      if (Date.now() > until) throw new Error(`wrangler dev が起きない\n${output.slice(-2000)}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  /** wrangler と workerd が画面に出した文字 */
  return { port, pid: child.pid, persist, project, output: () => output, waitUp, stop };
}

/**
 * @param {{ port?: number, relayId?: string, now?: number, persist?: string, owner?: string,
 *   perSec?: number, maxPerPc?: number, perDay?: number, keep?: number, maxTtlMs?: number, helloWaitMs?: number, maxWaiting?: number,
 *   hubHttp?: boolean, hubToken?: string, hubTicketTtl?: number, hubDeviceTicketTtl?: number, keys?: boolean, control?: boolean | "admin" }} [o]
 *   now＝時計を止めて始める値（advance で進める）。persist＝状態を残すフォルダ（渡さなければ一時フォルダを作り、close で消す）
 *   keys: false＝札の鍵を作らせない。control: false＝試験の操作の口も開けない（何も足さない素の形。返すのは port・output・close だけ）
 *   control: "admin"＝管理の代わりの口だけを開ける（外に置いて試すときと同じ置き方）。時計は止められず、
 *   札は登録済みの PC にだけ出て、中継・世代は選べず、形をそのまま PC へ渡す操作（ownerRaw・ownerSigned）は断られる
 */
export async function startWorkers(o = {}) {
  if (!process.env.UC_WRANGLER) throw new Error("UC_WRANGLER（wrangler の bin/wrangler.js の道）が要る");
  const admin = o.control === "admin";
  if (admin && Number.isFinite(o.now)) throw new Error("管理の代わりの口では時計を止められない（now を渡さない）");
  const relayId = o.relayId ?? "relay-0";
  const control = o.control !== false;
  const devToken = randomBytes(18).toString("base64url");
  const vars = limitVars(o, relayId);
  if (control) Object.assign(vars, { DEV_CONTROL: admin ? "admin" : "1", DEV_TOKEN: devToken });
  if (o.keys !== false) vars.DEV_KEYS = "1";
  if (o.hubHttp) vars.HUB_HTTP = "1";
  if (o.hubToken) vars.HUB_TOKEN = o.hubToken;
  const dev = await launchDev({ vars, port: o.port, persist: o.persist, pageDir: o.pageDir });
  const { port } = dev;
  const client = relayClient({ base: `http://127.0.0.1:${port}`, devToken, relayId, admin, owner: o.owner, now: o.now });
  // 起こしてから呼び手に渡すまでのあいだに失敗したら、起こしたもの（wrangler と workerd）を止め、作った作業の場所を消してから、その誤りを返す
  try {
    // 起きるのを待つ（試験の操作の口を開けていないときは、入口が返事をするまで）
    await dev.waitUp(control ? async () => (await client.op({ op: "ping" })) === true : async () => (await fetch(`http://127.0.0.1:${port}/`)).status === 404);
    if (control) await client.prepare();
  } catch (e) {
    await dev.stop();
    throw e;
  }
  const local = {
    backend: "workers",
    port,
    relayId,
    pid: dev.pid,
    persist: dev.persist,
    /** wrangler の作業の場所（状態のフォルダの中。試験が、外から取り寄せた控えが無いことを見る） */
    project: dev.project,
  };
  /** output＝wrangler と workerd が画面に出した文字（札・中身が出ていないことを確かめる） */
  if (!control) return { ...local, output: dev.output, close: dev.stop };
  return { ...local, ...client.api, output: dev.output, close: dev.stop };
}
