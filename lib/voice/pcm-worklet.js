// T3 Code 64fe9a63 apps/web/src/speech/{pcmResampler,pcmWorklet}.ts を端末内用に変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
/* global AudioWorkletProcessor, registerProcessor, sampleRate */
const TARGET_RATE = 16_000;

// 入力が範囲を少し超えることがあるので収める。
const clamp = (sample) => Math.max(-1, Math.min(1, sample));

// 切れ目をまたいで履歴と位相を保つ。低いサンプルレートのマイクでは補間する。
class PcmResampler {
  coefficients;
  history;
  position = 0;
  phase = 0;
  previous = 0;
  ratio;

  constructor(sampleRate) {
    if (!(sampleRate > 0)) throw new Error("マイクの周波数が正しくありません。");
    this.ratio = sampleRate / TARGET_RATE;
    // 補間の始点を入力とそろえる。
    if (this.ratio < 1) this.phase = 1;
    this.coefficients = new Float64Array(sampleRate <= TARGET_RATE ? 1 : 63);
    this.history = new Float32Array(this.coefficients.length);
    const middle = (this.coefficients.length - 1) / 2;
    const cutoff = 7_200 / sampleRate;
    let sum = 0;
    for (let i = 0; i < this.coefficients.length; i++) {
      const x = i - middle;
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const window = middle === 0 ? 1 : 0.54 - 0.46 * Math.cos((Math.PI * i) / middle);
      this.coefficients[i] = sinc * window;
      sum += this.coefficients[i];
    }
    for (let i = 0; i < this.coefficients.length; i++) this.coefficients[i] /= sum;
  }

  push(samples) {
    const output = [];
    if (this.ratio < 1) {
      for (const sample of samples) {
        for (; this.phase <= 1; this.phase += this.ratio)
          output.push(clamp(this.previous + (sample - this.previous) * this.phase));
        this.phase -= 1;
        this.previous = sample;
      }
      return Float32Array.from(output);
    }
    for (const sample of samples) {
      this.history[this.position] = sample;
      this.phase += 1;
      if (this.phase >= this.ratio) {
        this.phase -= this.ratio;
        let value = 0;
        for (let tap = 0; tap < this.coefficients.length; tap++) {
          const index = (this.position - tap + this.history.length) % this.history.length;
          value += this.history[index] * this.coefficients[tap];
        }
        output.push(clamp(value));
      }
      this.position = (this.position + 1) % this.history.length;
    }
    return Float32Array.from(output);
  }

  flush() {
    return this.coefficients.length === 1
      ? new Float32Array()
      : this.push(new Float32Array(this.history.length - 1));
  }
}

class PcmCaptureProcessor extends AudioWorkletProcessor {
  resampler = new PcmResampler(sampleRate);
  // 100ミリ秒ごとにデータを渡す。
  chunk = new Float32Array(1_600);
  length = 0;
  recording = false;
  flushed = false;
  levelSamples = 0;
  levelEnergy = 0;
  level = 0;
  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data === "start") this.recording = true;
      if (data === "stop") {
        this.recording = false;
        if (!this.flushed) this.append(this.resampler.flush());
        this.flushed = true;
        if (this.length) this.publish();
        this.port.postMessage("stopped");
      }
    };
  }

  publish() {
    const pcm = this.chunk.slice(0, this.length);
    this.port.postMessage(pcm, [pcm.buffer]);
    this.length = 0;
  }

  append(pcm) {
    for (const sample of pcm) {
      this.chunk[this.length++] = sample;
      if (this.length === this.chunk.length) this.publish();
    }
  }

  process(inputs) {
    if (!this.recording) return true;
    const channels = inputs[0];
    if (!channels?.[0]) return true;
    const mono = new Float32Array(channels[0].length);
    for (const channel of channels)
      for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / channels.length;
    // 音量だけは先に表示する。
    for (const sample of mono) {
      this.levelEnergy += sample * sample;
      this.levelSamples++;
      if (this.levelSamples >= sampleRate / 20) {
        const target = Math.min(1, Math.sqrt(this.levelEnergy / this.levelSamples) * 4);
        // 急に音が大きくなった時の表示を滑らかにする。
        const timeConstant = target > this.level ? 0.075 : 0.2;
        const decay = Math.exp(-this.levelSamples / sampleRate / timeConstant);
        this.level = target + (this.level - target) * decay;
        this.port.postMessage(this.level, []);
        this.levelEnergy = 0;
        this.levelSamples = 0;
      }
    }
    this.append(this.resampler.push(mono));
    return true;
  }
}

registerProcessor("unicrew-voice", PcmCaptureProcessor);
