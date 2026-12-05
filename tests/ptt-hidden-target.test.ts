import { afterEach, describe, expect, it } from "vitest";
import { currentPttTarget, notePttFocus, registerPttTarget } from "@/lib/push-to-talk";

// 2026-12-05 監査4回目：チャットを開いている間、見えないターミナルへ音声の指示が Enter つきで届いていた
describe("押して話す：隠れた画面の送り先へは送らない", () => {
  const offs: (() => void)[] = [];
  afterEach(() => {
    offs.splice(0).forEach((f) => f());
    document.body.innerHTML = "";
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

  it("画面に要素が無い送り先（試験など）は、これまでどおり選ぶ", () => {
    offs.push(registerPttTarget("pane:solo", "terminal", () => true));
    expect(currentPttTarget()?.id).toBe("pane:solo");
  });
});
