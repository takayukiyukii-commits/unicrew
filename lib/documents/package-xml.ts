// T3 Code 64fe9a63 apps/web/src/components/files/officeArchive.ts の文字コード・参照先判定を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { SaxesParser, type SaxesTagNS } from "saxes";
import type { Archive } from "./zip";

export type XmlTag = SaxesTagNS;
export type Relation = { path: string; type: string };
export function tooLarge(): never { throw Error("document-too-large"); }
export function invalid(): never { throw Error("document-invalid"); }

export function attr(tag: XmlTag, name: string) {
  return tag.attributes[name]?.value ?? Object.values(tag.attributes)
    .find((a) => a.local === name && a.prefix !== "xmlns")?.value ?? "";
}

export function relationId(tag: XmlTag, name = "id") {
  return Object.values(tag.attributes).find((a) => a.local === name && a.uri.endsWith("/relationships"))?.value ?? "";
}

function officeXmlDecoder(bytes: Uint8Array) {
  const options = { fatal: true };
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0))
    return new TextDecoder("utf-16le", options);
  if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c))
    return new TextDecoder("utf-16be", options);
  const declaration = new TextDecoder().decode(bytes.subarray(0, 256));
  return new TextDecoder(/^<\?xml\s[^?]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(declaration)?.[1], options);
}

export function xml(files: Archive, name: string, visit: {
  open?: (tag: XmlTag) => void;
  close?: (tag: XmlTag) => void;
  text?: (value: string) => void;
}, xhtml = false) {
  const part = files.get(name);
  if (!part) invalid();
  if (part.byteLength > 4 * 1024 * 1024) tooLarge();
  let depth = 0;
  let elements = 0;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", (doctype) => {
    // EPUBの短いHTML宣言だけを認める。外部定義や追加の実体は使わない。
    if (!xhtml || doctype.trim().toLowerCase() !== "html") invalid();
  });
  parser.on("error", invalid);
  parser.on("opentag", (tag) => {
    if (++depth > 128 || ++elements > 250_000 || Object.keys(tag.attributes).length > 256) tooLarge();
    visit.open?.(tag);
  });
  parser.on("closetag", (tag) => { visit.close?.(tag); depth--; });
  if (visit.text) {
    parser.on("text", visit.text);
    parser.on("cdata", visit.text);
  }
  parser.write(officeXmlDecoder(part).decode(part)).close();
}

// 圧縮ファイル内の名前だけを返す。外部URLや、最上位を越える指定は開かない。
export function localPart(files: Archive, from: string, link: string) {
  if (!link || link.length > 4096) return "";
  let target = link.trim().split(/[?#]/, 1)[0];
  try { target = decodeURIComponent(target); } catch { return ""; }
  target = target.replaceAll("\\", "/");
  if (!target || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target.trim()) || target.includes("\0")) return "";
  const segments = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") {
      if (!segments.length) return "";
      segments.pop();
    } else if (segment && segment !== ".") segments.push(segment);
  }
  const path = segments.join("/");
  return files.has(path) ? path : "";
}

export function relationships(files: Archive, from: string) {
  const pos = from.lastIndexOf("/") + 1;
  const name = from.slice(0, pos) + "_rels/" + from.slice(pos) + ".rels";
  const map = new Map<string, Relation>();
  if (!files.has(name)) return map;
  xml(files, name, { open(tag) {
    if (tag.local !== "Relationship" || attr(tag, "TargetMode").toLowerCase() === "external") return;
    const id = attr(tag, "Id");
    const path = localPart(files, from, attr(tag, "Target"));
    if (!path || !id) return;
    if (map.has(id)) invalid();
    if (map.size >= 8192) tooLarge();
    map.set(id, { path, type: attr(tag, "Type").split("/").at(-1) ?? "" });
  } });
  return map;
}

export function relationPath(map: Map<string, Relation>, id: string, type: string) {
  const item = map.get(id);
  return item?.type === type ? item.path : "";
}
