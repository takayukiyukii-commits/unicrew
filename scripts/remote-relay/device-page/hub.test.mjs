// 組み立てた配布用モジュールと既存の wasm で、ページを開き直したときの動作を検査する。
// node hub.test.mjs <device-page/build.mjs の出力先>。接続相手も保存先もこのプロセス内だけ。
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
const source = pathToFileURL(resolve(process.argv[2], "relay.mjs"));
globalThis.fetch = async url => {
  assert.ok(String(url) === new URL("uc_device_noise_bg.wasm", source).href);
  return new Response(await readFile(new URL("uc_device_noise_bg.wasm", source)), {
    headers: { "Content-Type": "application/wasm" },
  });
};
globalThis.window = new EventTarget();
globalThis.document = Object.assign(new EventTarget(), { hidden: false, visibilityState: "visible" });
const { createDevice } = await import(source.href);
function storage() {
  let value;
  return {
    access: async candidate => {
      if (!value && candidate) value = structuredClone(candidate);
      return structuredClone(value);
    },
    read: () => value,
    clear: () => { value = undefined; },
  };
}


test("配る2つのファイルに入っている部品の許諾文が、一緒に出ている", async () => {
  const text = await readFile(new URL("licenses.txt", source), "utf8");
  // wasm に入る Rust の部品と、relay.mjs に入る npm の部品（@noble/hashes）
  for (const name of ["snow", "curve25519-dalek", "subtle", "chacha20poly1305", "wasm-bindgen", "@noble/hashes"]) assert.ok(text.includes(`\n- ${name} `), name);
  // 一覧の番号と許諾文が1対1でそろい、最後の行まである
  const [list, ...notices] = text.split("\n" + "=".repeat(72) + "\n");
  assert.equal(notices.pop(), `End of notices (${notices.length})\n`);
  notices.forEach((notice, i) => assert.ok(notice.startsWith(`[${i + 1}]\n\n`) && notice.trim() !== `[${i + 1}]`, String(i + 1)));
  const listed = [...list.matchAll(/^- .+ \[([\d, ]+)\]$/gm)].flatMap((line) => line[1].split(", ").map(Number));
  assert.deepEqual([...new Set(listed)].sort((a, b) => a - b), notices.map((_, i) => i + 1));
  assert.equal(list.match(/^- /gm).length, list.match(/^- .+ \[[\d, ]+\]$/gm).length);
  assert.match(notices.join(""), /Paul Miller/);
  // 選んでいない選択肢の部品は、入っていないので載せない
  for (const name of ["ring", "p256"]) assert.ok(!text.includes(`\n- ${name} `), name);
  assert.match(text, /Redistribution and use in source and binary forms/);
  assert.match(await readFile(source, "utf8"), /^\/\*! UNICREW \(Apache-2\.0\).*\/unicrew-relay\/licenses\.txt \*\//);
});

test("未登録の確認だけでは鍵を作らず、再表示では同じ鍵、忘れた後は別の鍵", async () => {
  const saved = storage();
  const before = await createDevice("ja", saved.access, true);
  assert.ok(before === null && !saved.read());
  const first = await createDevice("ja", saved.access);
  const id = first.device;
  first.dispose();
  const next = await createDevice("en", saved.access, true);
  assert.ok(next && next.device === id);
  next.dispose();
  saved.clear();
  const other = await createDevice("ja", saved.access);
  assert.ok(other.device !== id);
  other.dispose();
});

test("2画面で同時に登録準備しても一方の鍵を採用する。平文を保存せず、壊れた保存物を勝手に置換しない", async () => {
  const saved = storage();
  const [a,b] = await Promise.all([createDevice("ja",saved.access),createDevice("en",saved.access)]);
  assert.ok(a.device === b.device);
  const record = saved.read();
  assert.deepEqual(Object.keys(record).sort(), ["iv","key","publicKey","sealed"]);
  assert.ok(!record.key.extractable && record.key.algorithm.name === "AES-GCM");
  assert.equal(record.iv.byteLength,12);
  assert.equal(record.sealed.byteLength,48);
  a.dispose(); b.dispose();
  record.sealed = new ArrayBuffer(2);
  await assert.rejects(createDevice("ja",saved.access));
  assert.equal(saved.read().sealed.byteLength,2);
});

test("保存拒否時に未保存の鍵で登録しない", async () => {
  await assert.rejects(createDevice("en",async () => { throw new Error("storage"); }));
});

test("裏で切れたら画面復帰ですぐ再試行し、裏のまま・停止後は起こさない", async () => {
  const saved = storage();
  const device = await createDevice("ja",saved.access);
  const pc="Zmh6rfhivXdsj8GLjp-OIAiXFIVu4jOzkCpZHQ1fKSU";
  const sockets=[];
  globalThis.WebSocket = class { constructor(){sockets.push(this)} close(){} };
  const read = async () => ({
    ticket:"h.e30.s", scope:"share-1", pcPublic:"A".repeat(43), relay:"wss://relay.invalid/ws/"+pc,
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const show = visible => {
    document.hidden=!visible;
    document.visibilityState=visible?"visible":"hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  };
  try {
    const line = await device.connect(pc,read,()=>{});
    await settle();
    assert.equal(sockets.length,1);
    sockets[0].onclose({code:1006,reason:""});
    show(false);await settle();
    assert.equal(sockets.length,1);
    show(true);await settle();
    assert.equal(sockets.length,2);
    sockets[1].onclose({code:1006,reason:""});
    line.stop();show(true);await settle();
    assert.equal(sockets.length,2);
  } finally {device.dispose()}
});

test("閉じた理由で分ける：取り消しはその場で終わり、古い札はつなぎ直す", async () => {
  const pc="Zmh6rfhivXdsj8GLjp-OIAiXFIVu4jOzkCpZHQ1fKSU";
  for (const [why,ended,reason] of [["revoked",true,"revoked"],["old_gen",false,"reconnecting"]]) {
    const device = await createDevice("ja", storage().access);
    const states=[];let socket;
    globalThis.WebSocket = class { constructor(){socket=this} close(){} };
    try {
      await device.connect(pc,async () => ({
        ticket:"h.e30.s", scope:"share-1", pcPublic:"A".repeat(43), relay:"wss://relay.invalid/ws/"+pc,
      }),state=>states.push(state));
      await new Promise(resolve => setImmediate(resolve));
      socket.onclose({code:4001,reason:why});
      const last=states.at(-1);
      assert.deepEqual([last.ended,last.reason],[ended,reason]);
      assert.ok(last.message);
    } finally {device.dispose()}
  }
});

test("つなぎ直しで断られた理由を分ける：受付停止は、共有の終わりと言わない", async () => {
  const pc="Zmh6rfhivXdsj8GLjp-OIAiXFIVu4jOzkCpZHQ1fKSU";
  for (const [refused,reason,word] of [["disabled","paused","受け付けていません"],["not_sharing","share_changed","共有が終わりました"]]) {
    const device = await createDevice("ja", storage().access);
    const states=[];let socket,times=0;
    globalThis.WebSocket = class { constructor(){socket=this} close(){} };
    const settle = () => new Promise(resolve => setImmediate(resolve));
    try {
      await device.connect(pc,async () => {
        if (times++) throw Object.assign(new Error(refused),{reason:refused});
        return { ticket:"h.e30.s", scope:"share-1", pcPublic:"A".repeat(43), relay:"wss://relay.invalid/ws/"+pc };
      },state=>states.push(state));
      await settle();
      socket.onclose({code:1006,reason:""});
      document.dispatchEvent(new Event("visibilitychange"));await settle();
      const last=states.at(-1);
      assert.deepEqual([last.ended,last.reason],[true,reason]);
      assert.ok(last.message.includes(word),last.message);
    } finally {device.dispose()}
  }
});

test("送れない依頼は、送らずに理由を返す（届いたか分からないとは言わない）", async () => {
  const device = await createDevice("ja", storage().access);
  const pc="Zmh6rfhivXdsj8GLjp-OIAiXFIVu4jOzkCpZHQ1fKSU";
  const sent=[];
  globalThis.WebSocket = class { send(text){sent.push(text)} close(){} };
  try {
    const line = await device.connect(pc,async () => ({
      ticket:"h.e30.s", scope:"share-1", pcPublic:"A".repeat(43), relay:"wss://relay.invalid/ws/"+pc,
    }),()=>{});
    for (const [text,word] of [["/clear","「/」"],["password: abc","鍵やパスワード"],["続きです","つながっていない"]]) {
      const reply = await line.command("send","stamp-1",text);
      assert.deepEqual([reply.ok,reply.refused],[false,true]);
      assert.ok(reply.message.includes(word),reply.message);
    }
    assert.equal(sent.length,0);
    line.stop();
  } finally {device.dispose()}
});
