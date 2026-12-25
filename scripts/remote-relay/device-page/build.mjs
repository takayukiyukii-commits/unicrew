// 端末のページ（開発用）と、試験用の端末役（node）を組み立てる。
// 使い方: node scripts/remote-relay/device-page/build.mjs <wasm-bindgen の出力のフォルダ> <出力先のフォルダ>
// 出力先に置くもの：index.html・page.js（ページ）・uc_device_noise_bg.wasm（端末側の Noise）・
//   device-core.mjs と uc_device_noise.mjs（試験用の端末役 cli.mjs が読む）
// 出力はリポジトリに置かない（docs/remote-relay.md の「端末側（ブラウザ）の手元版」）。
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [pkgArg, outArg] = process.argv.slice(2);
if (!pkgArg || !outArg) {
  console.error("使い方: node build.mjs <wasm-bindgen の出力> <出力先>");
  process.exit(2);
}
const pkg = resolve(pkgArg);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const common = { bundle: true, format: "esm", target: "es2022", logLevel: "warning", legalComments: "none" };
// UNIHUB に渡すのはこのモジュールと同じ版の wasm だけ。開発用のページや CLI は配らない。
await build({ ...common, platform: "browser", entryPoints: [join(here, "hub.ts")], outfile: join(out, "relay.mjs"), alias: { "uc-device-noise": join(pkg, "uc_device_noise.js") } });
await build({ ...common, platform: "browser", entryPoints: [join(here, "main.ts")], outfile: join(out, "page.js"), alias: { "uc-device-noise": join(pkg, "uc_device_noise.js") } });
await build({ ...common, platform: "neutral", mainFields: ["module", "main"], entryPoints: [join(here, "../../../lib/remote/device/index.ts")], outfile: join(out, "device-core.mjs") });
copyFileSync(join(here, "index.html"), join(out, "index.html"));
copyFileSync(join(pkg, "uc_device_noise_bg.wasm"), join(out, "uc_device_noise_bg.wasm"));
// 出力先の親が CommonJS のプロジェクトでも、端末役が ES モジュールとして読めるようにする。
copyFileSync(join(pkg, "uc_device_noise.js"), join(out, "uc_device_noise.mjs"));
console.log(JSON.stringify({ built: out }));
