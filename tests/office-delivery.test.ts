import { describe, expect, it, vi } from "vitest";
import { registerBossReceiver, sendBossInstruction, sendTerminalRequest } from "@/lib/office/boss-bus";
import { fireDueRoutines, loadRoutines, type Routine } from "@/lib/routines";

describe("AIオフィスへの指示の受け渡し", () => {
  it("受信側がいないとき、準備不足と空の指示を区別する", () => {
    expect(sendBossInstruction("指示")).toBe("notReady");
    expect(sendBossInstruction("  ")).toBe("empty");
  });
  it("本文を一度だけ渡し、準備不足も送り手へ返す", () => {
    const receive = vi.fn(() => "noWorkspace" as const);
    const off = registerBossReceiver(receive);
    try {
      expect(sendBossInstruction("日本語\n出力")).toBe("noWorkspace");
      expect(receive).toHaveBeenCalledTimes(1);
      expect(receive).toHaveBeenCalledWith("日本語\n出力");
    } finally { off(); }
    expect(sendBossInstruction("指示")).toBe("notReady");
  });
  it("端末の出力は送れなかった文と混ぜず、再送も最初の会話と作業場所に限る", () => {
    const a = { id: "a", name: "試験", workspace: "D:/a", branch: null, root: null, folderVisit: "first" };
    const b = { ...a, id: "b" };
    const request = { text: "資料A", target: a };
    const receive = vi.fn<() => "accepted" | "notReady">().mockReturnValueOnce("notReady").mockReturnValue("accepted");
    const off = registerBossReceiver(receive);
    try {
      expect(sendTerminalRequest(request, a)).toBe("notReady");
      expect(sendTerminalRequest({ text: "資料B", target: b }, b)).toBe("accepted");
      expect(receive).toHaveBeenLastCalledWith("資料B", b);
      for (const other of [b, null, { ...a, workspace: "D:/other" }, { ...a, folderVisit: "moved" }]) {
        expect(sendTerminalRequest(request, other)).toBe("differentTarget");
      }
      expect(sendTerminalRequest({ ...request, target: null }, a)).toBe("noWorkspace");
      expect(receive).toHaveBeenCalledTimes(2);
      expect(sendTerminalRequest(request, a)).toBe("accepted");
      expect(receive).toHaveBeenLastCalledWith("資料A", a);
    } finally { off(); }
  });
  it("古い受信側の後片付けで、新しい受信側を消さない", () => {
    const oldOff = registerBossReceiver(() => "noOffice");
    const off = registerBossReceiver(() => "accepted");
    oldOff();
    expect(sendBossInstruction("指示")).toBe("accepted");
    off();
  });
});

describe("定期実行の引き継ぎと再送", () => {
  const now = new Date(2026, 10, 21, 10);
  const routine: Routine = { id: "r", label: "朝の報告", threadId: "削除済みの会話", prompt: "報告してください", enabled: true, createdAt: 1, schedule: { type: "daily", hour: 9, minute: 0 } };
  it("古い宛先の有無にかかわらず読める定期実行を残す", () => {
    const { threadId: _old, ...current } = routine;
    void _old;
    localStorage.setItem("unicrew.routines.v1", JSON.stringify([routine, { ...current, id: "new" }]));
    expect(loadRoutines().map((r) => r.id)).toEqual(["r", "new"]);
    localStorage.removeItem("unicrew.routines.v1");
  });
  it("受信できなければ未実行で残し、再送が届いた日だけ重複を防ぐ", () => {
    const initial = [routine];
    expect(fireDueRoutines(initial, () => false, now)).toBe(initial);
    const deliver = vi.fn(() => true);
    const done = fireDueRoutines(initial, deliver, now);
    expect(deliver).toHaveBeenCalledWith(routine.prompt, undefined, done, routine);
    expect(done[0].schedule.lastFiredDay).toBe("2026-11-21");
    expect(fireDueRoutines(done, deliver, now)).toBe(done);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(routine.schedule.lastFiredDay).toBeUndefined();
  });
  it("停止中と未来の時刻は送らない", () => {
    const deliver = vi.fn(() => true);
    fireDueRoutines([{ ...routine, enabled: false }, { ...routine, id: "future", schedule: { type: "daily", hour: 11, minute: 0 } }], deliver, now);
    expect(deliver).not.toHaveBeenCalled();
  });
});
