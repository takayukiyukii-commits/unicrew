// @vitest-environment node
import { describe, expect, it } from "vitest";
import { panelRows, resetIn, usageTargets } from "./usage-panel";
import type { CliEntry } from "../tauri";

const now = 1_800_000_000_000;
const week = { source: "codex", window: "seven_day", at: now-1, utilization: 0.32, resetsAt: now+60000 };
const entries: CliEntry[] = [
  { id: "a".repeat(64), name: "Work", provider: "codex", custom: false },
  { id: "b".repeat(64), name: "Work", provider: "codex", custom: false },
  { id: "c".repeat(64), name: "Other", provider: "antigravity", custom: false, billing: "platform" }
];
const [local, work, second, claude, grok, google, cloud] = usageTargets(entries, ["claude", "codex"], false);

describe("使用量の対象を分け、更新できない値を補わない", () => {
  it("同名の接続を混ぜず、従量の設定・Grok・WSLに照会しない", () => {
    expect(new Set([local,work,second].map(t=>t.key)).size).toBe(3);
    expect([local,work,second,claude,grok,google,cloud].map(t=>t.method)).toEqual([
      "direct","direct","direct","reply","unsupported","direct","unsupported"
    ]);
    const windows = usageTargets(entries, [], true);
    expect(windows.filter(t=>t.provider==="codex").every(t=>t.method==="wsl")).toBe(true);
    for (const t of [grok,cloud,windows[0]]) {
      expect(panelRows(t,[week],{at:now,rows:[{remaining:82}]},now).rows).toEqual([]);
    }
  });
  it("使用率だけを反転し、異なる環境・提供元・不正値を無視する", () => {
    const input = [week, {...week, source:"claude", utilization:0.24},
      {...week,cliProfile:work.profile,utilization:0.91}, {...week,utilization:2}];
    expect(panelRows(local,input,undefined,now).rows[0].remaining).toBeCloseTo(68);
    expect(panelRows(claude,input,undefined,now).rows[0].remaining).toBeCloseTo(76);
    expect(panelRows(work,input,undefined,now).rows[0].remaining).toBeCloseTo(9);
    expect(panelRows(second,input,undefined,now).rows).toEqual([]);
    expect(panelRows(work,input,{at:now, rows:[{remaining:17}]},now).rows[0].remaining).toBe(17);
  });
  it("期限切れ・未来の値は再掲せず、以前の照会より新しい通知を優先する", () => {
    const previous = {at:now-20,rows:[{remaining:88}]};
    expect(panelRows(local,[week],previous,now).direct).toBe(false);
    expect(panelRows(local,[week],previous,now+60000)).toMatchObject({rows:[],expired:true});
    expect(panelRows(local,[{...week,at:now+50}],undefined,now).rows).toEqual([]);
    expect(panelRows(local,[],{at:now+1,rows:[{remaining:90}]},now).rows).toEqual([]);
  });
  it("リセットまでの残り時間は同じ瞬間を基準に2単位で表示する", () => {
    expect(resetIn(145*3600000, true)).toBe("6日1時間");
    expect(resetIn(65*60000, false)).toBe("1h 5m");
    expect(resetIn(30*1000, true)).toBe("1分未満");
    expect(resetIn(-1, true)).toBe("");
    expect(resetIn(0, false)).toBe("");
  });
});
