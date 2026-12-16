// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import { ENTRY_LIMIT, MAX_ENTRIES, ZIP_LIMIT, archiveName, checkZipDirectory, decodeFileName, verifyEntrySize } from "./zip-limits";
import { readZip } from "./zip";

async function zip(password?: string) {
  const out = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 0 });
  await out.add("文書/", undefined, { directory: true });
  await out.add("文書/価格.txt", new Uint8ArrayReader(new TextEncoder().encode("価格 1000")), { password });
  return new Uint8Array(await out.close()).buffer;
}

describe("ZIPの内容を読む", () => {
  it("UTF-8や従来のファイル名を保持して文書の内容を取り出す", async () => {
    const bytes = await zip();
    expect(checkZipDirectory(bytes)).toEqual({ records: 2, encrypted: false });
    const entries = await readZip(bytes);
    expect([...entries.keys()]).toEqual(["文書/価格.txt"]);
    expect(new TextDecoder().decode(entries.get("文書/価格.txt"))).toBe("価格 1000");
    expect(decodeFileName(Uint8Array.of(128, 46, 116))).toBe("Ç.t");
    expect(decodeFileName(new TextEncoder().encode("表1"))).toBe("表1");
  });
  it("別の文書や再読込でパスワードを引き継がない", async () => {
    const pass = "local-fixture";
    const bytes = await zip(pass);
    await expect(readZip(bytes)).rejects.toThrow("password-required");
    await expect(readZip(bytes, "incorrect")).rejects.toThrow("password-incorrect");
    expect((await readZip(bytes, pass)).size).toBe(1);
    await expect(readZip(bytes)).rejects.toThrow("password-required");
  });
  it("一覧の件数違い、壊れた目次、重複し得る親や絶対位置を弾く", async () => {
    const bytes = await zip();
    expect(() => checkZipDirectory(bytes, 1)).toThrow("archive-too-many-entries");
    const view = new DataView(bytes);
    view.setUint16(bytes.byteLength - 12, 1, true);
    expect(() => checkZipDirectory(bytes)).toThrow("zip-directory-damaged");
    view.setUint16(bytes.byteLength - 12, MAX_ENTRIES + 1, true);
    expect(() => checkZipDirectory(bytes)).toThrow("archive-too-many-entries");
    expect(() => checkZipDirectory(bytes.slice(0, 8))).toThrow();
    expect(archiveName("./日本語/価格.txt")).toBe("日本語/価格.txt");
    for (const raw of ["", "../a", "d/../a", "C:/a", "/a", "a\\b", "x".repeat(1025), "a\nb"]) {
      expect(() => archiveName(raw)).toThrow();
    }
  });
  it("圧縮率、1件の大きさ、総量を別々に検査する", () => {
    expect(verifyEntrySize(20000, 100, 0, 1024)).toBe(20000);
    expect(verifyEntrySize(ENTRY_LIMIT, ENTRY_LIMIT, ZIP_LIMIT - ENTRY_LIMIT, ZIP_LIMIT)).toBe(ZIP_LIMIT);
    expect(() => verifyEntrySize(20001, 100, 0, 1024)).toThrow();
    expect(() => verifyEntrySize(5, 10, 20000, 100)).toThrow();
    expect(() => verifyEntrySize(ENTRY_LIMIT + 1, ENTRY_LIMIT, 0, ZIP_LIMIT)).toThrow();
    expect(() => verifyEntrySize(1, 1, ZIP_LIMIT, ZIP_LIMIT)).toThrow();
    expect(() => verifyEntrySize(NaN, 1, 0, ZIP_LIMIT)).toThrow();
  });
});
