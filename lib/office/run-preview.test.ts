// @vitest-environment node
import { describe, expect, it } from "vitest";
import { absPath, localUrlsIn, previewLabel, runPreviews } from "./run-preview";

const J = (o: unknown) => JSON.stringify(o);
const START = (run_id: string) => J({ type: "run.started", run_id, goal_id: "1a2b3c4d-0000", title: "LP を作る", agent: "claude", at: "2026-12-04T10:00:00Z" });
const CL_TOOL = (name: string, input: unknown) => J({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
const CL_RESULT = (content: unknown) => J({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content }] } });
const CL_TEXT = (text: string) => J({ type: "assistant", message: { content: [{ type: "text", text }] } });
const F = "D:/work/1a2b3c4d";

describe("runPreviews：RUNner の記録から見られるページを拾う", () => {
  it("開発サーバーの出力の URL と、書いた .html を新しい順に拾う", () => {
    const v = runPreviews([START("r1"), CL_TOOL("Write", { file_path: "site/index.html", content: "<h1>x</h1>" }), CL_RESULT("  ▲ Next.js\n  - Local:        http://localhost:3000\n")].join("\n"), F);
    expect(v).toEqual([{ kind: "url", url: "http://localhost:3000" }, { kind: "file", file: "D:/work/1a2b3c4d/site/index.html" }]);
  });

  it("0.0.0.0 は localhost に寄せる・末尾の句読点は落とす・外の URL は拾わない", () => {
    expect(localUrlsIn("Serving on http://0.0.0.0:8080/ と https://example.com、http://127.0.0.1:5173/app。")).toEqual(["http://localhost:8080/", "http://127.0.0.1:5173/app"]);
    expect(runPreviews(CL_TEXT("公開しました：https://example.com/lp"), F)).toEqual([]);
  });

  it("配列の道具の結果・AI の文・Codex の出力とファイルの変更も読む", () => {
    const v = runPreviews([
      CL_RESULT([{ type: "text", text: "ready on http://localhost:4321" }]),
      J({ type: "item.completed", item: { type: "command_execution", command: "npm run dev", aggregated_output: "VITE ready  ➜  Local: http://localhost:5173/" } }),
      J({ type: "item.completed", item: { type: "file_change", changes: [{ path: "C:\\work\\lp\\index.html", kind: "add" }, { path: "a.css", kind: "add" }] } }),
    ].join("\n"), F);
    expect(v.map((p) => previewLabel(p))).toEqual(["index.html", "localhost:5173/", "localhost:4321"]);
  });

  it("同じ物は1つにまとめ、新しい方へ動かす・5件まで", () => {
    const lines = [CL_RESULT("http://localhost:3000"), ...[1, 2, 3, 4, 5].map((i) => CL_TOOL("Edit", { file_path: `p${i}.html` })), CL_RESULT("http://localhost:3000")];
    const v = runPreviews(lines.join("\n"), F);
    expect(v.length).toBe(5);
    expect(v[0]).toEqual({ kind: "url", url: "http://localhost:3000" });
  });

  it("新しい依頼が始まったら前の依頼の物は捨てる・始まりが押し出されたら前の回の物を引き継ぐ", () => {
    const first = runPreviews([START("r1"), CL_RESULT("http://localhost:3000")].join("\n"), F);
    expect(runPreviews([START("r2"), CL_TOOL("Write", { file_path: "b.html" })].join("\n"), F, first)).toEqual([{ kind: "file", file: "D:/work/1a2b3c4d/b.html" }]);
    expect(runPreviews(CL_TOOL("Write", { file_path: "c.html" }), F, first).map(previewLabel)).toEqual(["c.html", "localhost:3000"]);
  });

  it(".html 以外の書き込み・読めない行は無視する", () => {
    expect(runPreviews([CL_TOOL("Write", { file_path: "a.ts" }), CL_TOOL("Read", { file_path: "x.html" }), "{壊れた行", "ただの文"].join("\n"), F)).toEqual([]);
  });

  it("道：相対は作業の置き場につなぐ・絶対はそのまま", () => {
    expect(absPath("./out/a.html", "D:/w/")).toBe("D:/w/out/a.html");
    expect(absPath("C:\\x\\a.html", "D:/w")).toBe("C:\\x\\a.html");
    expect(absPath("/tmp/a.html", "D:/w")).toBe("/tmp/a.html");
  });
});
