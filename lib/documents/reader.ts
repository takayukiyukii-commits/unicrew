// ファイル名と添字の対応は読み込み時に固定する。表示中の絞り込みや並べ替えで送り先を変えない。
export type OfficeKind = "docx" | "xlsx" | "pptx";
export type ReaderKind = "zip" | "sqlite" | "epub" | OfficeKind;
export type PageBlock =
  | { type: "heading" | "paragraph" | "bullet" | "code" | "quote"; text: string }
  | { type: "picture"; name: string; alt: string; data: ArrayBuffer }
  | { type: "table"; rows: string[][] };
export type ReaderArticle = { type: "article"; blocks: PageBlock[]; clipped: boolean };
export type ReaderItem = { name: string; size?: number; count?: number };
export type ReaderGrid = {
  type: "grid"; columns: string[]; rows: string[][]; pageSize: number; total: number; clipped: boolean; missing?: boolean;
};
export type ReaderIndex = { items: ReaderItem[]; first?: number };
export type ReaderContent =
  | ReaderGrid
  | ReaderArticle
  | { type: "text"; text: string; clipped: boolean; separator?: "," | "\t" }
  | { type: "image"; data: ArrayBuffer }
  | { type: "notice"; message: string };

export type ReaderRequest =
  | { type: "open"; file: ArrayBuffer; kind: ReaderKind; password?: string }
  | { type: "read"; index: number; page: number };

export type ReaderResult =
  | { type: "error"; message: string }
  | { type: "index"; value: ReaderIndex }
  | { type: "page"; index: number; page: number; value: ReaderContent };

export function readerError(cause: unknown, kind: ReaderKind): string {
  const message = cause instanceof Error ? cause.message : "";
  switch (message) {
    case "password-required": case "password-incorrect": return message;
    case "encryption-unsupported": return "doc.unsupportedEncryption";
    case "database-too-many-tables": case "database-too-large": return "fileLimits.sqlite";
    case "epub-protected": return "epub.protected";
    case "office-not-open-xml": return "office.format";
    case "document-too-large":
    case "archive-expanded-too-large": case "archive-too-many-entries": return "fileLimits." + kind;
    case "archive-path-too-long": case "zip-directory-damaged": return kind === "zip" ? "zip.ambiguous" : "doc.read";
    default: return "doc.read";
  }
}
