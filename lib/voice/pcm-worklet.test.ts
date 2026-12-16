import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

// 配布に含めるスクリプトそのものを、マイクを使わずに動かす。
function capture(rate: number) {
  const sent: unknown[] = [];
  class Processor {
    port = {
      onmessage: (_evt: { data: string }) => {},
      postMessage: (data: unknown) => sent.push(data),
    };
    process(_input: Float32Array[][]) { return true; }
  }
  const loaded = { Ctor: Processor };
  runInNewContext(readFileSync("lib/voice/pcm-worklet.js", "utf-8"), {
    AudioWorkletProcessor: Processor, sampleRate: rate, Float32Array,
    registerProcessor: (name: string, Ctor: typeof Processor) => {
      expect(name).toBe("unicrew-voice");
      loaded.Ctor = Ctor;
    },
  });
  const instance = new loaded.Ctor();
  const signal = (data: string) => instance.port.onmessage({ data });
  const feed = (count: number, first = 0.5, second = 0.25) => {
    for (let offset = 0; offset < count; offset += 128) {
      const n = Math.min(128, count - offset);
      instance.process([[new Float32Array(n).fill(first), new Float32Array(n).fill(second)]]);
    }
  };
  return { sent, signal, feed };
}

it.each([8000, 16000, 22050, 44100, 48000])("異なる周波数を16kHzのモノラルにし、最後の短い音を残す（%sHz）", (rate) => {
  const { signal, sent, feed } = capture(rate);
  feed(rate / 2);
  expect(sent).toEqual([]);
  signal("start");
  feed(rate);
  signal("stop");
  expect(sent.at(-1)).toBe("stopped");
  const count = sent.length;
  feed(rate);
  expect(sent).toHaveLength(count);
  const parts = sent.filter((item): item is Float32Array => item instanceof Float32Array);
  expect(parts.every((item) => item.length <= 1600)).toBe(true);
  expect(parts[2][201]).toBeCloseTo(0.375, 4);
  expect(parts.reduce((n, part) => n + part.length, 0)).toBeGreaterThanOrEqual(15_999);
  expect(parts.reduce((n, part) => n + part.length, 0)).toBeLessThanOrEqual(16_062);
  expect(sent.some((item) => typeof item === "number" && item > 0 && item <= 1)).toBe(true);
});

it("左右の入力を平均してから範囲に収める", () => {
  const { feed, sent, signal } = capture(16000);
  signal("start");
  feed(1600, -2, 2);
  feed(1600, 2, 2);
  signal("stop");
  const parts = sent.filter((item): item is Float32Array => item instanceof Float32Array);
  expect(parts[0][300]).toBe(0);
  expect(parts[1][300]).toBe(1);
});
