// T3 Code 64fe9a63 packages/client-runtime/src/zip/{boundedZip,encryptedZip}.ts
// の読込上限と出力先の検査を、通常のZIPとパスワード付きの両方に適用。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import {
  ERR_AMBIGUOUS_ARCHIVE, ERR_UNSAFE_FILENAME, ERR_ENCRYPTED_CENTRAL_DIRECTORY,
  ERR_ENCRYPTED, ERR_INVALID_PASSWORD, ERR_INVALID_CRC32, ERR_INVALID_COMPRESSED_DATA,
  ERR_INVALID_UNCOMPRESSED_SIZE, ERR_UNSUPPORTED_ENCRYPTION, ERR_UNSUPPORTED_COMPRESSION,
  Uint8ArrayReader, ZipReader, type FileEntry,
} from "@zip.js/zip.js/index-native.js";
import { archiveName, checkZipDirectory, decodeFileName, verifyEntrySize, ZIP_LIMIT, ZipError } from "./zip-limits";

export type Archive = Map<string, Uint8Array<ArrayBuffer>>;

async function readEntry(entry: FileEntry, password?: string) {
  const content = new Uint8Array(entry.uncompressedSize);
  let offset = 0;
  try {
    await entry.getData(new WritableStream<Uint8Array>({
      write(chunk) {
        if (offset + chunk.length > content.length) throw new ZipError({ code: "archive-expanded-too-large" });
        content.set(chunk, offset);
        offset += chunk.length;
      },
    }), {
      ...(entry.encrypted ? { password } : {}),
      checkCrc32: true, checkAuthenticationCode: true, checkOverlappingEntry: true,
      checkLocalFilename: true, useWebWorkers: false,
    });
  } catch (error) {
    if (entry.encrypted && entry.zipCrypto && error instanceof Error &&
        [ERR_INVALID_CRC32, ERR_INVALID_COMPRESSED_DATA, ERR_INVALID_UNCOMPRESSED_SIZE].includes(error.message)) {
      throw new ZipError({ code: "password-incorrect" });
    }
    throw error;
  }
  if (offset !== entry.uncompressedSize) throw new ZipError({ code: "zip-directory-damaged" });
  return content;
}

// ディスクに展開しない。名前や長さが曖昧なら、途中の一覧を見せずに止める。
export async function readZip(bytes: ArrayBuffer, password?: string): Promise<Archive> {
  if (bytes.byteLength > ZIP_LIMIT) throw new ZipError({ code: "archive-expanded-too-large" });
  const { encrypted, records } = checkZipDirectory(bytes);
  if (encrypted && password === undefined) throw new ZipError({ code: "password-required" });
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)), {
    useWebWorkers: false,
    decodeText: (name, encoding, type) =>
      type === "filename" && encoding !== "utf-8" ? decodeFileName(name) : undefined,
  });
  try {
    const list = await reader.getEntries();
    if (list.length !== records) throw new ZipError({ code: "zip-directory-damaged" });
    const entries = new Map<string, FileEntry>();
    let total = 0;
    for (const entry of list) {
      if (entry.directory && (entry.filename === "./" || entry.filename === ".")) continue;
      const name = archiveName(entry.filename);
      total = verifyEntrySize(entry.uncompressedSize, entry.compressedSize, total, bytes.byteLength);
      if (entry.directory) continue;
      if (entries.has(name)) throw new ZipError({ code: "zip-directory-damaged" });
      entries.set(name, entry);
    }
    const files: Archive = new Map();
    for (const [name, entry] of entries) files.set(name, await readEntry(entry, password));
    return files;
  } catch (cause) {
    if (cause instanceof Error) {
      if (cause.message === ERR_INVALID_PASSWORD || cause.message === ERR_ENCRYPTED) {
        throw new ZipError({ code: "password-incorrect" });
      }
      if (cause.message === ERR_AMBIGUOUS_ARCHIVE || cause.message === ERR_UNSAFE_FILENAME) {
        throw new ZipError({ code: "zip-directory-damaged" });
      }
      if (cause.message === ERR_UNSUPPORTED_ENCRYPTION || cause.message === ERR_UNSUPPORTED_COMPRESSION ||
          cause.message === ERR_ENCRYPTED_CENTRAL_DIRECTORY) {
        throw new ZipError({ code: "encryption-unsupported" });
      }
    }
    throw cause;
  } finally {
    await reader.close();
  }
}
