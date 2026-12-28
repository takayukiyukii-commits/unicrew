// 端末のページ（開発用）と、試験用の端末役（node）を組み立てる。
// 使い方: node scripts/remote-relay/device-page/build.mjs <wasm-bindgen の出力のフォルダ> <出力先のフォルダ>
// 出力先に置くもの：index.html・page.js（ページ）・uc_device_noise_bg.wasm（端末側の Noise）・
//   device-core.mjs と uc_device_noise.mjs（試験用の端末役 cli.mjs が読む）・licenses.txt（relay.mjs と wasm に入っている部品の許諾文）
// 出力はリポジトリに置かない（docs/remote-relay.md の「端末側（ブラウザ）の手元版」）。
import { build } from "esbuild";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deviceLicenses } from "../device-noise/licenses.mjs";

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
// UNIHUB に渡すのはこのモジュールと、同じ版の wasm と許諾文だけ。開発用のページや CLI は配らない。
// 空白を詰めると、組み立てたフォルダの名前が relay.mjs に残らない（wasm の側は device-noise/build.mjs が消す）。
// どのフォルダで組み立てても同じ指紋になり、配った物を元のコードと照らせる。
const banner = { js: "/*! UNICREW (Apache-2.0). Third-party notices: /unicrew-relay/licenses.txt */" };
const relay = await build({ ...common, banner, minifyWhitespace: true, metafile: true, platform: "browser", entryPoints: [join(here, "hub.ts")], outfile: join(out, "relay.mjs"), alias: { "uc-device-noise": join(pkg, "uc_device_noise.js") } });
// 許諾文に載せる部品は、名前の一覧を手で持たず、relay.mjs に実際に残ったファイルから決める
const kept = Object.entries(Object.values(relay.metafile.outputs)[0].inputs).filter(([, part]) => part.bytesInOutput > 0).map(([file]) => resolve(file));
await build({ ...common, platform: "browser", entryPoints: [join(here, "main.ts")], outfile: join(out, "page.js"), alias: { "uc-device-noise": join(pkg, "uc_device_noise.js") } });
await build({ ...common, platform: "neutral", mainFields: ["module", "main"], entryPoints: [join(here, "../../../lib/remote/device/index.ts")], outfile: join(out, "device-core.mjs") });
writeFileSync(join(out, "licenses.txt"), deviceLicenses(kept));
copyFileSync(join(here, "index.html"), join(out, "index.html"));
copyFileSync(join(pkg, "uc_device_noise_bg.wasm"), join(out, "uc_device_noise_bg.wasm"));
// 出力先の親が CommonJS のプロジェクトでも、端末役が ES モジュールとして読めるようにする。
copyFileSync(join(pkg, "uc_device_noise.js"), join(out, "uc_device_noise.mjs"));
console.log(JSON.stringify({ built: out }));
