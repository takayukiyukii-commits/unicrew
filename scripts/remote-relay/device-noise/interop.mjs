// 端末側の Noise（WebAssembly）を、行ごとの受け答えで動かす（試験用。tests/interop.rs が PC 役になって呼ぶ）。
// 使い方: node interop.mjs <wasm-bindgen の出力のフォルダ>
// 1 行＝「命令 16進 16進」。返事＝「ok 16進」か「err 理由」。鍵はこのプロセスの中で作り、秘密鍵は外へ出さない。
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dir = process.argv[2];
const m = await import(pathToFileURL(join(dir, "uc_device_noise.js")).href);
m.initSync({ module: readFileSync(join(dir, "uc_device_noise_bg.wasm")) });

const hex = (b) => Buffer.from(b).toString("hex");
const un = (s) => new Uint8Array(Buffer.from(!s || s === "-" ? "" : s, "hex"));
const out = (s) => process.stdout.write(`${s}\n`);
let keys = null;
let session = null;

for await (const line of createInterface({ input: process.stdin })) {
  const [op, a, b] = line.trim().split(" ");
  try {
    if (op === "keys") {
      keys = m.generateKeypair();
      out(`ok ${hex(keys.publicKey())}`);
    } else if (op === "start") {
      session = new m.Initiator(keys.privateKey(), un(a), un(b));
      out(`ok ${hex(session.first())}`);
    } else if (op === "finish") {
      session.finish(un(a));
      out("ok -");
    } else if (op === "echo") {
      // 開けて、各バイトを 0x5a でひっくり返したものを暗号化して返す（両向きを 1 往復で確かめる）
      out(`ok ${hex(session.seal(session.open(un(a)).map((x) => x ^ 0x5a)))}`);
    } else if (op === "open") {
      out(`ok ${hex(session.open(un(a))) || "-"}`);
    } else if (op === "seal") {
      out(`ok ${hex(session.seal(un(a)))}`);
    } else if (op === "quit") {
      break;
    } else out("err op");
  } catch (e) {
    out(`err ${typeof e?.message === "string" ? e.message : "x"}`);
  }
}
// 入力の口が開いたままだと node が終わらないので、ここで終える
process.exit(0);
