import { describe, expect, it } from "vitest";
import { isFailedMessage, looksLikeFailure } from "./message-failure";

describe("失敗した返事の見分け", () => {
  it("印があれば、どの言語の文でも失敗と分かる", () => {
    expect(isFailedMessage({ failed: true, content: "Something else" })).toBe(true);
  });
  it.each(["**エラー**: x", "**起動エラー (Codex)**: x", "**起動エラー**", "**Error**: x", "**Startup error (Claude)**: x"])(
    "印が無い前の版の会話は文頭で見分ける: %s", (content) => {
      expect(isFailedMessage({ content })).toBe(true);
    });
  it("ふつうの返事と空の返事は失敗にしない", () => {
    expect(isFailedMessage({ content: "エラーの直し方を説明します" })).toBe(false);
    expect(looksLikeFailure(null)).toBe(false);
  });
});
