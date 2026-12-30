// @vitest-environment node
import { describe, expect, it } from "vitest";
import { permissionResult, translate } from "@/sidecar/claude-sdk/args";

describe("Claude の引数を SDK の設定に直す", () => {
  it("毎回聞くときは編集や検索の事前許可を与えない", () => {
    expect(translate(["--permission-mode", "default", "--permission-prompt-tool", "stdio"]))
      .toEqual({ ask: true, permissionMode: "default", extraArgs: {} });
  });
  it("Rust が組む引数を、SDK が付けるものと残りに分ける", () => {
    const t = translate(["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose",
      "--mcp-config", '{"mcpServers":{}}', "--resume", "sid-1", "--append-system-prompt-file", "C:/t/p.txt",
      "--model", "claude-opus-5-5", "--effort", "ultra", "--autocompact", "auto", "--settings", '{"a":1}',
      "--permission-mode", "plan", "--allowedTools=WebSearch,WebFetch", "--permission-prompt-tool", "stdio"]);
    expect(t).toEqual({
      ask: true, resume: "sid-1", appendFile: "C:/t/p.txt", permissionMode: "plan", allowedTools: ["WebSearch", "WebFetch"],
      extraArgs: { "mcp-config": '{"mcpServers":{}}', model: "claude-opus-5-5", effort: "ultra", autocompact: "auto", settings: '{"a":1}' },
    });
  });

  it("値を取る旗は、値が - で始まっても値として読む", () => {
    expect(translate(["--append-system-prompt", "- 箇条書きの決まり\n- 2つ目", "--verbose"]))
      .toEqual({ ask: false, append: "- 箇条書きの決まり\n- 2つ目", extraArgs: {} });
  });

  it("スマホから届いた資料の置き場は、空白や日本語があっても1つの値のまま渡す", () => {
    expect(translate(["--add-dir=C:\\data\\資料 置き場\\chat", "--model", "x"])).toEqual({ ask: false, extraArgs: { "add-dir": "C:\\data\\資料 置き場\\chat", model: "x" } });
  });

  it("値の無い旗は null。許可を画面に回さない起動では ask を立てない", () => {
    expect(translate(["--strict-mcp-config", "--model", "x"])).toEqual({ ask: false, extraArgs: { "strict-mcp-config": null, model: "x" } });
  });

  it("知らない形・重なり・想定外の値は止める", () => {
    for (const argv of [["--model", "a", "--model", "b"], ["positional"], ["--permission-mode", "bypassPermissions"],
      ["--output-format", "text"], ["--permission-prompt-tool", "mcp__x"], ["--resume"], ["-x"],
      ["--append-system-prompt", "a", "--append-system-prompt-file", "b"]]) {
      expect(() => translate(argv), argv.join(" ")).toThrow();
    }
  });

  it("許可の返事は入力を空で潰さず、断るときは許可しない", () => {
    const input = { command: "npm test" };
    expect(permissionResult({ behavior: "allow" }, input)).toEqual({ behavior: "allow", updatedInput: input });
    expect(permissionResult({ behavior: "allow", updatedInput: { x: 1 }, updatedPermissions: [{ type: "addRules" }] }, input))
      .toEqual({ behavior: "allow", updatedInput: { x: 1 }, updatedPermissions: [{ type: "addRules" }] });
    for (const reply of [undefined, null, "allow", { behavior: "deny" }, { behavior: "Allow" }]) {
      expect(permissionResult(reply, input).behavior).toBe("deny");
    }
  });
});
