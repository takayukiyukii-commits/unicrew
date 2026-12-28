// @vitest-environment node
import { expect, it } from "vitest";
import { readerError } from "./reader";
import { zipIndex, zipPreview } from "./zip-preview";
import type { Archive } from "./zip";
import { TABLE_BYTES } from "../delimited";

it("ZIP内で実際の順と名前を保ち、ファイル名を入力として開き直さない", () => {
  const files: Archive = new Map([
    ["A/例.txt", new TextEncoder().encode("あ")],
    ["B/例.txt", new TextEncoder().encode("い")],
    ["page.html", new TextEncoder().encode("<script>skip</script>")],
    ["data.raw", Uint8Array.of(0xc0, 0x80)],
    ["icon.png", Uint8Array.of(137, 80, 78, 71)],
    ["表.TSV", new TextEncoder().encode("A\tB")],
  ]);
  const index = zipIndex(files);
  expect(index.items.map((item) => item.name)).toEqual([...files.keys()]);
  expect(zipPreview(index, files, 1)).toMatchObject({ type: "text", text: "い" });
  expect(zipPreview(index, files, 2)).toMatchObject({ type: "text", text: "<script>skip</script>" });
  expect(zipPreview(index, files, 3)).toEqual({ type: "notice", message: "zip.unsupported" });
  const img = zipPreview(index, files, 4);
  expect(img.type).toBe("image");
  if (img.type === "image") expect(img.data).not.toBe(files.get("icon.png")?.buffer);
  expect(zipPreview(index, files, 5)).toMatchObject({ type: "text", separator: "\t" });
  for (const n of [-1, 6, 2.5]) expect(() => zipPreview(index, files, n)).toThrow();
});

it("文字の切れ目と1行の上限を守り、見えない部分にある文字化けも区別する", () => {
  const read = (bytes: Uint8Array<ArrayBuffer>) => {
    const files: Archive = new Map([["long.txt", bytes]]);
    return zipPreview(zipIndex(files), files, 0);
  };
  const bytes = new TextEncoder().encode("a\n" + "b".repeat(TABLE_BYTES - 3) + "春\na");
  const result = read(bytes);
  expect(result).toMatchObject({ type: "text", clipped: true });
  if (result.type === "text") expect(result.text.length).toBe(TABLE_BYTES - 1);
  bytes[bytes.length - 1] = 0xff;
  expect(read(bytes)).toEqual({ type: "notice", message: "zip.unsupported" });
  expect(read(new Uint8Array(TABLE_BYTES + 1).fill(65))).toMatchObject({ message: "previewPane.longLine" });
});

it("画面に出す文は失敗の種類から決め、入力した値を含めない", () => {
  expect(readerError(new Error("password-incorrect"), "zip")).toBe("password-incorrect");
  expect(readerError(new Error("password-required"), "zip")).toBe("password-required");
  expect(readerError(new Error("encryption-unsupported"), "zip")).toBe("doc.unsupportedEncryption");
  expect(readerError(new Error("unknown:file"), "zip")).toBe("doc.read");
});
