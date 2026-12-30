import type { NextConfig } from "next";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// 版数の単一ソース＝package.json。lib/whatsnew.ts の UNICREW_VERSION がこれを読む
// （scripts/verify_version_sync.py が Cargo.toml / tauri.conf.json / whatsnew と一致を検査する）
const pkgVersion: string = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf-8")).version;

// 確認用素材は配布許諾の確認前。通常ビルド、CI、パッケージには画像を含めない。
// 確認専用のコミットを除いても、通常ビルドは素材を読み込まない。
function previewIcons() {
  if (process.env.UNICREW_LOCAL_AGENT_ICONS !== "1" || process.env.CI || process.env.NEXT_PUBLIC_UNICREW_PACKAGED === "1") return "{}";
  const root = join(process.cwd(), "local-review", "agent-icons");
  const manifest = JSON.parse(readFileSync(join(root, "sources.json"), "utf8"));
  const images: Record<string, string> = {};
  for (const [id, spec] of Object.entries<{ file: string; sha256: string }>(manifest.icons)) {
    if (!/^[a-z]+\.(svg|png)$/.test(spec.file)) throw new Error("確認用画像のファイル名が不正です");
    const bytes = readFileSync(join(root, "icons", spec.file));
    if (createHash("sha256").update(bytes).digest("hex") !== spec.sha256) throw new Error("公式画像の原本と一致しません");
    const type = spec.file.endsWith(".svg") ? "svg+xml" : "png";
    images[id] = `data:image/${type};base64,${bytes.toString("base64")}`;
  }
  for (const [id, source] of Object.entries<string>(manifest.aliases)) images[id] = images[source];
  return JSON.stringify(images);
}

// AI とモデルを選ぶ所と、設定の「AI の接続とモデル」に出す、他社の製品の印。出典と利用条件を brand-marks/sources.json に
// 控えた物だけを、配布元の原本と同じ中身か確かめてから組み込む。控えと違う画像が入っていたら、ここで組み立てを止める。
// light＝明るい背景用、dark＝暗い背景用（無ければ light を両方で使う）、box＝20px の欄に置くときの幅と高さ（px）、
// least＝box より小さくしない（配布元の決まり）。
type MarkFile = { file: string; sha256: string };
function officialMarks() {
  const root = join(process.cwd(), "brand-marks");
  const manifest = JSON.parse(readFileSync(join(root, "sources.json"), "utf8"));
  const read = (spec: MarkFile) => {
    if (!/^[a-z0-9-]+\.(?:svg|png)$/.test(spec.file)) throw new Error(`brand-marks のファイル名が不正です ${spec.file}`);
    const bytes = readFileSync(join(root, spec.file));
    if (bytes.length > 65536) throw new Error(`brand-marks の画像が大きすぎます（64KB まで） ${spec.file}`);
    if (createHash("sha256").update(bytes).digest("hex") !== spec.sha256) throw new Error(`brand-marks の画像が控えた原本と一致しません ${spec.file}`);
    return `data:image/${spec.file.endsWith(".svg") ? "svg+xml" : "png"};base64,${bytes.toString("base64")}`;
  };
  const marks: Record<string, { light: string; dark?: string; box: [number, number]; least?: true }> = {};
  for (const [id, spec] of Object.entries<MarkFile & { dark?: MarkFile; box?: [number, number]; least?: true }>(manifest.marks)) {
    const [width, height] = spec.box ?? [20, 20];
    if (!(width >= 16 && width <= 36 && height >= 16 && height <= 36)) throw new Error(`brand-marks の box は 16〜36px にします ${id}`);
    marks[id] = { light: read(spec), ...(spec.dark ? { dark: read(spec.dark) } : {}), box: [width, height], ...(spec.least ? { least: true } : {}) };
  }
  return JSON.stringify(marks);
}

// PDFを開く時に外部のサーバーは使わない。配布元のファイル名を保ち、
// 処理用のスクリプトだけはWebViewが判別できる拡張子で同梱する。
function bundleReaderAssets() {
  // 別窓を開いた時に外の配信元を読ませない。読み込みと補助処理に必要な元の構成を保つ。
  const monaco = join(process.cwd(), "node_modules", "monaco-editor", "min", "vs");
  for (const required of ["loader.js", "editor/editor.main.js", "editor/editor.main.css"]) {
    if (!existsSync(join(monaco, required))) throw new Error(`エディタの配布ファイルが見つかりません ${required}`);
  }
  function includeEditorFolder(sourceDir: string, outDir: string) {
    mkdirSync(outDir, { recursive: true });
    for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
      const file = join(sourceDir, entry.name);
      const target = join(outDir, entry.name);
      if (entry.isDirectory()) includeEditorFolder(file, target);
      else if (entry.isFile() && /\.(?:js|css|ttf|woff2?)$/i.test(entry.name)) {
        const bytes = readFileSync(file);
        if (!existsSync(target) || !readFileSync(target).equals(bytes)) writeFileSync(target, bytes);
      }
    }
  }
  includeEditorFolder(monaco, join(process.cwd(), "public", "unicrew-readers", "monaco", "vs"));
  const sqlDir = join(process.cwd(), "public", "unicrew-readers", "sql");
  mkdirSync(sqlDir, { recursive: true });
  const sqlFile = join(sqlDir, "sql-wasm.wasm");
  const sqlBytes = readFileSync(join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm-browser.wasm"));
  if (!existsSync(sqlFile) || !readFileSync(sqlFile).equals(sqlBytes)) writeFileSync(sqlFile, sqlBytes);

  const source = join(process.cwd(), "node_modules", "pdfjs-dist");
  const dest = join(process.cwd(), "public", "unicrew-readers", "pdf");
  function copy(from: string, to: string) {
    const data = readFileSync(join(source, from));
    const out = join(dest, to);
    if (!existsSync(out) || !readFileSync(out).equals(data)) writeFileSync(out, data);
  }
  mkdirSync(dest, { recursive: true });
  copy("legacy/build/pdf.worker.min.mjs", "pdf.worker.js");
  copy("LICENSE", "LICENSE");
  for (const dir of ["cmaps", "standard_fonts", "iccs", "wasm"]) {
    mkdirSync(join(dest, dir), { recursive: true });
    for (const name of readdirSync(join(source, dir))) {
      // PDF内のスクリプトを動かす部品は同梱しない。
      if (!/^(?:LICENSE|[\w.-]+\.(?:bcmap|pfb|ttf|icc|wasm)$|(?:openjpeg|jbig2)_nowasm_fallback\.js$)/i.test(name)
        || name.startsWith("quickjs")) continue;
      copy(join(dir, name), join(dir, name));
    }
  }
}
bundleReaderAssets();

// 「自分で作った画面」（src-tauri/src/custom_screen.rs）が、同じ版で組み立てた物かを見分ける印。
function writeScreenMark() {
  const file = join(process.cwd(), "public", "unicrew-screen.json");
  const mark = JSON.stringify({ format: 1, version: pkgVersion });
  if (!existsSync(file) || readFileSync(file, "utf8") !== mark) writeFileSync(file, mark);
}
writeScreenMark();

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // 左下に出る Next.js 開発インジケータ（黒丸のNマーク）を完全非表示。
  // UNICREW 本体UIと被るため、devでもoffにする。
  devIndicators: false,
  env: {
    NEXT_PUBLIC_UNICREW_VERSION: pkgVersion,
    NEXT_PUBLIC_UNICREW_AGENT_ICONS: previewIcons(),
    NEXT_PUBLIC_UNICREW_OFFICIAL_MARKS: officialMarks(),
    // 製品名「UNICREW」の横に付ける印。窓やタスクバーに出るアプリのアイコンと同じ絵を、そのまま使う
    NEXT_PUBLIC_UNICREW_MARK: "data:image/png;base64," +
      readFileSync(join(process.cwd(), "src-tauri", "icons", "64x64.png")).toString("base64"),
    // 録音開始時に追加のファイルを取得しない。音声処理用のスクリプトも同じビルドに含める。
    NEXT_PUBLIC_UNICREW_VOICE_PROCESSOR: readFileSync(join(process.cwd(), "lib/voice/pcm-worklet.js"), "utf8"),
    // アプリ情報から、ネット接続なしで改変元の許諾文を全文読めるようにする。
    NEXT_PUBLIC_T3_LICENSE: readFileSync(join(process.cwd(), "THIRD_PARTY_LICENSES/t3code/LICENSE"), "utf8"),
  },
  // Tauri shellでは静的SPA出力に切り替えるため、本番ビルド時は output: "export" を環境変数で有効化。
  // distDir は変更しない（変更すると out/ 出力先がずれて Tauri が見つけられなくなる）。
  // dev サーバが起動中だと .next のロックでビルド失敗するため、build_tauri.js が事前に dev を止める。
  ...(process.env.UNICREW_TAURI === "1"
    ? {
        output: "export" as const,
        images: { unoptimized: true },
      }
    : {}),
};

export default nextConfig;
