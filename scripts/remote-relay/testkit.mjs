// 中継の試験で使う、PC 役・端末役の線の道具（relay.test.mjs と workers/workers.test.mjs が使う）。
// PC 役と端末役は、中身の見えない d を運ぶだけの WebSocket の模擬。値はすべて合成。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { OWNER_TYP, trustFrom, verifyJws } from "./ticket.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 空いている口の番号を1つ（127.0.0.1） */
export function freePort() {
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
 * 中継サーバー（relay-server.mjs）を別のプロセスで起こす（試験用）。標準出力の1行1件の JSON と、標準エラーの文字を集める。
 * @param {{ env?: Record<string, string>, cwd?: string }} [o] env＝足す環境変数。cwd＝起こす場所（既定はリポジトリの根）
 */
export function spawnServer(o = {}) {
  const child = spawn(process.execPath, [join(HERE, "relay-server.mjs")], {
    cwd: o.cwd ?? join(HERE, "..", ".."),
    env: { ...process.env, ...(o.env ?? {}) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const out = [];
  const waiters = [];
  let err = "";
  let buf = "";
  const wake = () => {
    for (const w of [...waiters]) w();
  };
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        out.push(JSON.parse(line));
      } catch {
        // JSON でない行は数えない
      }
    }
    wake();
  });
  child.stderr.on("data", (d) => {
    err += d;
    wake();
  });
  child.stdin.on("error", () => {});
  // close＝子が終わり、標準出力と標準エラーを最後まで受け取ったあと（exit の時点では、まだ届いていない返事がありうる）
  const exitedP = new Promise((done) =>
    child.once("close", (code) => {
      done(code);
      wake();
    }),
  );
  /** 条件がそろうまで待つ（時間までにそろわなければ失敗） */
  const until = (test, ms, what) =>
    new Promise((resolve, reject) => {
      const look = () => {
        const v = test();
        if (!v) return false;
        cleanup();
        resolve(v);
        return true;
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`時間切れ（${what}）`));
      }, ms);
      const cleanup = () => {
        clearTimeout(timer);
        const k = waiters.indexOf(look);
        if (k >= 0) waiters.splice(k, 1);
      };
      if (!look()) waiters.push(look);
    });
  const exited = (ms = 60_000) => Promise.race([exitedP, new Promise((_, reject) => setTimeout(() => reject(new Error("終わらない")), ms).unref())]);
  return {
    pid: child.pid,
    /** 標準出力に出た JSON（出た順） */
    out,
    /** 標準エラーに出た文字 */
    err: () => err,
    write: (m) => child.stdin.write(JSON.stringify(m) + "\n"),
    end: () => child.stdin.end(),
    /** 読む側（標準出力・標準エラー）を閉じる。親が先にいなくなったのと同じ形（子は、次に書こうとした所で書けなくなる） */
    dropOutput() {
      child.stdout.destroy();
      child.stderr.destroy();
    },
    next: (pred, ms = 60_000) => until(() => out.find(pred), ms, "中継サーバーの返事"),
    errHas: (text, ms = 10_000) => until(() => err.includes(text), ms, `標準エラーに「${text}」`),
    exited,
    /** 止める：入力を終えて自分で終わるのを待ち（起こした wrangler も止める）、終わらなければ子ごと止める */
    async stop() {
      if (child.exitCode !== null) return;
      child.stdin.end();
      try {
        await exited(15_000);
      } catch {
        if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        else child.kill("SIGKILL");
        await Promise.race([exitedP, new Promise((r) => setTimeout(r, 5000))]);
      }
    },
  };
}

/** 中身の見えない1通の代わり（n バイトの合成の値を base64url にしたもの） */
export const sealed = (n) => randomBytes(n).toString("base64url");

/**
 * 札の期限の「上限」を、試験の側の時計（Date.now）と比べるときに足す余裕（ms）。
 * 札の期限は中継の側の時計で決まる。Workers の形では、その時計は別のプロセス（workerd）のもの。
 * Windows では、時計の刻みが粗い時に、Node の Date.now が workerd より数 ms 遅れる（2026-12-26 の実測で最大 16 ms ほど）。
 * 余裕が無いと、中継が正しくても「上限を超えた」と落ちる。上限そのもの（60 秒・90 秒）が外れる誤りは、この幅では通らない。
 */
export const CLOCK_SLACK_MS = 250;

/**
 * @param {{ slow?: number }} [o] slow＝待つ時間の倍率（Workers の形は別のプロセスなので、長めに取る）
 */
export function makeKit(o = {}) {
  const slow = o.slow ?? 1;

  /**
   * 届いた枠を順に受け取る道具。
   * closeTimeout＝閉じる知らせ（Close の枠）をやり取りしたあと、相手が通信そのものを閉じるのを待つ時間（ms。既定は ws の 30 秒）。
   * 過ぎたら、こちらから通信を閉じる（ブラウザも同じことをする）。相手が通信を閉じるのが遅い場面を確かめる試験だけが渡す
   */
  function open(port, path, { closeTimeout } = {}) {
    // port＝127.0.0.1 の口の番号。外に置いた相手（remote）は、線の入口（ws://… か wss://…）をそのまま渡す
    const base = typeof port === "string" ? port : `ws://127.0.0.1:${port}`;
    const ws = new WebSocket(`${base}${path}`, closeTimeout === undefined ? {} : { closeTimeout });
    const inbox = [];
    const waiters = [];
    let closed = null;
    const closedP = new Promise((resolve) => ws.on("close", (code, reason) => resolve((closed = { code, why: reason.toString() }))));
    ws.on("message", (data) => {
      const m = JSON.parse(data.toString("utf8"));
      inbox.push(m);
      for (const w of [...waiters]) w();
    });
    const c = {
      ws,
      inbox,
      closed: () => closed,
      /** 閉じるのを待つ。時間までに閉じなければ失敗にする（守りが外れたときに止まったままにしない） */
      whenClosed: (ms = 3000 * slow) =>
        Promise.race([closedP, new Promise((_, reject) => setTimeout(() => reject(new Error("閉じない")), ms).unref())]),
      send: (m) => ws.send(typeof m === "string" ? m : JSON.stringify(m)),
      /** 条件に合う枠を待つ（届いた順に1つ取り出す） */
      next(pred = () => true, ms = 3000 * slow) {
        return new Promise((resolve, reject) => {
          const look = () => {
            const i = inbox.findIndex(pred);
            if (i < 0) return false;
            const [m] = inbox.splice(i, 1);
            cleanup();
            resolve(m);
            return true;
          };
          const timer = setTimeout(() => {
            cleanup();
            reject(new Error("時間切れ"));
          }, ms);
          const w = () => look();
          const cleanup = () => {
            clearTimeout(timer);
            const k = waiters.indexOf(w);
            if (k >= 0) waiters.splice(k, 1);
          };
          if (!look()) waiters.push(w);
        });
      },
      /** 条件に合う枠が n 個そろうまで待つ */
      async count(pred, n, ms = 3000 * slow) {
        const end = Date.now() + ms;
        while (inbox.filter(pred).length < n) {
          if (Date.now() > end) throw new Error(`時間切れ（${inbox.filter(pred).length}/${n}）`);
          await new Promise((r) => setTimeout(r, 5));
        }
        return inbox.filter(pred).length;
      },
    };
    return new Promise((resolve, reject) => {
      ws.once("open", () => resolve(c));
      ws.once("error", reject);
    });
  }

  /** PC 役：/pc/<PC の番号> へつないで名乗る */
  async function pcOf(relay, pc, devices, more = {}) {
    const p = await open(relay.wsBase ?? relay.port, `/pc/${pc}`);
    p.send({ t: "register", ticket: await relay.pcTicket({ pc }), gen: 0, devices, ...more });
    await p.next((m) => m.t === "registered");
    return p;
  }

  /** 端末役：/ws/<PC の番号> へつないで名乗る */
  async function deviceOf(relay, connId, ticket, pc = "pc-1") {
    const d = await open(relay.wsBase ?? relay.port, `/ws/${pc}`);
    d.send({ t: "hello", connId, ticket });
    const hello = await d.next((m) => m.t === "hello");
    return { d, hello };
  }

  /** 本人の部屋の知らせ：署名（jws）が管理の鍵で通り、中身が外側の値と同じことを確かめ、外側の値を返す */
  async function ownerMsg(relay, pc, m) {
    const { jws, ...outer } = m;
    const v = verifyJws(trustFrom(await relay.hub.jwks()), jws, OWNER_TYP);
    assert.ok(v.ok, "本人の部屋の知らせに署名が無い・通らない");
    assert.deepEqual(v.payload, { pc, ...outer }, "署名の中身と外側の値が違う");
    return outer;
  }

  const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms * slow));

  return { open, pcOf, deviceOf, ownerMsg, settle };
}
