# UNICREW に入っている部品

配布物に入る npm の部品（画面と、Claude のつなぎ役）と Rust の部品の版・許諾文は、同じ場所の `licenses.json` に収録し、アプリの「UNICREW について」からも開けるようにしています。元の配布物とソースは、npm の `https://www.npmjs.com/package/部品名/v/版` か、crates.io の `https://crates.io/crates/部品名/版` で入手できます（MPL-2.0 の部品も、変更せずに使っています）。

`licenses.json` は `node scripts/build_licenses.mjs` が作ります。手で書き換えず、部品を変えたら作り直してください。

- Windows・macOS・Linux の配布物に入る部品を、まとめて1つの一覧にしています。
- Claude の SDK は、部品を1つにまとめた形で配られています。中身を外から数えられないため、SDK が使うと宣言している部品を全部載せています（実際には入っていない部品も含みます）。
- 部品の中に入っている別の権利者の許諾文（文字の表・暗号の計算など）も、奥のフォルダまで探して載せています。配布物に入らない物（試験・見本・説明書・使っていない同梱のソース）の分は外します。外す物と理由は `scripts/build_licenses.mjs` の `NOT_SHIPPED` にあります。
- 許諾文のファイルが配布物に無い部品は、その版のリリース元の原本（`originals.json`。URL・版・SHA-256 付き）か、どの部品でも同じ全文になる許諾（Apache-2.0・MPL-2.0・BSL-1.0）の全文を載せています。どちらも無い部品は、許諾文を空にして「判定不能」と表示します。いまは5つです。`objc2`・`block2`・`objc2-encode`・`objc2-foundation` は、[リリース元の LICENSE.md](https://github.com/madsmtm/objc2/blob/8852b424193ca41602281b3d7540d7c8ed51e49a/LICENSE.md) に「MIT」と書かれているだけで、権利者の表示と許諾の本文がありません。`sigchld` は、リリース元にも許諾文のファイルがありません。

## 資料の表示に使う部品

DOMPurify は Apache-2.0 を選択。remark-math の許諾文は [リリース時の原本](https://github.com/remarkjs/remark-math/blob/d5d0660b150810a535bbb07eac6cc96a4510aa24/license) です。

## 数式の区切り

`vendor/markdown-math` は [micromark-extension-llm-math 3.1.0](https://www.npmjs.com/package/micromark-extension-llm-math/v/3.1.0) の配布物に [T3 Code 64fe9a63 の修正](https://github.com/pingdotgg/t3code/blob/64fe9a63/patches/micromark-extension-llm-math%403.1.0.patch) を適用し、`dev/lib` の構文解析5ファイルを取り出したものです。HTML の出力は使わず、型とローカル用のパッケージ情報を追加しました。元の部品と T3 の両方の許諾文を `vendor/markdown-math/LICENSE` に収録しています。

## PDF

[Mozilla PDF.js](https://github.com/mozilla/pdf.js) の `pdfjs-dist` 6.4.299 を利用。文書の処理、文字の対応表、フォント、色・画像の処理に必要なファイルを `next.config.ts` から `public/unicrew-readers/pdf/` に複写します。`legacy/build/pdf.worker.min.mjs` の名前は `pdf.worker.js` に変更。元のライセンスと同梱データごとの通知を表示用ファイルと `licenses.json` に含めます。文書のスクリプトを実行する部品は複写しません。

## エディタ

[Microsoft Monaco Editor](https://github.com/microsoft/monaco-editor) の `min/vs/` のスクリプトとスタイルを配布物に含め、端末内でファイルと差分を表示します。`monaco-editor` の LICENSE、ThirdPartyNotices.txt、React の部品・読み込みの部品・state-local の許諾文は、版とともに `licenses.json` に収録しています。
