import { beforeEach, describe, expect, it } from "vitest";
import {
  clip,
  currentPttTarget,
  deliverPtt,
  extOfMime,
  newVoiceId,
  notePttFocus,
  parseVoiceResult,
  pttBlur,
  pttDown,
  pttInitial,
  pttOverdue,
  pttUp,
  PTT_MAX_MS,
  PTT_MIN_MS,
  registerPttTarget,
  resetPttTargetsForTest,
  runnerAlive,
  voiceDir,
  voiceFileName,
} from "./push-to-talk";

const k = (code: string, key = "", o: Partial<{ repeat: boolean; isComposing: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({
  code, key, repeat: false, isComposing: false, shiftKey: false, altKey: false, metaKey: false, ...o,
});
const R = k("ControlRight", "Control");

describe("押して話す：キーの決まり", () => {
  it("右Ctrl で始まり、離すと送る", () => {
    let [s, st] = pttDown(pttInitial, R, 0, true);
    expect(st.do).toBe("start");
    [s, st] = pttDown(s, { ...R, repeat: true }, 100, true);
    expect(st.do).toBe("none");
    [, st] = pttUp(s, R, 2000);
    expect(st).toEqual({ do: "finish", send: true });
  });
  it("左Ctrl・聞いてよくない状態・変換中では始まらない", () => {
    expect(pttDown(pttInitial, k("ControlLeft", "Control"), 0, true)[1].do).toBe("none");
    expect(pttDown(pttInitial, R, 0, false)[1].do).toBe("none");
    expect(pttDown(pttInitial, { ...R, isComposing: true }, 0, true)[1].do).toBe("none");
  });
  it("0.5秒未満は取り消し", () => {
    const [s] = pttDown(pttInitial, R, 0, true);
    expect(pttUp(s, R, PTT_MIN_MS - 1)[1]).toEqual({ do: "cancel", why: "too_short" });
  });
  it("押している途中のほかのキーはショートカットとして取り消し・Esc も取り消し", () => {
    let [s] = pttDown(pttInitial, R, 0, true);
    let st;
    [s, st] = pttDown(s, k("KeyC", "c"), 200, true);
    expect(st).toEqual({ do: "cancel", why: "other_key" });
    expect(pttUp(s, R, 2000)[1].do).toBe("none");
    [s] = pttDown(pttInitial, R, 0, true);
    expect(pttDown(s, k("Escape", "Escape"), 200, true)[1]).toEqual({ do: "cancel", why: "esc" });
  });
  it("Shift なら送らずに入れるだけ", () => {
    let [s] = pttDown(pttInitial, R, 0, true);
    let st;
    [s, st] = pttDown(s, k("ShiftLeft", "Shift"), 300, true);
    expect(st.do).toBe("none");
    expect(pttUp(s, R, 2000)[1]).toEqual({ do: "finish", send: false });
    [s] = pttDown(pttInitial, R, 0, true);
    expect(pttUp(s, { code: "ControlRight", shiftKey: true }, 2000)[1]).toEqual({ do: "finish", send: false });
  });
  it("窓から焦点が外れたら取り消し・押しっぱなしは上限で止める", () => {
    const [s] = pttDown(pttInitial, R, 0, true);
    expect(pttBlur(s)[1]).toEqual({ do: "cancel", why: "blur" });
    expect(pttOverdue(s, PTT_MAX_MS)).toBe(true);
    expect(pttOverdue(s, 1000)).toBe(false);
  });
});

describe("押して話す：送り先（最後に触ったペイン）", () => {
  beforeEach(() => resetPttTargetsForTest());
  it("触ったペインの外枠（data-ptt-id）を覚えて、そこへ送る", async () => {
    const got: string[] = [];
    registerPttTarget("pane:a", "terminal", (t, s) => { got.push(`a:${t}:${s}`); return true; });
    registerPttTarget("office", "office", (t) => { got.push(`o:${t}`); return true; });
    document.body.innerHTML = `<div data-ptt-id="pane:a"><textarea id="x"></textarea></div><div data-ptt-id="office"><span id="y"></span></div><p id="z"></p>`;
    expect(currentPttTarget()).toBeNull();
    notePttFocus(document.getElementById("x"));
    expect(currentPttTarget()).toEqual({ id: "pane:a", kind: "terminal" });
    notePttFocus(document.getElementById("z")); // 送り先の外を触っても、前の送り先のまま
    expect(currentPttTarget()?.id).toBe("pane:a");
    notePttFocus(document.getElementById("y"));
    expect(currentPttTarget()?.id).toBe("office");
    expect(await deliverPtt("pane:a", "こんにちは", true)).toBe(true);
    expect(got).toEqual(["a:こんにちは:true"]);
  });
  it("閉じたペインは送り先から外れる・送り先が失敗したら false", async () => {
    const off = registerPttTarget("pane:b", "terminal", () => { throw new Error("pty"); });
    document.body.innerHTML = `<div data-ptt-id="pane:b"><i id="b"></i></div>`;
    notePttFocus(document.getElementById("b"));
    expect(await deliverPtt("pane:b", "x", true)).toBe(false);
    off();
    expect(currentPttTarget()).toBeNull();
    expect(await deliverPtt("pane:b", "x", true)).toBe(false);
  });
});

describe("押して話す：ランナーの声の受け箱", () => {
  it("置き場と名前", () => {
    expect(voiceDir("D:/run-work/")).toBe("D:/run-work/.run-control/_voice");
    expect(voiceFileName("v1-abc", 2.2)).toBe("v1-abc_3.webm.b64");
    expect(voiceFileName("v1", 999, "ogg")).toBe("v1_330.ogg.b64");
    expect(voiceFileName("v1", 0, "exe")).toBe("v1_1.webm.b64");
    expect(newVoiceId(1, () => 0.5)).toMatch(/^[A-Za-z0-9-]{1,48}$/);
  });
  it("ランナーが動いている印は20秒以内だけ信じる", () => {
    expect(runnerAlive(String(10_000), 15_000)).toBe(true);
    expect(runnerAlive(String(10_000), 40_000)).toBe(false);
    expect(runnerAlive("壊れた", 10_000)).toBe(false);
    expect(runnerAlive(null)).toBe(false);
  });
  it("結果のファイルを読む（書きかけ・形違いは待つ）", () => {
    expect(parseVoiceResult('{"ok":true,"text":"やあ"}')).toEqual({ ok: true, text: "やあ" });
    expect(parseVoiceResult('{"ok":false,"error":"Pro 以上で使えます"}')).toEqual({ ok: false, error: "Pro 以上で使えます" });
    expect(parseVoiceResult('{"ok":tr')).toBeNull();
    expect(parseVoiceResult("{}")).toBeNull();
  });
  it("形式と短く切る", () => {
    expect(extOfMime("audio/webm;codecs=opus")).toBe("webm");
    expect(extOfMime("audio/ogg;codecs=opus")).toBe("ogg");
    expect(clip("あ".repeat(100), 10)).toBe(`${"あ".repeat(10)}…`);
  });
});
