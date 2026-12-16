// T3 Code 64fe9a63 apps/web/src/components/files/officeArchive.ts の文書分割と読込量の制限を利用。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { TABLE_COLUMNS, TABLE_ROWS } from "../table-copy";
import { article, pageTitle, type Page, type SourceBlock } from "./article";
import { attr, invalid, relationId, relationPath, relationships, tooLarge, xml } from "./package-xml";
import type { Archive } from "./zip";

function collectPages(files: Archive, file: string, slides: boolean) {
  const links = relationships(files, file);
  const pages: Page[] = [];
  let page: Page = { blocks: [], clipped: false };
  let chars = 0;
  let paragraph = "";
  let paragraphStyle: "heading" | "bullet" | "paragraph" = "paragraph";
  let capture = false;
  let skip = 0;
  let hidden = false;
  let inBody = false;
  let found = false;
  let placeholder = "";
  let alt = "";
  let row: string[] | undefined;
  let rows: string[][] | undefined;
  let cell: string[] | undefined;
  let breakAfter = false;
  const pushPage = () => {
    if (!page.blocks.length && !page.clipped) return;
    if (pages.length >= 500) tooLarge();
    pages.push(page);
    page = { blocks: [], clipped: false };
    chars = 0;
  };
  const add = (block: SourceBlock) => {
    if (!slides && (page.blocks.length >= 80 || chars >= 64 * 1024)) pushPage();
    if (page.blocks.length >= 2000) tooLarge();
    page.blocks.push(block);
    if ("text" in block) chars += block.text.length;
  };
  const flush = () => {
    if (paragraph.trim()) {
      if (cell) cell.push(paragraph);
      else add({ type: paragraphStyle, text: paragraph });
    }
    paragraph = "";
    if (breakAfter) {
      if (!rows && !slides) pushPage();
      breakAfter = false;
    }
  };
  xml(files, file, {
    open(tag) {
      if (skip) { skip++; return; }
      const name = tag.local;
      if (name === (slides ? "spTree" : "body")) { found = inBody = true; return; }
      if (!inBody) return;
      if (["del", "moveFrom", "instrText", "fallback", "Fallback", "extLst", "txbxContent"].includes(name) ||
        (name === "tbl" && rows)) {
        if (name === "tbl" || name === "txbxContent") page.clipped = true;
        skip = 1;
        return;
      }
      if (name === "sp" || name === "pic") { placeholder = ""; alt = ""; }
      if (name === "ph") placeholder = attr(tag, "type");
      if (name === "cNvPr" || name === "docPr") alt = (attr(tag, "descr") || attr(tag, "title")).slice(0, 500);
      if (name === "p") {
        paragraphStyle = ["title", "ctrTitle"].includes(placeholder) ? "heading" : "paragraph";
        paragraph = "";
      }
      if (name === "r") hidden = false;
      if (name === "vanish" && !["false", "0", "off"].includes(attr(tag, "val"))) hidden = true;
      if (name === "t" && !hidden) capture = true;
      if (name === "pStyle") {
        const style = attr(tag, "val");
        if (/^(?:title|heading|見出し|タイトル)/i.test(style)) paragraphStyle = "heading";
        else if (/^(?:list|箇条書き)/i.test(style)) paragraphStyle = "bullet";
      }
      if (name === "numPr" || name === "buChar" || name === "buAutoNum") paragraphStyle = "bullet";
      if (name === "pageBreakBefore" && !rows && !slides && !["false", "0", "off"].includes(attr(tag, "val"))) pushPage();
      if (name === "br" && attr(tag, "type") === "page" && !slides) {
        breakAfter = true;
        flush();
      } else if ((name === "br" || name === "cr") && !hidden) paragraph += "\n";
      if (name === "tab" && !hidden) paragraph += "\t";
      if (name === "blip" && !hidden) {
        const source = relationPath(links, relationId(tag, "embed"), "image");
        flush();
        if (source) add({ type: "picture", name: source, alt });
        else page.clipped = true;
        alt = "";
      }
      if (name === "tbl") rows = [];
      if (name === "tr" && rows) row = [];
      if (name === "tc" && row) cell = [];
    },
    text(value) {
      if (skip || !capture) return;
      paragraph += value;
      if (paragraph.length > 128 * 1024) tooLarge();
    },
    close(tag) {
      if (skip) { skip--; return; }
      const name = tag.local;
      if (name === (slides ? "spTree" : "body")) inBody = false;
      if (!inBody) return;
      if (name === "t") capture = false;
      if (name === "r") hidden = false;
      if (name === "p") flush();
      if (name === "tc" && row && cell) {
        if (row.length < TABLE_COLUMNS) row.push(cell.join("\n"));
        else page.clipped = true;
        cell = undefined;
      }
      if (name === "tr" && rows && row) {
        if (rows.length < TABLE_ROWS) rows.push(row);
        else page.clipped = true;
        row = undefined;
      }
      if (name === "tbl" && rows) {
        if (rows.length) add({ type: "table", rows });
        rows = undefined;
      }
    },
  });
  if (!found) invalid();
  pushPage();
  return pages;
}

function pagesReader(files: Archive, pages: Page[]) {
  const items = pages.map((page, i) => ({ name: pageTitle(page, i) }));
  return {
    index: { items, first: items.length ? 0 : undefined },
    read(i: number, part: number) {
      if (!Number.isSafeInteger(i) || !pages[i] || part !== 0) invalid();
      return article(files, pages[i]);
    },
  };
}

export function wordReader(files: Archive, path: string) {
  return pagesReader(files, collectPages(files, path, false));
}

export function presentationReader(files: Archive, path: string) {
  const links = relationships(files, path);
  const targets: string[] = [];
  const seen = new Set<string>();
  xml(files, path, { open(tag) {
    if (tag.local !== "sldId") return;
    const target = relationPath(links, relationId(tag), "slide");
    if (!target || seen.has(target)) invalid();
    if (targets.length >= 500) tooLarge();
    targets.push(target);
    seen.add(target);
  } });
  if (!targets.length) invalid();
  // 順序はファイル名に含まれる番号では決まらない。発表者ノートは別の資料なので読み込まない。
  const pages = targets.map((name) => collectPages(files, name, true)[0] ?? { blocks: [], clipped: false });
  return pagesReader(files, pages);
}
