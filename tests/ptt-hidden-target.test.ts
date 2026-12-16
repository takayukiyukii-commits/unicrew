import { afterEach, describe, expect, it } from "vitest";
import { currentPttTarget, notePttFocus, pttCovered, registerPttTarget, resetPttTargetsForTest } from "@/lib/push-to-talk";

// 2026-12-05 監査4回目：チャットを開いている間、見えないターミナルへ音声の指示が Enter つきで届いていた
describe("押して話す：隠れた画面の送り先へは送らない", () => {
  const offs: (() => void)[] = [];
  afterEach(() => {
    offs.splice(0).forEach((f) => f());
    document.body.innerHTML = "";
    resetPttTargetsForTest();
  });

  it("最後に触ったターミナルが隠れた画面の中なら、送り先なしにする", () => {
    document.body.innerHTML = `<div id="term-wrap"><div data-ptt-id="pane:hid"><textarea id="t"></textarea></div></div>`;
    offs.push(registerPttTarget("pane:hid", "terminal", () => true));
    offs.push(registerPttTarget("pane:other", "terminal", () => true));
    notePttFocus(document.getElementById("t"));
    expect(currentPttTarget()?.id).toBe("pane:hid");
    // チャットへ切り替える＝ターミナルの画面に hidden が付く
    document.getElementById("term-wrap")!.className = "hidden";
    expect(currentPttTarget()).toBeNull();
  });

  it("送り先が1つだけでも、隠れていれば選ばない", () => {
    document.body.innerHTML = `<div class="hidden"><div data-ptt-id="office"></div></div>`;
    offs.push(registerPttTarget("office", "office", () => true));
    expect(currentPttTarget()).toBeNull();
  });

  it("最大化したペインの裏（inert）と、別の窓へ移して無くなった要素には送らない", () => {
    document.body.innerHTML = `<div id="cell"><div data-ptt-id="pane:back"><textarea id="t"></textarea></div></div>`;
    offs.push(registerPttTarget("pane:back", "terminal", () => true));
    notePttFocus(document.getElementById("t"));
    expect(currentPttTarget()?.id).toBe("pane:back");
    document.getElementById("cell")!.setAttribute("inert", "");
    expect(currentPttTarget()).toBeNull();
    document.getElementById("cell")!.removeAttribute("inert");
    expect(currentPttTarget()?.id).toBe("pane:back");
    document.body.innerHTML = "";
    expect(currentPttTarget()).toBeNull();
  });

  it("窓が開いている間は話せない。送り先がその窓の中にあるとき・隠れた窓しか無いときは話せる", () => {
    document.body.innerHTML = `<div data-ptt-id="pane:a"><textarea id="a"></textarea></div><div id="dlg" role="dialog"><button id="b"></button></div>`;
    expect(pttCovered(document.getElementById("a"))).toBe(true);
    expect(pttCovered(document.getElementById("b"))).toBe(true);
    document.getElementById("dlg")!.hidden = true;
    expect(pttCovered(document.getElementById("a"))).toBe(false);
    document.body.innerHTML = `<div role="dialog"><div data-ptt-id="pane:a"><textarea id="a"></textarea></div></div>`;
    expect(pttCovered(document.getElementById("a"))).toBe(false);
  });

  it("画面に要素が無い送り先（試験など）は、これまでどおり選ぶ", () => {
    offs.push(registerPttTarget("pane:solo", "terminal", () => true));
    expect(currentPttTarget()?.id).toBe("pane:solo");
  });
});
