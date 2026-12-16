// T3 Code 64fe9a63 apps/web/src/components/files/epubPreview.ts から章の順序、代替資料、非表示の扱いを移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { article, type Page, type SourceBlock } from "./article";
import { attr, invalid, localPart, tooLarge, xml } from "./package-xml";
import type { Archive } from "./zip";
import { TABLE_COLUMNS, TABLE_ROWS } from "../table-copy";

const omit = new Set([
  "head", "script", "style", "iframe", "embed", "foreignobject", "annotation", "annotation-xml",
  "template", "noscript", "object", "form", "input", "textarea", "video", "audio", "canvas", "title",
]);
const boundary = new Set(["p", "section", "article", "aside", "div", "header", "footer", "figcaption", "dt", "dd", "hr"]);
const styles: ReadonlyMap<string, "heading" | "bullet" | "code" | "quote"> = new Map([
  ["h1", "heading"], ["h2", "heading"], ["h3", "heading"], ["h4", "heading"], ["h5", "heading"],
  ["h6", "heading"], ["li", "bullet"], ["pre", "code"], ["blockquote", "quote"],
]);
const supported = /^(?:application\/xhtml\+xml|text\/html|image\/(?:png|jpe?g|gif|bmp|webp|svg\+xml))$/i;
type Source = { path: string; mime: string; fallback: string };

function chapter(files: Archive, item: Source, pictures: Set<string>): Page {
  const page: Page = { blocks: [], clipped: false };
  if (item.mime.startsWith("image/") && item.mime !== "image/svg+xml") {
    page.blocks.push({ type: "picture", name: item.path, alt: "" });
    return page;
  }
  let skip = 0;
  let active = false;
  let found = false;
  let buffer = "";
  let count = 0;
  const stack: ("heading" | "bullet" | "code" | "quote")[] = [];
  let rows: string[][] | undefined;
  let row: string[] | undefined;
  let cell: string[] | undefined;
  function push(block: SourceBlock) {
    if (page.blocks.length === 5000) tooLarge();
    page.blocks.push(block);
  }
  function flush() {
    const type = stack.at(-1) ?? "paragraph";
    const text = type === "code" ? buffer : buffer.replace(/[ \t\r]+/g, " ").trim();
    buffer = "";
    if (!text) return;
    if (cell) cell.push(text);
    else push({ type, text });
  }
  xml(files, item.path, {
    open(tag) {
      const name = tag.local.toLowerCase();
      if (skip) { skip++; return; }
      if (omit.has(name) || tag.attributes.hidden || attr(tag, "aria-hidden") === "true" ||
          /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attr(tag, "style"))) {
        skip = 1;
        return;
      }
      if (name === "body" || (name === "svg" && item.mime === "image/svg+xml")) found = active = true;
      if (!active) return;
      if (name === "table" && rows) { page.clipped = true; skip = 1; return; }
      const style = styles.get(name);
      if (style || boundary.has(name) || name === "table") flush();
      if (style) stack.push(style);
      if (name === "br") buffer += "\n";
      if (name === "table") rows = [];
      if (name === "tr" && rows) row = [];
      if ((name === "td" || name === "th") && row) cell = [];
      if (name === "img" || name === "image") {
        const path = localPart(files, item.path, attr(tag, name === "img" ? "src" : "href"));
        const alt = (attr(tag, "alt") || attr(tag, "aria-label")).slice(0, 500);
        if (cell || !path || !pictures.has(path)) { buffer += alt; page.clipped = true; }
        else { flush(); push({ type: "picture", name: path, alt }); }
      }
    },
    text(value) {
      if (!active || skip) return;
      if ((count += value.length) > 1024 * 1024) tooLarge();
      buffer += stack.at(-1) === "code" ? value : value.replace(/[\t\n\r ]+/g, " ");
    },
    close(tag) {
      if (skip) { skip--; return; }
      if (!active) return;
      const name = tag.local.toLowerCase();
      const style = styles.get(name);
      if (style || boundary.has(name)) flush();
      if (style) stack.pop();
      if (row && cell && (name === "td" || name === "th")) {
        flush();
        if (row.length < TABLE_COLUMNS) row.push(cell.join("\n"));
        else page.clipped = true;
        cell = undefined;
      }
      if (name === "tr" && rows && row) {
        if (rows.length < TABLE_ROWS) rows.push(row);
        else page.clipped = true;
        row = undefined;
      }
      if (name === "table" && rows) {
        if (rows.length) push({ type: "table", rows });
        rows = undefined;
      }
      if (name === "body" || (name === "svg" && item.mime === "image/svg+xml")) {
        flush();
        active = false;
      }
    },
  }, true);
  if (!found) invalid();
  return page;
}

// EPUB 3の目次とEPUB 2のNCXを同じ章の名前として使う。本文の順番はspineを優先する。
function sectionTitles(files: Archive, path: string, ncx: boolean) {
  const titles = new Map<string, string>();
  if (!path) return titles;
  let inNav = false;
  let link = "";
  let text = "";
  let capture = false;
  const points: { title: string; target: string }[] = [];
  function add(name: string, label: string) {
    const title = label.trim().replace(/\s+/g, " ").slice(0, 160);
    if (name && title && !titles.has(name)) titles.set(name, title);
  }
  xml(files, path, {
    open(tag) {
      if (ncx) {
        if (tag.local === "navPoint") points.push({ title: "", target: "" });
        const point = points.at(-1);
        if (point && tag.local === "navLabel") { capture = true; text = ""; }
        if (point && tag.local === "content") point.target = localPart(files, path, attr(tag, "src"));
      } else {
        if (tag.local === "nav") inNav = attr(tag, "type").split(/\s+/).includes("toc") || attr(tag, "role") === "doc-toc";
        if (inNav && tag.local === "a") {
          link = localPart(files, path, attr(tag, "href"));
          text = "";
          capture = true;
        }
      }
    },
    text(value) { if (capture) text += value; },
    close(tag) {
      if (ncx) {
        if (tag.local === "navLabel" && points.length) { points.at(-1)!.title = text; capture = false; }
        if (tag.local === "navPoint") {
          const point = points.pop();
          if (point) add(point.target, point.title);
        }
      } else {
        if (inNav && tag.local === "a") { add(link, text); capture = false; }
        if (tag.local === "nav") inNav = false;
      }
    },
  }, true);
  return titles;
}

export function bookReader(files: Archive) {
  if (files.has("META-INF/license.lcpl") || files.has("META-INF/encryption.xml")) throw Error("epub-protected");
  const type = files.get("mimetype");
  if (type && new TextDecoder().decode(type).trim() !== "application/epub+zip") invalid();
  let root = "";
  xml(files, "META-INF/container.xml", { open(tag) {
    if (tag.local === "rootfile" && !root) root = localPart(files, "", attr(tag, "full-path"));
  } });
  if (!root) invalid();
  const manifest = new Map<string, Source>();
  const order: string[] = [];
  const pictures = new Set<string>();
  let nav = "";
  let toc = "";
  let inSpine = false;
  let inManifest = false;
  xml(files, root, {
    open(tag) {
      if (tag.local === "spine") { inSpine = true; toc = attr(tag, "toc"); }
      if (tag.local === "manifest") inManifest = true;
      if (tag.local === "itemref" && inSpine) {
        if (order.length >= 500) tooLarge();
        order.push(attr(tag, "idref"));
      }
      if (tag.local !== "item" || !inManifest) return;
      const id = attr(tag, "id");
      if (!id || manifest.has(id)) invalid();
      if (manifest.size >= 2048) tooLarge();
      const path = localPart(files, root, attr(tag, "href"));
      const mime = attr(tag, "media-type").toLowerCase();
      if (path && mime.startsWith("image/")) pictures.add(path);
      if (!nav && attr(tag, "properties").split(/\s+/).includes("nav")) nav = path;
      manifest.set(id, { path, mime, fallback: attr(tag, "fallback") });
    },
    close(tag) {
      if (tag.local === "spine") inSpine = false;
      if (tag.local === "manifest") inManifest = false;
    },
  });
  if (!order.length) invalid();
  const resolve = (id: string) => {
    const visited = new Set<string>();
    while (id && !visited.has(id)) {
      const source = manifest.get(id);
      if (!source) break;
      if (source.path && supported.test(source.mime)) return source;
      visited.add(id);
      id = source.fallback;
    }
    return null;
  };
  const chapters = order.map(resolve);
  if (chapters.every((s) => s === null)) invalid();
  let titles: Map<string, string>;
  try { titles = sectionTitles(files, nav || manifest.get(toc)?.path || "", !nav); }
  catch { titles = new Map(); } // 目次だけの破損なら章のファイル名を表示する。
  const items = chapters.map((source, i) => ({
    name: source ? titles.get(source.path) ?? source.path.split("/").at(-1)! : String(i + 1),
  }));
  return {
    index: { items, first: 0 },
    read(i: number, page: number) {
      if (!Number.isSafeInteger(i) || !items[i] || page !== 0) invalid();
      const source = chapters[i];
      if (!source) return { type: "notice" as const, message: "epub.unavailable" };
      return article(files, chapter(files, source, pictures));
    },
  };
}
