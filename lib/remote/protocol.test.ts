// @vitest-environment node
// 端末接続の通信の約束事の試験。例は protocol-vectors.json（Rust 側の試験も同じものを読む）。値はすべて合成。
import { describe, expect, test } from "vitest";
import vectors from "./protocol-vectors.json";
import {
  CAPABILITIES,
  MAX_DEPTH,
  MAX_FRAME_BYTES,
  canCommand,
  decodeBase64Url,
  encodeBase64Url,
  encodeFrame,
  negotiate,
  ourHello,
  parseCommandId,
  parseConnId,
  parseConvId,
  parseDeviceId,
  parseFrame,
  parseJobId,
  parsePcId,
  type CommandId,
  type ConvId,
  type Frame,
  type Hello,
  type JsonValue,
} from "./protocol";

const CMD = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e" as CommandId;
const CONV = "conv-1" as ConvId;

describe("例（Rust 側と同じ）", () => {
  test.each(vectors.frames.map((f) => [f.name, f] as const))("%s", (_name, f) => {
    const r = parseFrame(f.text);
    if (r.ok) expect(r.frame.t).toBe(f.expect);
    else expect(r.code).toBe(f.expect);
  });

  test.each(vectors.negotiate.map((n) => [n.name, n] as const))("取り決め：%s", (_name, n) => {
    const a = negotiate(n.local as Hello, n.remote as Hello);
    const b = negotiate(n.remote as Hello, n.local as Hello);
    expect(a).toEqual({ mode: n.mode, version: n.version });
    expect(b).toEqual(a);
  });

  test.each(vectors.ids.map((i) => [`${i.kind} ${i.value.slice(0, 12)}… ${i.ok}`, i] as const))("番号：%s", (_name, i) => {
    const parse = { command: parseCommandId, device: parseDeviceId, pc: parsePcId, conv: parseConvId, job: parseJobId }[
      i.kind as "command" | "device" | "pc" | "conv" | "job"
    ];
    expect(parse(i.value) !== null).toBe(i.ok);
  });
});

describe("16KB の上限", () => {
  const send = (text: string): Frame => ({ t: "command", commandId: CMD, conv: CONV, kind: "send", payload: { text } });

  test("16KB ちょうどまでは書ける。1バイトでも超えたら暗号化の前に断る", () => {
    const base = encodeFrame(send(""));
    expect(base.ok).toBe(true);
    const room = MAX_FRAME_BYTES - (base.ok ? base.bytes : 0);
    const fits = encodeFrame(send("a".repeat(room)));
    expect(fits.ok && fits.bytes).toBe(MAX_FRAME_BYTES);
    expect(encodeFrame(send("a".repeat(room + 1)))).toEqual({ ok: false, code: "too_big" });
  });

  test("大きさは文字数ではなく UTF-8 のバイト数で数える", () => {
    // 「あ」は3バイト。6,000文字＝18,000バイトで超える
    expect(encodeFrame(send("あ".repeat(6000)))).toEqual({ ok: false, code: "too_big" });
    expect(encodeFrame(send("a".repeat(6000))).ok).toBe(true);
  });

  test("読むときも 16KB を超えたら中身を見ずに断る", () => {
    const big = JSON.stringify({ t: "query", commandId: CMD, pad: "x".repeat(MAX_FRAME_BYTES) });
    expect(parseFrame(big)).toEqual({ ok: false, code: "too_big" });
  });
});

describe("番号は種類ごとに別", () => {
  test("命令の番号は UUID だけ。大文字は小文字にそろえる", () => {
    expect(parseCommandId(CMD.toUpperCase())).toBe(CMD);
    expect(parseCommandId("conv-1")).toBeNull();
    expect(parseCommandId(123)).toBeNull();
  });

  test("端末の番号は 32 バイトの base64url だけ（命令・会話の番号は通らない）", () => {
    expect(parseDeviceId(CMD)).toBeNull();
    expect(parseDeviceId("conv-1")).toBeNull();
    expect(parseDeviceId(encodeBase64Url(new Uint8Array(32).fill(7)))).not.toBeNull();
    expect(parseDeviceId(encodeBase64Url(new Uint8Array(31).fill(7)))).toBeNull();
  });

  test("会話・仕事・PC・接続の番号は使える文字と長さを確かめる", () => {
    for (const p of [parseConvId, parseJobId, parsePcId, parseConnId]) {
      expect(p("a".repeat(64))).not.toBeNull();
      expect(p("a".repeat(65))).toBeNull();
      expect(p("a b")).toBeNull();
      expect(p("")).toBeNull();
      expect(p(null)).toBeNull();
    }
  });

  test("base64url の読み書きが往復する", () => {
    for (let n = 0; n < 40; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
      expect(decodeBase64Url(encodeBase64Url(b))).toEqual(b);
    }
    expect(decodeBase64Url("a")).toBeNull();
    expect(decodeBase64Url("ab=")).toBeNull();
  });
});

describe("枠の往復", () => {
  const frames: Frame[] = [
    { t: "hello", ...ourHello() },
    { t: "event", conv: CONV, seq: 1, data: { text: "x" } },
    { t: "resume", conv: CONV, lastSeq: null },
    { t: "resume", conv: CONV, lastSeq: 7 },
    { t: "snapshot", conv: CONV, seq: 9, snapshot: { lines: ["a"] } },
    { t: "command", commandId: CMD, conv: CONV, kind: "send", payload: { text: "x" } },
    { t: "command", commandId: CMD, conv: CONV, job: "job-1" as never, kind: "stop" },
    { t: "result", commandId: CMD, state: "unknown" },
    { t: "result", commandId: CMD, state: "done", duplicate: true, result: { done: "send" } },
    { t: "query", commandId: CMD },
    { t: "error", code: "read_only", commandId: CMD },
  ];

  test.each(frames.map((f) => [f.t, f] as const))("%s を書いて読むと同じ", (_t, f) => {
    const e = encodeFrame(f);
    expect(e.ok).toBe(true);
    const r = e.ok ? parseFrame(e.text) : null;
    expect(r).toEqual({ ok: true, frame: f });
  });

  test("hello は t を持つ枠として書く", () => {
    const e = encodeFrame({ t: "hello", ...ourHello() });
    expect(e.ok && JSON.parse(e.text).caps).toEqual([...CAPABILITIES]);
  });
});

describe("取り決め", () => {
  test("操作できるのは control のときだけ", () => {
    expect(canCommand({ version: 1, mode: "control" })).toBe(true);
    expect(canCommand({ version: 1, mode: "view" })).toBe(false);
    expect(canCommand({ version: 0, mode: "none" })).toBe(false);
    expect(canCommand(null)).toBe(false);
  });

  test("相手の新しい能力は無視し、こちらの分かる形だけで話す", () => {
    const n = negotiate(ourHello(), { v: 9, min: 1, caps: [...CAPABILITIES, "future.v9"] });
    expect(n).toEqual({ version: 1, mode: "control" });
  });
});

describe("Rust 側と読みをそろえる（見直しの指摘・2026-12-23）", () => {
  test("lastSeq の 1.0・1e0・-0 は整数として読む（JSON.parse では 1・0 と区別できない）", () => {
    for (const [raw, want] of [["1.0", 1], ["1e0", 1], ["-0", 0]] as const) {
      const r = parseFrame(`{"t":"resume","conv":"conv-1","lastSeq":${raw}}`);
      expect(r.ok && r.frame.t === "resume" && r.frame.lastSeq).toBe(want);
    }
  });

  test("対になっていないサロゲートは読まない・書かない（対になったものは通す）", () => {
    expect(parseFrame('{"t":"event","conv":"conv-1","seq":1,"data":"\\uD800"}')).toEqual({ ok: false, code: "bad_frame" });
    expect(parseFrame('{"t":"event","conv":"conv-1","seq":1,"data":{"a\\uDC00":1}}')).toEqual({ ok: false, code: "bad_frame" });
    expect(parseFrame('{"t":"event","conv":"conv-1","seq":1,"data":"\\uD83D\\uDE00"}').ok).toBe(true);
    const lone: Frame = { t: "command", commandId: CMD, conv: CONV, kind: "send", payload: { text: "a\uD800b" } };
    expect(encodeFrame(lone)).toEqual({ ok: false, code: "bad_frame" });
    const pair: Frame = { t: "command", commandId: CMD, conv: CONV, kind: "send", payload: { text: "😀" } };
    expect(encodeFrame(pair).ok).toBe(true);
  });

  test("入れ子は MAX_DEPTH 段まで（読む・書く）", () => {
    const nest = (n: number): JsonValue => (n === 0 ? [] : [nest(n - 1)]);
    // 外側の枠＝1段、data の配列が MAX_DEPTH-1 段で、ちょうど上限
    const fits: Frame = { t: "event", conv: CONV, seq: 1, data: nest(MAX_DEPTH - 2) };
    const deep: Frame = { t: "event", conv: CONV, seq: 1, data: nest(MAX_DEPTH - 1) };
    const ok = encodeFrame(fits);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(parseFrame(ok.text).ok).toBe(true);
    expect(encodeFrame(deep)).toEqual({ ok: false, code: "bad_frame" });
    expect(parseFrame(JSON.stringify(deep))).toEqual({ ok: false, code: "bad_frame" });
    // 再帰で止まらない（とても深い入れ子も、bad_frame で返る）
    expect(parseFrame(`{"t":"event","conv":"conv-1","seq":1,"data":${"[".repeat(5000)}${"]".repeat(5000)}}`)).toEqual({ ok: false, code: "bad_frame" });
  });

  test("戻れない会話のエラーは会話の番号を持つ", () => {
    const f: Frame = { t: "error", code: "history_lost", conv: CONV };
    const e = encodeFrame(f);
    expect(e.ok).toBe(true);
    if (e.ok) expect(parseFrame(e.text)).toEqual({ ok: true, frame: f });
  });
});

describe("2回目の見直し（5677958b の照合）", () => {
  test("history_lost とまとめのあとの続きを知らない端末とは、取り決めが成り立たない", () => {
    const old: Hello = { v: 1, min: 1, caps: ["events.v1", "resume.v1", "snapshot.v1", "command.v1", "query.v1"] };
    expect(negotiate(ourHello(), old).mode).toBe("none");
    expect(negotiate(old, ourHello()).mode).toBe("none");
    expect(negotiate(ourHello(), ourHello()).mode).toBe("control");
  });
});

describe("3回目の見直し（525fcc58 の毒味）", () => {
  test("会話の番号の無い history_lost は書かない", () => {
    expect(encodeFrame({ t: "error", code: "history_lost" })).toEqual({ ok: false, code: "bad_frame" });
    expect(encodeFrame({ t: "error", code: "history_lost", conv: CONV }).ok).toBe(true);
  });
});
