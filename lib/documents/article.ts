import { imageSize } from "image-size";
import { imageDimensions } from "./image";
import type { PageBlock, ReaderArticle } from "./reader";
import type { Archive } from "./zip";

export type SourceBlock = Exclude<PageBlock, { type: "picture" }> | { type: "picture"; name: string; alt: string };
export type Page = { blocks: SourceBlock[]; clipped: boolean };

// 画像の参照はページを選んでから解決する。同じ画像が何度登場しても読込上限を保つ。
export function article(files: Archive, page: Page): ReaderArticle {
  const blocks: PageBlock[] = [];
  let clipped = page.clipped;
  let pixels = 0;
  let bytes = 0;
  let pictures = 0;
  for (const block of page.blocks) {
    if (block.type !== "picture") { blocks.push(block); continue; }
    const data = files.get(block.name);
    if (data && /\.(png|jpe?g|webp|gif|bmp)$/i.test(block.name) &&
        pictures < 12 && bytes + data.byteLength <= 16 * 1024 * 1024) {
      try {
        const size = imageSize(data);
        const extension = block.name.split(".").pop()!.toLowerCase().replace("jpeg", "jpg");
        if (size.type === extension && imageDimensions(size) && pixels + size.width * size.height <= 16_000_000) {
          pixels += size.width * size.height;
          bytes += data.byteLength;
          pictures++;
          blocks.push({ ...block, data: data.slice().buffer });
          continue;
        }
      } catch { /* 壊れた画像を飛ばし、下で代替の文と省略の案内を表示する。 */ }
    }
    clipped = true;
    if (block.alt) blocks.push({ type: "paragraph", text: block.alt });
  }
  return { type: "article", blocks, clipped };
}

export function pageTitle(page: Page, index: number) {
  const text = page.blocks.find((b) => b.type === "heading")
    ?? page.blocks.find((b) => "text" in b && b.text.trim());
  return text && "text" in text ? text.text.trim().slice(0, 100) : String(index + 1);
}
