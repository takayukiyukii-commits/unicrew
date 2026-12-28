// 端末側の Noise（WebAssembly）を組み立てる。出力はリポジトリに置かない（docs/remote-relay.md の「端末側（ブラウザ）の手元版」）。
// 使い方: node scripts/remote-relay/device-noise/build.mjs <wasm-bindgen 0.2.121 の実行ファイル> <出力先のフォルダ>
// Rust は部品の置き場（利用者の名前を含む）を成果物に埋め込む。だれでも取れるファイルになるので、決まった名前に置き換える。
// 同じ OS・同じ版の道具なら、だれの PC で組み立てても同じ中身になる。
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [bindgen, out] = process.argv.slice(2);
if (!bindgen || !out) {
  console.error("使い方: node build.mjs <wasm-bindgen の実行ファイル> <出力先>");
  process.exit(2);
}
const manifest = ["--manifest-path", join(here, "Cargo.toml")];
const target = "wasm32-unknown-unknown";
const flags = [[process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "/cargo"], [here, "/device-noise"]]
  .map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
execFileSync("cargo", ["build", "--locked", "--release", "--target", target, ...manifest],
  { stdio: "inherit", env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") } });
const { target_directory } = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--no-deps", "--format-version", "1", ...manifest]));
execFileSync(resolve(bindgen), ["--target", "web", "--out-dir", resolve(out), join(target_directory, target, "release", "uc_device_noise.wasm")],
  { stdio: "inherit" });
