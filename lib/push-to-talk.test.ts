import { beforeEach, describe, expect, it } from "vitest";
import {
  pttTapDown,
  pttTapInitial,
  pttTapUp,
  focusPtt,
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
  rmsOf,
  SILENCE_RMS,
  snapPtt,
  refusedBeforeCharge,
  oneLine,
} from "./push-to-talk";

const k = (code: string, key = "", o: Partial<{ repeat: boolean; isComposing: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }> = {}) => ({
  code, key, repeat: false, isComposing: false, shiftKey: false, ctrlKey: false, metaKey: false, ...o,
});
const R = k("AltRight", "Alt");

describe("押して話す：キーの決まり", () => {
  it("右Alt で始まり、離すと送る", () => {
    let [s, st] = pttDown(pttInitial, R, 0, true);
    expect(st.do).toBe("start");
    [s, st] = pttDown(s, { ...R, repeat: true }, 100, true);
    expect(st.do).toBe("none");
    [, st] = pttUp(s, R, 2000);
    expect(st).toEqual({ do: "finish", send: true });
  });
  it("本物の右Alt（keydown では altKey が立つ）で始まる・AltGr／Ctrl+右Alt・左Alt では始まらない（右Ctrl から変更・2026-12-05）", () => {
    const real = Object.assign({}, R, { altKey: true });
    expect(pttDown(pttInitial, real, 0, true)[1].do).toBe("start");
    expect(pttDown(pttInitial, { ...R, ctrlKey: true }, 0, true)[1].do).toBe("none");
    expect(pttDown(pttInitial, k("AltLeft", "Alt"), 0, true)[1].do).toBe("none");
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
    expect(pttUp(s, { code: "AltRight", shiftKey: true }, 2000)[1]).toEqual({ do: "finish", send: false });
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
    expect(currentPttTarget()).toEqual({ id: "pane:a", kind: "terminal", label: null, insertOnly: false });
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
  it("送った結果（送った・入れただけ・許可待ち）と送り先の名前をそのまま返す", async () => {
    registerPttTarget("pane:s", "terminal", () => "inserted", undefined, () => "2番のターミナル", () => true);
    registerPttTarget("pane:w", "terminal", () => "waiting");
    expect(await deliverPtt("pane:s", "x", true)).toBe("inserted");
    expect(await deliverPtt("pane:w", "x", true)).toBe("waiting");
    document.body.innerHTML = `<div data-ptt-id="pane:s"><i id="s"></i></div>`;
    notePttFocus(document.getElementById("s"));
    expect(currentPttTarget()?.label).toBe("2番のターミナル");
    expect(currentPttTarget()?.insertOnly).toBe(true);
  });
  it("一度もクリックしていなくても、送り先が1つだけならそこへ・2つ以上なら決めない", () => {
    registerPttTarget("office", "office", () => true);
    expect(currentPttTarget()).toEqual({ id: "office", kind: "office", label: null, insertOnly: false });
    registerPttTarget("pane:c", "terminal", () => true);
    expect(currentPttTarget()).toBeNull();
  });
});

describe("押して話す：押したときの相手の印と無音", () => {
  beforeEach(() => resetPttTargetsForTest());
  it("押したときの印が、送るときにそのまま渡る（回が変わったら送り先が断れる）", async () => {
    let runId = "run-A";
    registerPttTarget("run:g", "run", (_t, _s, mark) => mark === runId, () => runId);
    const mark = snapPtt("run:g");
    expect(await deliverPtt("run:g", "x", true, mark)).toBe(true);
    runId = "run-B";
    expect(await deliverPtt("run:g", "x", true, mark)).toBe(false);
    expect(snapPtt("nothing")).toBeUndefined();
  });
  it("文字にするのを待つ間に会社を切り替えたら、いまの会社へは届けず changed を返す（引継ぎの残り5）", async () => {
    let officeId = "co-A";
    const got: string[] = [];
    registerPttTarget("office", "office", (t, _s, mark) => {
      if (mark !== undefined && mark !== officeId) return "changed";
      got.push(`${officeId}:${t}`);
      return true;
    }, () => officeId);
    const mark = snapPtt("office");
    officeId = "co-B";
    expect(await deliverPtt("office", "見積もりを出して", true, mark)).toBe("changed");
    expect(got).toEqual([]);
    expect(await deliverPtt("office", "見積もりを出して", true, snapPtt("office"))).toBe(true);
    expect(got).toEqual(["co-B:見積もりを出して"]);
  });
  it("無音の判定（二乗平均の平方根）", () => {
    expect(rmsOf([])).toBe(0);
    expect(rmsOf(new Float32Array(1000))).toBeLessThan(SILENCE_RMS);
    expect(rmsOf([0.1, -0.1, 0.1, -0.1])).toBeCloseTo(0.1, 5);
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
    expect(parseVoiceResult(`{"ok":false,"error":"Pro 以上で使えます","status":403}`)).toEqual({ ok: false, error: "Pro 以上で使えます", status: 403 });
    expect(parseVoiceResult('{"ok":tr')).toBeNull();
    expect(parseVoiceResult("{}")).toBeNull();
  });
  it("自分の鍵に切り替えてよいのは、課金の前に断られたとき（403・429）だけ", () => {
    expect(refusedBeforeCharge(403)).toBe(true);
    expect(refusedBeforeCharge(429)).toBe(true);
    expect(refusedBeforeCharge(0)).toBe(false);
    expect(refusedBeforeCharge(500)).toBe(false);
    expect(parseVoiceResult('{"ok":false,"error":"network"}')).toEqual({ ok: false, error: "network", status: 0 });
  });
  it("ターミナルに入れる文は1行にする（改行でコマンドが動かない）", () => {
    expect(oneLine("Write-Output A\nWrite-Output B")).toBe("Write-Output A Write-Output B");
    expect(oneLine("a\r\n\tb\u0003c\u2028d")).toBe("a b c d");
    expect(oneLine("\n\n")).toBe("");
  });
  it("形式と短く切る", () => {
    expect(extOfMime("audio/webm;codecs=opus")).toBe("webm");
    expect(extOfMime("audio/ogg;codecs=opus")).toBe("ogg");
    expect(clip("あ".repeat(100), 10)).toBe(`${"あ".repeat(10)}…`);
  });
});

describe("右Alt を1回押す形（Windows の音声入力・2026-12-07）", () => {
  const AR = { code: "AltRight", repeat: false, ctrlKey: false, metaKey: false };
  it("右Alt だけを押して離したら開く", () => {
    const [s1, first] = pttTapDown(pttTapInitial, AR);
    expect(first).toBe(true);
    const [s2, open] = pttTapUp(s1, { code: "AltRight" });
    expect(open).toBe(true);
    expect(s2).toEqual(pttTapInitial);
  });
  it("右Alt+Tab などのショートカットでは開かない", () => {
    const [s1] = pttTapDown(pttTapInitial, AR);
    const [s2] = pttTapDown(s1, { code: "Tab", repeat: false, ctrlKey: false, metaKey: false });
    expect(pttTapUp(s2, { code: "AltRight" })[1]).toBe(false);
  });
  it("AltGr（Ctrl が付いた右Alt）では開かない", () => {
    const [s1] = pttTapDown(pttTapInitial, { ...AR, ctrlKey: true });
    expect(pttTapUp(s1, { code: "AltRight" })[1]).toBe(false);
  });
  it("押しっぱなしの繰り返しは1回と数え、押していない離しでは開かない", () => {
    const [s1] = pttTapDown(pttTapInitial, AR);
    const [s2, again] = pttTapDown(s1, { ...AR, repeat: true });
    expect(again).toBe(false);
    expect(pttTapUp(s2, { code: "AltRight" })[1]).toBe(true);
    expect(pttTapUp(pttTapInitial, { code: "AltRight" })[1]).toBe(false);
  });
  it("焦点を当てられない送り先は false（例外も false）", () => {
    expect(focusPtt("無い送り先")).toBe(false);
  });
});
