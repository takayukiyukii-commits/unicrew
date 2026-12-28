// スマホの画面が読み込む2つのファイル（relay.mjs・uc_device_noise_bg.wasm）に入っている、よその部品の許諾文を1つの文書にする。
// アプリに入っている物の一覧とは別（scripts/build_licenses.mjs）。こちらはブラウザへ配るので、だれでも開ける場所に一緒に置く。
// ネットには出ず、手元の cargo の控えを読む。許諾文が見つからない部品があれば、欠けたまま作らずに止まる。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundledParts, fill, pack, rustParts } from "../../build_licenses.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
const target = "wasm32-unknown-unknown";
const read = (...path) => readFileSync(join(root, ...path), "utf8").replaceAll("\r\n", "\n");

/** files＝relay.mjs に実際に入ったファイル。npm の部品（ハッシュの計算など）は、ここから持ち主を数える。 */
export function deviceParts(files) {
  // cargo metadata は、使わない選択肢の部品（snow の ring・p256 など）も返す。実際に組み立てる物だけを cargo tree で選ぶ
  const used = new Set(execFileSync("cargo", ["tree", "--offline", "--locked", "--target", target, "--edges", "normal,no-proc-macro",
    "--prefix", "none", "--format", "{p}", "--manifest-path", join(here, "Cargo.toml")], { encoding: "utf8" })
    .split("\n").map((line) => line.split(" ").slice(0, 2).join(" ")));
  const parts = rustParts(here, [target]).filter((part) => used.has(`${part.name} v${part.version}`));
  // UNICREW 自身と Rust の標準ライブラリは、cargo の一覧に出ない
  const own = { name: "UNICREW", version: "", license: "Apache-2.0", texts: [read("LICENSE").trim()] };
  const std = { name: "Rust standard library", version: "", license: "MIT OR Apache-2.0", texts: [] };
  return pack(fill([own, std, ...parts, ...bundledParts(files)], JSON.parse(read("THIRD_PARTY_LICENSES", "document-viewers", "originals.json"))));
}

export function deviceLicenses(files) {
  const { items, texts } = deviceParts(files);
  const missing = items.filter((item) => !item.texts.length).map((item) => `${item.name} ${item.version}`);
  if (missing.length) throw new Error("許諾文が見つからない部品があります " + missing.join("、"));
  return [
    "UNICREW: open-source notices for the phone page",
    "UNICREW のスマホの画面で使っている部品の許諾文",
    "",
    "Files: relay.mjs, uc_device_noise_bg.wasm",
    "Source: https://github.com/takayukiyukii-commits/unicrew",
    "",
    ...items.map((item) => `- ${[item.name, item.version].filter(Boolean).join(" ")} (${item.license}) [${item.texts.map((n) => n + 1).join(", ")}]`),
    ...texts.flatMap((text, i) => ["", "=".repeat(72), `[${i + 1}]`, "", text]),
    // 途中で切れたファイルを、受け取る側が見分けるための最後の行
    "", "=".repeat(72), `End of notices (${texts.length})`, "",
  ].join("\n");
}
