// 試験用の端末役：端末のページと同じ部品（接続の進め方・表示の組み立て直し・WebAssembly の Noise）を、node で動かす。
// 使い方:
//   node cli.mjs <build.mjs の出力先> keys <鍵のファイル>   … 鍵が無ければ作り、公開鍵と端末の番号を出す
//   node cli.mjs <build.mjs の出力先> run  <鍵のファイル>   … つなぐ。環境変数 UC_RELAY_PORT・UC_PC・UC_PC_PUBLIC・UC_CONV・UC_TOKEN
// run のあいだは、標準入力の 1 行＝1 つの命令、標準出力の 1 行＝1 つの JSON。
//   wait <head|phase|notice|control|lines> <値>   … その状態になるまで待って、状態を出す（10 秒で時間切れ）
//   cmd <send|stop|approve|deny> <番号。@stamp＝いまの表示の印> [文]   … 命令を送って結果を出す
//   drop   … 線を閉じる（つなぎ直しを確かめる）
//   status / quit
// 鍵のファイルは試験の道具のためのもの（合成の値）。本番の鍵を置かない。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [out, mode, keyFile] = process.argv.slice(2);
const core = await import(pathToFileURL(join(out, "device-core.mjs")).href);
const noise = await import(pathToFileURL(join(out, "uc_device_noise.mjs")).href);
noise.initSync({ module: readFileSync(join(out, "uc_device_noise_bg.wasm")) });
const print = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

function keys() {
  if (!existsSync(keyFile)) {
    const pair = noise.generateKeypair();
    writeFileSync(keyFile, JSON.stringify({ private: core.encodeBase64Url(pair.privateKey()), public: core.encodeBase64Url(pair.publicKey()) }));
    pair.free();
  }
  const raw = JSON.parse(readFileSync(keyFile, "utf8"));
  return { privateKey: core.decodeBase64Url(raw.private), publicKey: core.decodeBase64Url(raw.public) };
}

const k = keys();
const device = core.deviceIdFor(k.publicKey);
if (mode === "keys") {
  print({ public: core.encodeBase64Url(k.publicKey), device });
  process.exit(0);
}

const port = Number(process.env.UC_RELAY_PORT);
const pc = process.env.UC_PC;
const token = process.env.UC_TOKEN ?? "";
let socket = null;
/** 表示の番号（head）が進んだ順（重なり・後戻りが無いことを試験が見る） */
const heads = [];
let opens = 0;
let deskState = "";
const host = {
  ...(mode === "desk" && { desk(msg) {
    deskState = msg.t;
    if (msg.t === "ready") session.deskWatch({ t:"watch", on:[{ ch:"desk", sub:"hello" }] });
  } }),
  noise: (privateKey, remotePublic, prologue) => new noise.Initiator(privateKey, remotePublic, prologue),
  open() {
    opens += 1;
    // 道の名前に、つなぐ先の PC の番号を入れる（中継は道の名前で、その PC の部屋を選ぶ）
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${pc}`);
    socket = ws;
    ws.onopen = () => { if (socket === ws) session.opened(); };
    ws.onmessage = (e) => { if (socket === ws && typeof e.data === "string") session.message(e.data); };
    ws.onclose = (e) => { if (socket === ws) { socket = null; session.closed(e.code, e.reason); } };
    ws.onerror = () => {};
  },
  send(text) { if (socket?.readyState === 1) socket.send(text); },
  close() { const ws = socket; socket = null; ws?.close(); },
  async ticket() {
    const res = await fetch(`http://127.0.0.1:${port}/hub/device-ticket?pc=${pc}&device=${device}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error("ticket");
    return (await res.json()).ticket;
  },
  now: () => Date.now(),
  random: () => Math.random(),
  uuid: () => crypto.randomUUID(),
  changed() {
    const head = session?.conv.head ?? 0;
    if (head !== heads.at(-1)) heads.push(head);
  },
};
const session = new core.DeviceSession({ pc, pcPublic: core.decodeBase64Url(process.env.UC_PC_PUBLIC), device, privateKey: k.privateKey, conv: process.env.UC_CONV }, host);
const status = () => {
  const view = session.conv.view;
  return {
    phase: session.phase,
    notice: session.notice ?? "none",
    head: session.conv.head,
    control: session.canControl ? "yes" : session.controlKnown ? "no" : "unknown",
    lines: view?.lines.length ?? 0,
    last: view?.lines.at(-1)?.text ?? null,
    stamp: view?.stamp ?? null,
    question: view?.question?.id ?? null,
    heads,
    opens,
    deskState,
  };
};
const timer = setInterval(() => session.tick(), 100);
session.start();

async function waitFor(what, want) {
  const until = Date.now() + 10_000;
  for (;;) {
    const s = status();
    const now = what === "head" ? s.head >= Number(want) : what === "lines" ? s.lines === Number(want) : String(s[what]) === want;
    if (now) return { ok: true, ...s };
    if (Date.now() > until) return { ok: false, timeout: `${what} ${want}`, ...s };
    await new Promise((r) => setTimeout(r, 20));
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const [op, a, b, ...rest] = line.trim().split(" ");
  if (op === "wait") print(await waitFor(a, b));
  else if (op === "desk") print({ outcome:await session.deskDo(a, {op:"chat.start",args:{team:"auto",level:"ask",text:"作業を分担"}}) });
  else if (op === "cmd") {
    const job = b === "@stamp" ? session.conv.view?.stamp : b === "@question" ? session.conv.view?.question?.id : b;
    print({ outcome: await session.command(a, job ?? "", rest.length ? rest.join(" ") : undefined) });
  } else if (op === "drop") {
    socket?.close();
    print({ ok: true });
  } else if (op === "status") print({ ok: true, ...status() });
  else if (op === "quit") break;
  else print({ ok: false, why: "op" });
}
clearInterval(timer);
session.stop();
process.exit(0);
