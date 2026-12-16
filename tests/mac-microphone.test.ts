import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// 理由の文が無いと、macOS はマイクの許可を聞かずに断る。入れ忘れてもビルドは通るので、ここで止める。
it("macOS にマイクを使う理由を伝える文がある", () => {
  const plist = readFileSync("src-tauri/Info.plist", "utf8");
  expect(plist).toMatch(/<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]{10,}<\/string>/);
});
