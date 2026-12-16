import type { OfficeKind } from "./reader";
import { isCompoundOfficeFile } from "./office-container";
import { decryptOffice } from "./office-locked";
import { presentationReader, wordReader } from "./office-pages";
import { workbookReader } from "./office-sheet";
import { attr, invalid, relationships, tooLarge, xml } from "./package-xml";
import { readZip, type Archive } from "./zip";
import { ZIP_LIMIT } from "./zip-limits";

const mainTypes: Record<OfficeKind, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
};

export function officeReader(kind: OfficeKind, files: Archive) {
  const main = Array.from(relationships(files, "").values()).find((link) => link.type === "officeDocument");
  if (!main) invalid();
  let matches = false;
  xml(files, "[Content_Types].xml", { open(tag) {
    if (tag.local === "Override" && attr(tag, "PartName") === "/" + main.path) {
      matches = attr(tag, "ContentType") === mainTypes[kind];
    }
  } });
  if (!matches) throw Error("office-not-open-xml");
  if (kind === "docx") return wordReader(files, main.path);
  if (kind === "pptx") return presentationReader(files, main.path);
  return workbookReader(files, main.path);
}

export async function openOffice(kind: OfficeKind, data: ArrayBuffer, password?: string) {
  if (data.byteLength > ZIP_LIMIT) tooLarge();
  const compound = isCompoundOfficeFile(data);
  const source = compound ? decryptOffice(data, password) : data;
  return officeReader(kind, await readZip(source, compound ? undefined : password));
}
