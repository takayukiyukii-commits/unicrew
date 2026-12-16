// 右欄と別窓が同じ形式で同じ見本を開く。比較では従来どおり保存時点の内容を使う。
export function documentType(file: string) {
  if (/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(file)) return "image";
  if (/\.pdf$/i.test(file)) return "pdf";
  if (/\.zip$/i.test(file)) return "zip";
  if (/\.epub$/i.test(file)) return "epub";
  if (/\.docx$/i.test(file)) return "docx";
  if (/\.xlsx$/i.test(file)) return "xlsx";
  if (/\.pptx$/i.test(file)) return "pptx";
  if (/\.(sqlite3?|db)$/i.test(file)) return "sqlite";
  if (/\.(ttf|otf|woff2?)$/i.test(file)) return "font";
  return null;
}

export function textDocument(file: string) {
  if (/\.(html?|xhtml)$/i.test(file)) return "html";
  if (/\.ipynb$/i.test(file)) return "notebook";
  if (/\.(csv|tsv)$/i.test(file)) return "table";
  if (/\.(md|markdown|mdx|mermaid|mmd|txt|text|json|ya?ml|log)$/i.test(file)) return "text";
  return null;
}
