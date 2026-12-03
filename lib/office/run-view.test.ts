import { describe, expect, it } from "vitest";
import { controlBody, controlPath, controlTempName, newControlId, onRunPane, requestRunPane, RUN_NOTE_MAX, runLogView, RunStartSeen } from "./run-view";

const J = (o: unknown) => JSON.stringify(o);
const START = (run_id: string, title = "見出しを直す") => J({ type: "run.started", run_id, goal_id: "1a2b3c4d-0000", title, agent: "claude", at: "2026-12-03T10:00:00Z" });
const END = (run_id: string, stopped = false) => J({ type: "run.ended", run_id, stopped, code: stopped ? -1 : 0, at: "2026-12-03T10:05:00Z" });
const CL_TEXT = (text: string) => J({ type: "assistant", message: { content: [{ type: "text", text }] } });
const CL_TOOL = (name: string, input: unknown) => J({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });

describe("runLogView：記録をペインの行と「いま」にする", () => {
  it("始まり → 文と道具 → 作業中（受け箱が読まれている間）", () => {
    const v = runLogView([START("r1"), CL_TEXT("index.html を読みます"), CL_TOOL("Read", { file_path: "site/index.html" })].join("\n"));
    expect(v.title).toBe("見出しを直す");
    expect(v.runId).toBe("r1");
    expect(v.running).toBe(true);
    expect(v.state).toBe("working");
    expect(v.lines.map((l) => l.kind)).toEqual(["start", "text", "tool"]);
    expect(v.lines[2].text).toBe("Read（site/index.html）");
  });

  it("終わり：普通に終わった／止めた／人の返事待ちで止まった、を見分ける", () => {
    expect(runLogView([START("r1"), END("r1")].join("\n"))).toMatchObject({ running: false, state: "done" });
    expect(runLogView([START("r1"), END("r1", true)].join("\n"))).toMatchObject({ running: false, state: "stopped" });
    const waiting = runLogView([START("r1"), CL_TOOL("mcp__run__request_approval", { title: "公開してよいか" }), END("r1")].join("\n"));
    expect(waiting).toMatchObject({ running: false, state: "waiting" });
    expect(waiting.lines.find((l) => l.kind === "tool")?.text).toBe("RUNner：request_approval（公開してよいか）");
  });

  it("同じゴールの次の依頼が始まったら、新しい依頼の題と「作業中」に変わる", () => {
    const v = runLogView([START("r1", "前の依頼"), END("r1"), START("r2", "次の依頼")].join("\n"));
    expect(v).toMatchObject({ runId: "r2", title: "次の依頼", running: true, state: "working" });
  });

  it("Codex の文と道具も読む", () => {
    const v = runLogView([
      START("r1"),
      J({ type: "item.completed", item: { type: "agent_message", text: "直しました" } }),
      J({ type: "item.started", item: { type: "command_execution", command: "npm test" } }),
      J({ type: "item.started", item: { type: "mcp_tool_call", server: "run", tool: "run_checks", arguments: {} } }),
    ].join("\n"));
    expect(v.lines.slice(1).map((l) => l.text)).toEqual(["直しました", "Bash（npm test）", "RUNner：run_checks"]);
  });

  it("ランナー 0.8.3 以前（始まりの行が無い）は「まだ始まっていない」のまま＝ペインを開かない", () => {
    const v = runLogView([CL_TEXT("やります"), CL_TOOL("Read", { file_path: "a" })].join("\n"));
    expect(v.running).toBe(false);
    expect(v.runId).toBeNull();
  });

  it("途中から始まる末尾・壊れた行・JSON でない行は読み飛ばす", () => {
    const v = runLogView(`tle":"x"}\n{broken\nError: x\n${START("r1")}\n`);
    expect(v.runId).toBe("r1");
  });
});

describe("RunStartSeen：同じ依頼でペインを2回開かない", () => {
  it("動いている依頼を1回だけ返す。終わった依頼・別の依頼は別に扱う", () => {
    const seen = new RunStartSeen();
    const log1 = [START("r1"), CL_TEXT("a")].join("\n");
    expect(seen.check("1a2b3c4d", log1)?.runId).toBe("r1");
    expect(seen.check("1a2b3c4d", `${log1}\n${CL_TEXT("b")}`)).toBeNull();
    expect(seen.check("1a2b3c4d", `${log1}\n${END("r1")}`)).toBeNull();
    expect(seen.check("1a2b3c4d", `${log1}\n${END("r1")}\n${START("r2")}`)?.runId).toBe("r2");
    expect(seen.check("ffff0000", [START("r9"), END("r9")].join("\n"))).toBeNull();
  });
});

describe("受け箱（.run-control）", () => {
  it("場所はゴールの作業フォルダの1つ上の .run-control/<ゴール8桁>/<番号>.json（AI が動く場所の外）", () => {
    expect(controlPath("D:/run-work/1a2b3c4d", "1a2b3c4d", "u1_abc")).toBe("D:/run-work/.run-control/1a2b3c4d/u1_abc.json");
    expect(controlPath("C:\\Users\\a\\run-work\\1a2b3c4d\\", "1a2b3c4d", "x")).toBe("C:\\Users\\a\\run-work/.run-control/1a2b3c4d/x.json");
  });

  it("🚨 形の合わない番号・フォルダとゴールの食い違いには書かない（ほかの場所に書かない）", () => {
    expect(controlPath("D:/run-work/1a2b3c4d", "1a2b3c4d", "../../evil")).toBeNull();
    expect(controlPath("D:/run-work/1a2b3c4d", "1a2b3c4d", "a b")).toBeNull();
    expect(controlPath("D:/run-work/1a2b3c4d", "1a2b3c4d", "x".repeat(65))).toBeNull();
    expect(controlPath("D:/run-work/ffff0000", "1a2b3c4d", "x")).toBeNull();
    expect(controlPath("D:/run-work/1a2b3c4d", "../x", "x")).toBeNull();
    expect(controlPath("1a2b3c4d", "1a2b3c4d", "x")).toBeNull();
  });

  it("🚨 書いている途中の名前はランナーが読まない形（<番号>.json ではない）", () => {
    const id = newControlId();
    const temp = controlTempName(id)!;
    expect(temp).not.toMatch(/^[A-Za-z0-9_-]{1,64}\.json$/);
    expect(temp.startsWith(id)).toBe(true);
    expect(controlTempName("../x")).toBeNull();
  });

  it("番号はランナーの名前の決まりに合う・重ならない", () => {
    const a = newControlId(1_700_000_000_000, () => 0.1);
    const b = newControlId(1_700_000_000_000, () => 0.2);
    expect(a).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(a).not.toBe(b);
  });

  it("中身：止める／前後の空白を落とした指示。空・長すぎる指示は作らない", () => {
    expect(JSON.parse(controlBody({ stop: true })!)).toEqual({ stop: true });
    expect(JSON.parse(controlBody({ note: "  見出しを短く  " })!)).toEqual({ note: "見出しを短く" });
    expect(controlBody({ note: "   " })).toBeNull();
    expect(controlBody({ note: "あ".repeat(RUN_NOTE_MAX + 1) })).toBeNull();
    // 上限ちょうどでも 8KB（ランナーが読む上限）を超えない
    expect(new TextEncoder().encode(controlBody({ note: "あ".repeat(RUN_NOTE_MAX) })!).length).toBeLessThanOrEqual(8192);
  });
});

describe("ペインを開く頼み", () => {
  it("受け取り手がいなければ false。ゴールの番号の形が合わなければ頼まない", () => {
    expect(requestRunPane({ key: "1a2b3c4d", folder: "D:/run-work/1a2b3c4d", title: "t" })).toBe(false);
    const got: string[] = [];
    const off = onRunPane((r) => got.push(r.key));
    expect(requestRunPane({ key: "../x", folder: "D:/x", title: "t" })).toBe(false);
    expect(requestRunPane({ key: "1a2b3c4d", folder: "D:/run-work/1a2b3c4d", title: "t" })).toBe(true);
    expect(got).toEqual(["1a2b3c4d"]);
    off();
  });
});
