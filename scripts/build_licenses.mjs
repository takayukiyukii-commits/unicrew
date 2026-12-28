/**
 * 配布物に入る部品（npm と Rust）の一覧と許諾文を作る。ネットには出ず、手元の node_modules と cargo の控えだけを読む。
 *
 *   node scripts/build_licenses.mjs          # THIRD_PARTY_LICENSES/document-viewers/licenses.json を作り直す
 *   node scripts/build_licenses.mjs --check  # 作り直した結果と違えば NG（1）。package.json か Cargo.toml の部品を変えたら通す
 *
 * npm は、画面と Claude のつなぎ役を esbuild で束ねて、実際に入ったファイルの持ち主を数える。
 * Rust は、配布する4つの環境の依存のうち、組み立てのときだけ使う物（build・dev・proc-macro）を除く。
 * 許諾文が手元に無い部品は、飛ばさずに texts を空にして「判定不能」として出す。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "THIRD_PARTY_LICENSES", "document-viewers", "licenses.json");
const ORIGINALS = join(ROOT, "THIRD_PARTY_LICENSES", "document-viewers", "originals.json");
const TARGETS = ["x86_64-pc-windows-msvc", "aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-unknown-linux-gnu"];
const LICENSE_FILE = /^(?:licen[sc]e|copying|copyright|notice|unlicense|third.?party)/i;
const NOT_LICENSE = /\.(?:[cm]?[jt]sx?|rs|json|html|map)$/i;
/** 配布物に入らない物の許諾文。部品の名前から始まる場所で指し、外す理由を書く。 */
const NOT_SHIPPED = [
  [/^(?:@[^/]+\/)?[^@/][^/]*\/(?:.+\/)?(?:tests?|__tests__|examples?|docs?|benches)\//, "試験・見本・説明書"],
  [/^next\/dist\/compiled\//, "同梱の部品は、画面に入った物だけを別の部品として載せる"],
  [/^petgraph\/assets\//, "説明書に使う絵"],
  [/^security-framework\/THIRD_PARTY$/, "ソースの中の説明文だけが対象"],
  [/^libdbus-sys\/vendor\//, "vendored を使わず、利用者の PC にある D-Bus を使う"],
  [/^tracing-core\/src\/spin\//, "std を使うので組み込まれない"],
];

const read = (file) => readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));
const slash = (file) => file.replaceAll("\\", "/");
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** フォルダの下のファイル（node_modules は別の部品なので入らない）。 */
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => byName(a.name, b.name)).flatMap((e) =>
    e.name === "node_modules" ? [] : e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
}

/** 部品のフォルダにある許諾文。中に入っている別の権利者の物（文字の表・フォントなど）は奥のフォルダにあるので、そこまで探す。 */
export function licenseTexts(dir, name) {
  return walk(dir).filter((file) => LICENSE_FILE.test(basename(file)) && !NOT_LICENSE.test(file))
    .filter((file) => !NOT_SHIPPED.some(([place]) => place.test(`${name}/${slash(relative(dir, file))}`)))
    .map((file) => read(file).replace(/^\uFEFF/, "").replaceAll("\r\n", "\n").trim())
    // 「../LICENSE」のように、置き場所だけが書かれたファイルは許諾文ではない
    .filter((text) => text && !/^[./\w-]+$/.test(text));
}

async function inputs(entryPoints, options) {
  const { metafile } = await build({
    absWorkingDir: ROOT, outdir: join(ROOT, "out"), bundle: true, write: false, metafile: true, format: "esm",
    logLevel: "silent", entryPoints, ...options,
  });
  return Object.keys(metafile.inputs).map((file) => slash(join(ROOT, file)));
}

/** 画面の束に入るファイル。裏で動く処理（new URL で指すスクリプト）は esbuild が辿らないので、見つけた分を足していく。 */
async function screenFiles() {
  const entries = walk(join(ROOT, "app")).filter((f) => /[\\/](?:page|layout|error|global-error|not-found|template|loading)\.tsx$/.test(f));
  const next = join(ROOT, "node_modules", "next", "dist");
  entries.push(join(next, "client", "app-next.js"));
  const options = {
    conditions: ["style"], jsx: "automatic", platform: "browser", define: { "process.env.NODE_ENV": '"production"' },
    // 本体のマークも依存元ファイルとして追跡し、画像をコードとして解析しない。
    loader: { ".woff": "empty", ".woff2": "empty", ".ttf": "empty", ".png": "dataurl" },
    plugins: [{
      name: "unicrew",
      setup(b) {
        // public/ の絵は部品ではない
        b.onResolve({ filter: /^\// }, (a) => (a.kind === "url-token" ? { path: a.path, external: true } : undefined));
        // Next.js が組み立てのときに差し替える、画面との受け渡しの部品
        b.onResolve({ filter: /^react-server-dom-webpack\/client$/ }, () =>
          ({ path: join(next, "compiled", "react-server-dom-turbopack", "client.browser.js") }));
        // 開発のときだけの部品と、使っていない差し込み口
        b.onResolve({ filter: /^(?:@vercel\/turbopack-ecmascript-runtime\/|private-next-instrumentation-client$)/ }, (a) => ({ path: a.path, external: true }));
      },
    }],
  };
  for (;;) {
    const files = await inputs(entries, options);
    const own = files.filter((f) => !f.includes("/node_modules/") && /\.tsx?$/.test(f));
    const more = own.flatMap((f) => [...read(f).matchAll(/new URL\(\s*"(\.[^"]+)",\s*import\.meta\.url\)/g)].map((m) => join(dirname(f), m[1])))
      .filter((f) => !entries.includes(f));
    if (!more.length) return files;
    entries.push(...more);
  }
}

/** 部品のフォルダ。node_modules が別の場所へのつなぎでも、同じ部品は同じ場所で数える。 */
const place = (...path) => slash(realpathSync(join(...path)));

/** ファイルの持ち主の部品。Next.js に同梱された部品は、許諾文が別なので分けて数える。 */
function owner(file) {
  const compiled = file.match(/^.*\/next\/dist\/compiled\/(?:@[^/]+\/)?[^/]+(?=\/)/);
  if (compiled && existsSync(join(compiled[0], "package.json"))) return place(compiled[0]);
  if (!file.includes("/node_modules/") && !file.includes("/vendor/")) return undefined;
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest) && json(manifest).name && json(manifest).version) return place(dir);
  }
  throw new Error(`部品が分かりません ${file}`);
}

/** 先に1つにまとめて配られている部品（Agent SDK）の中身。入っている部品を外から数えられないので、宣言された依存を全部出す。 */
function declared(dir, seen = new Set()) {
  const { dependencies = {}, peerDependencies = {}, peerDependenciesMeta = {} } = json(join(dir, "package.json"));
  for (const name of Object.keys({ ...dependencies, ...peerDependencies })) {
    if (peerDependenciesMeta[name]?.optional) continue;
    for (let at = dir; at !== dirname(at); at = dirname(at)) {
      if (!existsSync(join(at, "node_modules", name, "package.json"))) continue;
      const found = place(at, "node_modules", name);
      if (!seen.has(found)) declared(found, seen.add(found));
      break;
    }
  }
  return seen;
}

function npmPart(dir) {
  const { name, version, license } = json(join(dir, "package.json"));
  const inside = dir.match(/\/next\/dist\/compiled\/(.+)$/);
  return {
    name: inside ? inside[1] : name, version: inside ? `next ${json(join(ROOT, "node_modules", "next", "package.json")).version}` : version,
    license: typeof license === "string" ? license : license?.type ?? "", texts: licenseTexts(dir, name),
  };
}

/** 束ねた1つのファイルに実際に入った、npm の部品。files は esbuild の metafile の outputs にあるファイル。 */
export const bundledParts = (files) => [...new Set(files.map((file) => owner(slash(file))))].filter(Boolean).map(npmPart);

export async function npmParts() {
  const dirs = new Set([...(await screenFiles())].map(owner));
  // next.config.ts がそのまま複写する部品（エディタ・PDF・SQLite）。中のフォントや色の定義も一緒に配る。
  const copied = [...read(join(ROOT, "next.config.ts")).matchAll(/"node_modules", "([^"]+)"/g)].map((m) => place(ROOT, "node_modules", m[1]));
  for (const dir of copied) dirs.add(dir);
  const sidecar = await inputs([join(ROOT, "sidecar", "claude-sdk", "bridge.ts")], { platform: "node", external: ["@anthropic-ai/claude-agent-sdk-*"] });
  for (const dir of new Set(sidecar.map(owner))) if (dir) for (const one of [dir, ...declared(dir)]) dirs.add(one);
  dirs.delete(undefined);

  const next = join(ROOT, "node_modules", "next");
  const parts = [...dirs].map(npmPart);
  // 古いブラウザー向けの補い。Next.js が中身だけを持っていて、許諾文は付いていない。
  const coreJs = read(join(next, "dist", "build", "polyfills", "polyfill-nomodule.js")).match(/zloirock\/core-js\/blob\/v([\d.]+)\/LICENSE/);
  if (coreJs) parts.push({ name: "core-js", version: coreJs[1], license: "MIT", texts: [] });
  return parts;
}

export function rustParts(folder = join(ROOT, "src-tauri"), targets = TARGETS) {
  const found = new Map();
  for (const target of targets) {
    const { packages, resolve } = JSON.parse(execFileSync("cargo",
      ["metadata", "--offline", "--locked", "--format-version", "1", "--filter-platform", target, "--manifest-path", join(folder, "Cargo.toml")],
      { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] }));
    const byId = new Map(packages.map((p) => [p.id, p]));
    const nodes = new Map(resolve.nodes.map((n) => [n.id, n]));
    const seen = new Set();
    const visit = (id) => {
      const part = byId.get(id);
      if (seen.has(id) || part.targets.some((t) => t.kind.includes("proc-macro"))) return;
      seen.add(id);
      if (part.source) found.set(id, part);
      for (const dep of nodes.get(id).deps) if (dep.dep_kinds.some((k) => k.kind === null)) visit(dep.pkg);
    };
    visit(resolve.root);
  }
  return [...found.values()].map((p) => ({
    name: p.name, version: p.version, license: p.license ?? p.license_file ?? "", texts: licenseTexts(dirname(p.manifest_path), p.name),
  }));
}

/** 権利者の名前が入らず、どの部品でも同じ全文になる許諾。 */
const COMMON = {
  "Apache-2.0": /^Apache License\s+Version 2\.0/,
  "MPL-2.0": /^Mozilla Public License Version 2\.0/,
  "BSL-1.0": /^Boost Software License/,
};

/**
 * 配布物に許諾文のファイルが無い部品を補う。①その版のリリース元の原本を、URL と SHA-256 と一緒に控えてある物（originals.json）、
 * ②全文がどの部品でも同じ許諾を選べる物。どちらでもなければ空のまま（判定不能）にする。
 */
export function fill(parts, originals) {
  const common = (license) => Object.keys(COMMON).filter((id) => license.split(/\s+OR\s+|\//).map((one) => one.replace(/[()\s]/g, "")).includes(id))
    .flatMap((id) => parts.filter((p) => p.license === id).flatMap((p) => p.texts).filter((text) => COMMON[id].test(text)).sort(byName).slice(0, 1));
  return parts.map((part) => part.texts.length ? part : {
    ...part, texts: originals.filter((o) => o.names.includes(part.name)).map((o) => o.text.trim()).concat(common(part.license)).slice(0, 1),
  });
}

/** 同じ部品と同じ許諾文は、それぞれ1回だけ持つ。 */
export function pack(parts) {
  const texts = [];
  const index = new Map();
  const merged = new Map();
  for (const part of parts) {
    const key = `${part.name} ${part.version}`;
    merged.set(key, { ...part, texts: [...(merged.get(key)?.texts ?? []), ...part.texts] });
  }
  const items = [...merged.values()].sort((a, b) => byName(a.name, b.name) || byName(a.version, b.version)).map((part) => ({
    ...part,
    texts: [...new Set(part.texts.map((text) => {
      const key = text.replace(/\s+/g, " ");
      if (!index.has(key)) index.set(key, texts.push(text) - 1);
      return index.get(key);
    }))],
  }));
  return { items, texts };
}

const lines = (list) => list.map((one) => "    " + JSON.stringify(one)).join(",\n");
export const format = ({ items, texts }) => `{\n  "items": [\n${lines(items)}\n  ],\n  "texts": [\n${lines(texts)}\n  ]\n}\n`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const std = { name: "Rust standard library", version: "", license: "MIT OR Apache-2.0", texts: [] };
  const made = pack(fill([...(await npmParts()), ...rustParts(), std], json(ORIGINALS)));
  const unknown = made.items.filter((item) => !item.texts.length);
  console.log(`部品 ${made.items.length}・許諾文 ${made.texts.length}・判定不能 ${unknown.length}`);
  for (const { name, version, license } of unknown) console.log(`  判定不能 ${name} ${version} (${license || "表記なし"})`);
  const text = format(made);
  if (!process.argv.includes("--check")) writeFileSync(OUT, text);
  else if (read(OUT).replaceAll("\r\n", "\n") !== text) {
    console.error("NG: 許諾文の一覧が、いまの部品と違います。node scripts/build_licenses.mjs で作り直してください");
    process.exit(1);
  } else console.log("OK: 許諾文の一覧は、いまの部品と同じです");
}
