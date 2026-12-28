// @vitest-environment node
import { describe, expect, it } from "vitest";
import { canEnter, goalFolder, isGoalKey, onResumePane, requestResumePane, resumeCommand, sessionFromRunLog } from "./run-resume";

const CL = "6f1c2a9e-1b2c-4d3e-8f90-0a1b2c3d4e5f";
const CL2 = "0b7a1c2d-3e4f-4a5b-9c6d-7e8f9a0b1c2d";
const CX = "019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b";
const J = (o: unknown) => JSON.stringify(o);

describe("sessionFromRunLog：記録から会話の番号を読む", () => {
  it("Claude Code：各行の session_id から読む（いちばん新しい物）", () => {
    const log = [
      J({ type: "system", subtype: "init", session_id: CL }),
      J({ type: "assistant", message: { content: [] }, session_id: CL }),
      J({ type: "result", subtype: "success", session_id: CL2 }),
    ].join("\n");
    expect(sessionFromRunLog(log)).toEqual({ agent: "claude", id: CL2 });
  });

  it("Codex：thread.started の thread_id から読む", () => {
    const log = [J({ type: "thread.started", thread_id: CX }), J({ type: "turn.started" }), J({ type: "item.completed", item: { type: "agent_message", text: "x" } })].join("\n");
    expect(sessionFromRunLog(log)).toEqual({ agent: "codex", id: CX });
  });

  it("末尾だけ（行の途中から始まる）・JSON でない行・エラー文が混ざっても読める", () => {
    const log = `ion_id":"${CL}"}\nError: something\n[ランナー] 受け取りました\n${J({ type: "result", session_id: CL })}\n`;
    expect(sessionFromRunLog(log)).toEqual({ agent: "claude", id: CL });
  });

  it("番号が見つからなければ null", () => {
    expect(sessionFromRunLog("")).toBeNull();
    expect(sessionFromRunLog(J({ type: "turn.completed" }))).toBeNull();
  });

  it("🚨 形の合わない番号は読まない（AI の出力に紛れたコマンドを、ターミナルに打ち込ませない）", () => {
    const evil = [
      J({ type: "result", session_id: `${CL}; rm -rf ~` }),
      J({ type: "result", session_id: `$(calc.exe)` }),
      J({ type: "thread.started", thread_id: `${CX} && shutdown /s` }),
      J({ type: "result", session_id: `${CL}\nwhoami` }),
      J({ type: "result", session_id: 12345 }),
    ].join("\n");
    expect(sessionFromRunLog(evil)).toBeNull();
  });
});

describe("resumeCommand：続きを開くコマンド", () => {
  it("Claude Code と Codex", () => {
    expect(resumeCommand({ agent: "claude", id: CL })).toBe(`claude --resume ${CL}`);
    expect(resumeCommand({ agent: "codex", id: CX })).toBe(`codex resume ${CX}`);
  });
  it("🚨 形の合わない番号には作らない（直接渡されても）", () => {
    expect(resumeCommand({ agent: "claude", id: `${CL}; calc` })).toBeNull();
    expect(resumeCommand({ agent: "codex", id: "" })).toBeNull();
    expect(resumeCommand({ agent: "other" as never, id: CL })).toBeNull();
  });
});

describe("フォルダと入ってよいか", () => {
  it("ゴールの番号は16進8桁だけ", () => {
    expect(isGoalKey("1a2b3c4d")).toBe(true);
    expect(isGoalKey("1a2b3c4")).toBe(false);
    expect(isGoalKey("../../x")).toBe(false);
    expect(isGoalKey("_selftest")).toBe(false);
  });
  it("作業フォルダは RUNner の作業フォルダ＋番号。番号の形が合わなければ作らない", () => {
    expect(goalFolder("D:/run-work/", "1a2b3c4d")).toBe("D:/run-work/1a2b3c4d");
    expect(goalFolder("D:/run-work", "../etc")).toBeNull();
    expect(goalFolder("", "1a2b3c4d")).toBeNull();
  });
  it("AI が作業している最中は入れない", () => {
    expect(canEnter("working")).toBe(false);
    expect(canEnter("waiting")).toBe(true);
    expect(canEnter("done")).toBe(true);
  });
});

describe("ターミナルへの頼み", () => {
  it("受け取り手がいなければ false、いれば全員に届く。開けたと答えた受け取り手がいるときだけ true", () => {
    expect(requestResumePane({ cwd: "D:/run-work/1a2b3c4d", command: `claude --resume ${CL}`, label: "1a2b3c4d" })).toBe(false);
    const got: string[] = [];
    let full = false;
    const off1 = onResumePane((r) => {
      got.push(`a:${r.command}`);
      return !full;
    });
    const off2 = onResumePane((r) => {
      got.push(`b:${r.cwd}`);
    });
    expect(requestResumePane({ cwd: "D:/run-work/1a2b3c4d", command: "c", label: "1a2b3c4d" })).toBe(true);
    expect(got).toEqual(["a:c", "b:D:/run-work/1a2b3c4d"]);
    // 🚨 満杯で開けなかったら false（「入った」と覚えない）
    full = true;
    expect(requestResumePane({ cwd: "D:/run-work/1a2b3c4d", command: "c", label: "1a2b3c4d" })).toBe(false);
    off1();
    off2();
    expect(requestResumePane({ cwd: "x", command: "c", label: "l" })).toBe(false);
  });
});

describe("監査 2026-12-03：いちばん新しい依頼の会話だけ／読む上限が Rust と同じ", () => {
  it("新しい依頼が続きから開けない AI だったら、前の依頼の別の会話を開かない（run.started で読み直す）", () => {
    const log = [
      J({ type: "run.started", run_id: "r1", agent: "claude" }),
      J({ type: "result", session_id: CL }),
      J({ type: "run.ended", run_id: "r1", code: 0 }),
      J({ type: "run.started", run_id: "r2", agent: "muse" }),
      J({ type: "run.ended", run_id: "r2", code: 0 }),
    ].join("\n");
    expect(sessionFromRunLog(log)).toBeNull();
    // 新しい依頼が同じ会話の続きなら、その番号を返す
    expect(sessionFromRunLog(`${log}\n${J({ type: "run.started", run_id: "r3", agent: "claude" })}\n${J({ type: "result", session_id: CL2 })}`)).toEqual({ agent: "claude", id: CL2 });
  });
  it("🚨 さかのぼる上限（RUN_ENTER_MAX_BYTES）は、Rust の file_tail が返す上限と同じ", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const { RUN_ENTER_MAX_BYTES } = await import("./run-resume");
    const rs = readFileSync(resolve(__dirname, "../../src-tauri/src/lib.rs"), "utf8");
    const m = /const FILE_TAIL_MAX: u64 = ([0-9 *_]+);/.exec(rs);
    expect(m).not.toBeNull();
    const rust = Function(`return ${m![1].replace(/_/g, "")}`)() as number;
    expect(rust).toBeGreaterThanOrEqual(RUN_ENTER_MAX_BYTES);
    expect(/max_bytes\.min\(size\)\.min\(FILE_TAIL_MAX\)/.test(rs)).toBe(true);
  });
});
