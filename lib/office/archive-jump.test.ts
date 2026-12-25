// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { finishArchive, pendingArchive, requestArchive, takeArchiveRequest } from "./archive-jump";

describe("対応済みへ移る合図", () => {
  it("受け取り手ごとに1回だけ受け取れる", () => {
    requestArchive(1000);
    expect(pendingArchive("list", 1001)).toBe(true);
    expect(takeArchiveRequest("list", 1001)).toBe(true);
    expect(takeArchiveRequest("list", 1002)).toBe(false);
    expect(takeArchiveRequest("shell", 1002)).toBe(true);
    expect(takeArchiveRequest("search", 1002)).toBe(true);
  });
  it("5秒のあいだは待ち、過ぎたら捨てる（あとで勝手に束を開かない）", () => {
    requestArchive(1000);
    expect(pendingArchive("shell", 1000 + 4999)).toBe(true);
    expect(takeArchiveRequest("list", 1000 + 4999)).toBe(true);
    requestArchive(1000);
    expect(takeArchiveRequest("list", 1000 + 5001)).toBe(false);
    expect(pendingArchive("shell", 1000 + 5001)).toBe(false);
    expect(takeArchiveRequest("shell", 1000 + 5002)).toBe(false);
  });
  it("見るだけでは受け取らない（一覧を出すほうは、見出しへ移れるまで出し続ける）", () => {
    requestArchive(1000);
    expect(pendingArchive("shell", 1001)).toBe(true);
    expect(pendingArchive("shell", 1002)).toBe(true);
    finishArchive();
  });
  it("見出しへ移れたら、残りの合図を捨てる", () => {
    requestArchive(1000);
    finishArchive();
    expect(pendingArchive("shell", 1001)).toBe(false);
    expect(takeArchiveRequest("search", 1001)).toBe(false);
  });
});
