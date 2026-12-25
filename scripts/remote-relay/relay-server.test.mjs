// 中継サーバー（relay-server.mjs）の終わり方の試験。中継・標準入出力・終了・時計を代役にして、台本をメモリの中で読み込む。
// 本物のプロセスだけでは見張れない所を見る：Windows では、パイプへの書き込みがその場で終わるので、
// 「返事が渡り終わる前に終わる」が起きない（ほかの OS では起きる）。ここでは、代役の書き込みを遅らせる・終わらせない・誤りにする。
// 動かし方：node --experimental-vm-modules --test scripts/remote-relay/relay-server.test.mjs
//   --experimental-vm-modules が無いときは、台本を読み込めないので「判定不能」として飛ばす（合格に数えない）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Readable, Writable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// --experimental-vm-modules が無い node では、この2つは無い（名前で読み込むと、試験のファイルごと読めなくなる）
const { SourceTextModule, SyntheticModule, createContext } = vm;
const need = SourceTextModule ? {} : { skip: "判定不能：node に --experimental-vm-modules を付けて流す" };
const code = readFileSync(fileURLToPath(new URL("./relay-server.mjs", import.meta.url)), "utf8");
const line = (m) => JSON.stringify(m) + "\n";
const conns = (n) => Array.from({ length: n }, (_, i) => line({ id: i + 1, op: "conns", pc: "pc-1" })).join("");
/** 代役の時計の速さ（10 倍：10 秒の非常停止＝1 秒、5 秒の待ち切り＝0.5 秒） */
const SPEED = 10;

/**
 * 台本を1回流して、「終わる」と言った時点（process.exit を最初に呼んだ時点）の様子を返す。
 * @param {{ input: string, write?: "now" | "slow" | "never" | "broken", hang?: boolean }} o
 *   write＝起動の知らせのあとの書き込みの終わり方。now＝その場／slow＝25ms 後／never＝終わらない（読む側が受け取らない）／broken＝誤りになる（読む側がいない）
 *   hang＝返事の終わらない操作にする
 * @returns {Promise<{ status: number, replies: unknown[], pendingBytes: number, closed: number, err: string, crashed: boolean } | null>}
 *   replies＝渡り終わった返事の番号（起動の知らせは "ready"）。closed＝中継を止めた回数。crashed＝本物の node なら落ちる所（聞き手のいない誤り）に来た
 */
async function runServer(o) {
  const write = o.write ?? "now";
  const replies = [];
  let err = "";
  let closed = 0;
  let seen = null;
  const stdout = new Writable({
    write(chunk, _enc, cb) {
      const done = () => {
        if (String(chunk).length) replies.push(JSON.parse(String(chunk)).id ?? "ready");
        cb();
      };
      if (!replies.length || write === "now") done();
      else if (write === "slow") setTimeout(done, 25);
      else if (write === "broken") {
        // 本物の node は、聞き手のいない error で落ちる（終了コード 1。止める処理には届かない）。聞き手がいれば、誤りを渡す
        if (stdout.listenerCount("error") === 0) seen ??= { status: 1, replies: [...replies], pendingBytes: 0, closed, err, crashed: true };
        else cb(Object.assign(new Error("EPIPE"), { code: "EPIPE" }));
      }
      // never＝呼び返さない
    },
  });
  const context = createContext({
    process: {
      env: {},
      stdin: Readable.from([o.input]),
      stdout,
      stderr: { write: (s) => ((err += s), true), on() {} },
      exit(status) {
        seen ??= { status, replies: [...replies], pendingBytes: stdout.writableLength, closed, err, crashed: false };
      },
    },
    setTimeout: (f, ms) => setTimeout(f, ms / SPEED).unref(),
    clearTimeout,
  });
  const mocks = {
    "node:readline": { createInterface },
    "node:fs": { renameSync: assert.fail, writeFileSync: assert.fail },
    "./backend.mjs": {
      startBackend: async () => ({
        backend: "node",
        port: 0,
        conns: () => (o.hang ? new Promise(() => {}) : Promise.resolve(0)),
        close: async () => {
          closed += 1;
        },
      }),
    },
  };
  const main = new SourceTextModule(code, { context });
  await main.link((name) => {
    const mock = mocks[name];
    assert.ok(mock, `代役の無い読み込み：${name}`);
    return new SyntheticModule(
      Object.keys(mock),
      function () {
        for (const [k, v] of Object.entries(mock)) this.setExport(k, v);
      },
      { context },
    );
  });
  let broken = null;
  main.evaluate().catch((e) => (broken = e));
  for (let i = 0; i < 500 && !seen && !broken; i += 1) await new Promise((r) => setTimeout(r, 10));
  if (broken) throw broken;
  return seen;
}

test("中継サーバーの終わり方：入力が終わっても・quit を受けても、書いた返事が全部渡り終わってから、終了コード 0 で終わる（書き込みが遅くても）", need, async () => {
  const quit = conns(3) + line({ id: 4, op: "quit" });
  for (const [name, input] of [["入力の終わり", conns(4)], ["quit", quit]]) {
    for (const write of ["now", "slow"]) {
      const r = await runServer({ input, write });
      assert.deepEqual(r, { status: 0, replies: ["ready", 1, 2, 3, 4], pendingBytes: 0, closed: 1, err: "", crashed: false }, `${name}・${write}`);
    }
  }
});

test("中継サーバーの終わり方：返事の終わらない操作があるときは、10 秒で待つのをやめ、起こしたものを止め、標準エラーに知らせて、終了コード 1 で終わる", need, async () => {
  const r = await runServer({ input: conns(2), hang: true });
  assert.deepEqual([r.status, r.replies, r.closed, r.crashed], [1, ["ready"], 1, false]);
  assert.match(r.err, /返事の終わらない操作がある/);
});

test("中継サーバーの終わり方：読む側が受け取らないときは、5 秒で待つのをやめ、標準エラーに知らせて、終了コード 1 で終わる", need, async () => {
  const r = await runServer({ input: conns(4), write: "never" });
  assert.deepEqual([r.status, r.replies, r.closed, r.crashed], [1, ["ready"], 1, false]);
  assert.ok(r.pendingBytes > 0);
  assert.match(r.err, /最後まで渡せなかった/);
});

test("中継サーバーの終わり方：読む側がいなくなって書けなくなっても、落ちずに、起こしたものを止めてから、終了コード 1 で終わる", need, async () => {
  const r = await runServer({ input: conns(2), write: "broken" });
  assert.deepEqual([r.status, r.replies, r.closed, r.crashed], [1, ["ready"], 1, false]);
});
