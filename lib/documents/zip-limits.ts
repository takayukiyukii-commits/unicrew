// T3 Code 64fe9a63 packages/client-runtime/src/zip/{boundedZip,zipDirectory}.ts
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export const ZIP_LIMIT = 50 * 1024 * 1024;
export const ENTRY_LIMIT = 10 * 1024 * 1024;
export const MAX_ENTRIES = 2048;
export const MAX_RATIO = 200;

export type ArchiveErrorCode =
  | "zip-unreadable" | "zip64-unsupported" | "zip64-damaged" | "zip-directory-damaged"
  | "archive-path-too-long" | "archive-too-many-entries" | "archive-expanded-too-large"
  | "office-invalid" | "office-not-open-xml"
  | "password-required" | "password-incorrect" | "encryption-unsupported";

export class ZipError extends Error {
  constructor({ code }: { code: ArchiveErrorCode }) {
    super(code);
  }
}

export function archiveName(raw: string) {
  if (raw.length > 1024 || raw.includes("\\") || /^(?:\/|[a-z]:)/i.test(raw) ||
      Array.from(raw).some((ch) => ch < " " || ch === "\u007f" || ch === "\ufffd") || raw.split("/").includes("..")) {
    throw new ZipError({ code: "zip-directory-damaged" });
  }
  const name = raw.split("/").filter((s) => s !== "" && s !== ".").join("/");
  if (!name) throw new ZipError({ code: "zip-directory-damaged" });
  return name;
}

export function verifyEntrySize(expanded: number, compressed: number, used: number, size: number) {
  if (![expanded, compressed, used, size].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      expanded > ENTRY_LIMIT || compressed > size || used + expanded > ZIP_LIMIT ||
      used + expanded > size * MAX_RATIO || expanded > Math.max(1, compressed) * MAX_RATIO) {
    throw new ZipError({ code: "archive-expanded-too-large" });
  }
  return used + expanded;
}

const CP437_HIGH_BYTES =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒ" +
  "áíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
  "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀" +
  "αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// 文字コードの指定がない古いZIPでも、違うファイル名が同じ記号に置き換わらないようにする。
export function decodeFileName(name: string[] | Uint8Array) {
  const raw = Array.isArray(name) ? Uint8Array.from(name, (char) => char.charCodeAt(0)) : name;
  try {
    return utf8.decode(raw);
  } catch {
    return Array.from(raw, (byte) =>
      byte < 128 ? String.fromCharCode(byte) : CP437_HIGH_BYTES[byte - 128],
    ).join("");
  }
}

export function checkZipDirectory(bytes: ArrayBuffer, entryLimit = 2048) {
  // 一覧を全件読み込む前に、実際の件数と長さを確かめる。
  const view = new DataView(bytes);
  let expected = 0;
  let directoryEnd = -1;
  let directorySize = 0;
  for (
    let offset = bytes.byteLength - 22;
    offset >= Math.max(0, bytes.byteLength - 65557);
    offset--
  ) {
    if (view.getUint32(offset, true) !== 0x06054b50) continue;
    if (offset + 22 + view.getUint16(offset + 20, true) !== bytes.byteLength)
      throw new ZipError({ code: "zip-unreadable" });
    let count = view.getUint16(offset + 10, true);
    directorySize = view.getUint32(offset + 12, true);
    let directoryOffset = view.getUint32(offset + 16, true);
    directoryEnd = offset;
    if (
      [4, 6, 8, 10].some((field) => view.getUint16(offset + field, true) === 0xffff) ||
      directorySize === 0xffffffff ||
      directoryOffset === 0xffffffff
    ) {
      const locator = offset - 20;
      const record = locator - 56;
      // 欄外の注記の中で同じ目印が見つかる場合は、読み方が複数あるため扱わない。
      for (let candidate = bytes.byteLength - 4; candidate > locator; candidate--)
        if (view.getUint32(candidate, true) === 0x07064b50)
          throw new ZipError({ code: "zip64-unsupported" });
      if (
        record < 0 ||
        view.getUint32(locator, true) !== 0x07064b50 ||
        view.getUint32(record, true) !== 0x06064b50 ||
        view.getBigUint64(record + 4, true) !== 44n ||
        view.getUint32(record + 16, true) !== 0 ||
        view.getUint32(record + 20, true) !== 0 ||
        view.getUint32(locator + 4, true) !== 0 ||
        view.getUint32(locator + 16, true) !== 1 ||
        view.getBigUint64(locator + 8, true) !== BigInt(record)
      )
        throw new ZipError({ code: "zip64-unsupported" });
      const records = view.getBigUint64(record + 32, true);
      const size = view.getBigUint64(record + 40, true);
      const start = view.getBigUint64(record + 48, true);
      if (
        records > BigInt(entryLimit) ||
        size > BigInt(record) ||
        start > BigInt(record) ||
        view.getBigUint64(locator + 8, true) !== start + size ||
        view.getBigUint64(record + 24, true) !== records
      )
        throw new ZipError({ code: "zip64-damaged" });
      count = Number(records);
      directorySize = Number(size);
      directoryOffset = Number(start);
      directoryEnd = record;
    }
    expected = count;
    if (count > entryLimit) throw new ZipError({ code: "archive-too-many-entries" });
    if (directoryOffset > directoryEnd - directorySize)
      throw new ZipError({ code: "zip-directory-damaged" });
    break;
  }
  if (directoryEnd < 0 || directorySize > directoryEnd)
    throw new ZipError({ code: "zip-unreadable" });
  let records = 0;
  let encrypted = false;
  for (let offset = directoryEnd - directorySize; offset < directoryEnd;) {
    if (offset + 46 > directoryEnd || view.getUint32(offset, true) !== 0x02014b50)
      throw new ZipError({ code: "zip-directory-damaged" });
    if (++records > entryLimit) throw new ZipError({ code: "archive-too-many-entries" });
    encrypted ||= (view.getUint16(offset + 8, true) & 1) !== 0;
    const nameLength = view.getUint16(offset + 28, true);
    if (nameLength > 1024) throw new ZipError({ code: "archive-path-too-long" });
    offset +=
      46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    if (offset > directoryEnd) throw new ZipError({ code: "zip-directory-damaged" });
  }
  if (records !== expected) throw new ZipError({ code: "zip-directory-damaged" });
  return { encrypted, records };
}
