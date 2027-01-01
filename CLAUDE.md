# UNICREW — AIコーディング用デスクトップアプリ（完全無料・Apache-2.0）

- 配布: GitHub Releases（タグpush→release.ymlで3OS CI・Ed25519署名付き自動更新）
- 構成: Tauri v2 / Next.js / Rust（src-tauri）
- 位置づけ: 本体は無料・Apache-2.0 のデスクトップアプリ。新規利用は UNIHUB でサインインする。以前の利用を保存先で確認できた PC は手元の機能を引き続きサインインなしで使える。外部 AI・API の契約は利用者ごと。端末の接続に UNIHUB を使う

## この製品特有の地雷・決定事項（事故実績ベース）
- Cargo.lockは必ずコミット（gitignore禁止。CIがフレッシュ解決して上流非互換を掴む）
- 署名鍵（Ed25519）はリポジトリ外のローカル鍵保管場所で管理する。**紛失すると配布済みユーザーの自動更新が永久に停止する**ためバックアップ必須
- 新しいウィンドウを追加したら capabilities/default.json の windows 配列に必ず登録（漏れると該当ウィンドウ内のfs/event全拒否）
- Windows のメイン窓は OS の題名の行（アイコン・窓の名前・3つのボタンの行）を出さない（`src-tauri/src/conversation_window.rs` が窓を作るときに外し、画面に印を置く）。窓の3つのボタンは `components/WindowButtons.tsx` が右上に出し、許可は `capabilities/window-frame.json`（Windows のメイン窓だけ）。窓のいちばん上に来る行には `data-window-grab`（つかんで窓を動かす）、右上の角に来ることがある行には `ref={windowRow}`（ボタンと重なる間だけ右に余白。ボタンの高さと上下の位置はその行に合わせる）を付ける。確認の小窓や設定の画面が開いている間も、外側の地（窓いっぱいの暗い所・`<dialog>` の外側）ごしに窓のボタンといちばん上の帯のつかみが効く（`lib/window-frame.ts` の `onCover`。小窓の中身が重なる所は中身が勝つ）。上に重ねて出す欄（`.unicrew-side[data-overlay=true]`）は、ボタンがあるときは上の行の下から始める（`app/globals.css`）。macOS・Linux と、エディタ・プレビュー・会話の別窓は OS の題名の行のまま
- claude CLIのログインは非TTYでprintモード化→portable-ptyで実行（v0.2.32で根治済み）
- IMEカーソルは実カーソル信頼（VS Code方式）。スクレイピング補正はclaude UI刷新で壊れる
- リリース手順: 版数は package.json を正本に**7か所**（package.json / src-tauri/Cargo.toml / src-tauri/tauri.conf.json / src-tauri/Cargo.lock / package-lock.json / lib/whatsnew.ts の fallback / next.config.ts は package.json を読む実装のまま）＋ `public/whatsnew/<version>.md` を用意（ロック2本は `cargo check` と `npm install --ignore-scripts --no-audit --no-fund` で同期する。`npm version` は使わない＝勝手にタグを切る）→ **`python scripts/verify_version_sync.py` が ERROR 0**（`--selftest` で毒味可・check.yml でも走る）→タグpush→CI 3OS success確認→Draft/Publish はメンテナが判断
- 🚨 版数の告知は「更新したか」ではなく「機械が止めるか」で守る。2026-09-03 実測＝`lib/whatsnew.ts` が 0.3.2 のまま 0.3.7 まで5版出荷され、利用者に What's New が一度も出ていなかった（人が守る「版数3ファイル更新」は守られなかった）
- 🚨 公開リポジトリの境目: `python scripts/verify_public_repo.py` が ERROR 0（社内の場所・個人の連絡先・鍵・他社のロゴ画像。`--untracked` でまだ足していないファイルも見る）。check.yml でも走る
- 🚨 出荷前ゲート: タグを打つ前に、公開READMEの記述が実物と合っているかを機械照合する（署名の記述・対応OS・プロバイダ数）。**ERROR 0 を確認してからタグを打つ**。2026-08-28に「未署名」「9プロバイダ」の古い記述が、前日に更新したREADMEに残っていた（実際は Windows 署名済み・11プロバイダ）
- 🚨 他社CLIの引数を触ったら `python scripts/verify_codex_route.py` を通す（6項目・全組み合わせを実際に起動する）。**自社コードを1文字も変えていなくても、相手がフラグを整理した瞬間に壊れる**。2026-09-01 実測＝`codex exec --ask-for-approval` が消えており、**Planモード×Codexは新規・再開の両方で exit code 2 の起動即死**だった（UIからは「応答が来ない」としか見えない）。`codex exec` と `codex exec resume` で使えるフラグが違う（`-C` `-s/--sandbox` は resume に無い／`-c` `-i/--image` は両方にある）
- 🚨 AI へ渡す本文に **CLI 固有の道具名（`Read` 等）を書かない**。UNICREW は複数のプロバイダを載せていて、使える道具の名前は接続ごとに違う。※「だから他経路では必ず失敗する」は**誤り**（2026-09-01 実測で否定＝codex 0.150.1 は誤った道具名を無視して正答した）。書かない理由は「壊れるから」ではなく「モデルの気の利きに寄りかからないため」
- 🚨 アプリを使用中にビルドしないこと（前の版の `npm run build:tauri` は実行中の unicrew.exe を強制終了していて、作業中のアプリを落とした事故あり）。いまの `scripts/build_tauri.js` は起動中のアプリやほかのプロセスに触れず、`app/api`・`app/_api_tauri_backup` が残っているとき、`.next`・`out` が通常のフォルダでないときはビルドを止める
- 🚨 過去の会話（前のチャットで保存した会話）は `lib/storage.ts` がアプリ専用フォルダの `threads/<id>.json` から読む（一覧が変わったときだけ書く）。旧localStorageはこのフォルダへ移し、全部移せて控えも取れたあとで元を消す。同じIDで異なる内容は別の会話として残す。削除は利用者が確認した会話だけで、作業フォルダ・チェックポイント・ほかの会話は残す。チャット（会話画面）の会話とプロジェクト・その「いま」は `lib/office/store.ts` がlocalStorageへ保存する（`unicrew.projects.*`）。メインの会話の行は新しい200行だけをそこに残し、古い行は `lib/office/older-rows.ts` がIndexedDBへ移す（書けたと確かめてから外す。会話を最初から読む所は `allOlder` を足す）。**開発版と配布版は同じidentifierで保存先を共有するため、保存・削除の検証には使い捨て環境を使う**
- 🚨 **v0.9.3 までの会話と設定を失わない**。前の版の保存（`threads/`・`unicrew.threads.v2`・`unicrew.offices.v1`・`unicrew.office.run.v1.<id>`）は、読む側を残し、空や新しい形で上書きしない。`unicrew.routines.v1` だけは例外で、正本は `unicrew.routines.v2`。v1 には保存のたびに「毎日・宛先なし」の予定だけを前の版向けに書く（無ければ空になるので、復旧元には使えない）

## 現行の画面と仕事の進行

- 中心の画面は「チャット」（`components/office/OfficeView.tsx`）。プロジェクト（名前の付いた作業フォルダ。`lib/project-catalog.ts`）ごとに会話を持ち、メインの AI が足した AI に仕事を渡す。v0.9.3 までのチャット（前のチャット）は 0.10.2 で撤去し、保存した会話は「過去の会話」（`components/PastConversation.tsx`）で読むだけ。ほかに「RUNner」（`components/RunnerView.tsx`）と「ターミナル」（`components/TerminalPanes.tsx`）。切り替えは `app/page.tsx`
- 前のチャットの並列・議論・サイドチャット・チェックポイント・タスクキュー・差分・相互監査・スラッシュコマンドは撤去した。旧画面の手順を復活させない
- キャラクター・人格は撤去した。選べるのは素の AI だけで、キャラクターの人格・口調は AI に渡さない（チャットの「仕事のやり方」や依頼ごとの役割の指示は渡す）。自作のキャラクターの保存（`unicrew.user_characters.v1`）と会話に保存した番号は消さずに残す（読む部品はもう無い）
- 画面の言葉は「チャット」「過去の会話」「メインの会話」「AI を追加」。メインの会話の取りまとめ役は「Orchestrator(Claude)」、仕事を頼まれた AI は「〇〇担当（Claude 2）」と出す（`lib/office/job-name.ts`。表示だけで、宛先・配送・記録の照合には使わない）。一覧の各行には本人がチャット名を付けられる（`lib/office/chat-titles.ts`。会話ごとの設定に保存し、会話のオブジェクトには書かない＝作業中の AI の待ち合わせを切らない。一覧と見出しだけに出し、AI には渡さず、自動では書き換えない）。「会社」「社員」「AIオフィス」は画面に出さない（コードの型の名前 `Office`・`Staff` は残っている）。「Claude Code」の名前も画面に出さない（「Claude」と書く）
- `lib/office/engine.ts` は状態と出来事、呼び出し側が渡す表示言語から次の状態とeffectsを返す。画面・localStorageには触れない
- `lib/office/runner.ts` は会話の中の AI 1つにつきセッション1本を管理。`protocol.ts` の日本語の合図とAI向け指示は表示言語に合わせて変更しない
- `terminal-link.ts` はターミナルの状態を表示用に運ぶ。`run-link.ts` はRUNnerの記録を読み、置き場（`RUN_DIR_CANDIDATES` から `chooseRunDir` で選ぶ）を決める。RUNnerの仕事はサイドバーの「RUNner」（`components/RunnerView.tsx`）に流し、そこからの［止める］［追加の指示］は `run-view.ts`、「この仕事に入る」は `run-resume.ts`、UNICREWだけで終えた仕事の終了の書き込みは `run-done.ts`／`run-done-io.ts`（ランナーの受け箱 `_done` があるときだけ。横の相談は書かない）。承認はUNIHUBで行う
- 定期実行では `lib/routine-delivery.ts`、`lib/routine-target.ts` と `app/page.tsx` で宛先を確かめる。固定した会話と、実行時の選択に従う予定を区別する。裏での実行は別の作業場所を利用者が選んだ場合に限る

## AIの守り（AI専用の部屋と通信の記録・2026-12-05）

- 「ファイル」メニューの「AIの守り」で部屋で動かすをオンにすると、Windows で Claude Code／Codex を開くと WSL2 の部屋（既定 `UNICREW-AI`・置き場 %LOCALAPPDATA%）で動かす。判定＝`lib/ai-guard.ts`、準備＝`src-tauri/src/vm.rs` の `prepare_blocking`、部屋の中＝`src-tauri/room/*`
- 🚨 部屋の守りが確かめられないときは AI を起動しない（PC 上へ逃がさない）。通信の決め方を部屋へ渡せなかったときも起動しない
- 部屋の中の起動は `run.sh`（root）→ `run-inner.sh mount`（作業フォルダ1つだけ drvfs・/run と /tmp 類を仕事ごとに隠す）→ `run-inner.sh exec`（ネットとプロセスを分け、uid 47100・権限なしで AI を起動）。🚨 drvfs は `--pid` の空間の中でつなぐと失敗するので、mount 段を先に済ませる
- 通信は部屋の関所 `room_proxy.py`（Unix ソケット）だけを通る。許可の照合は名前を引く前に行い、確かめた番号へそのままつなぐ（引き直すと内側へつながる）。PC の中（127.x・169.254.x・PC 自身の番号・部屋の出口）はいつも止める
- 社内の番号（10.x・172.16/12・192.168/16・100.64/10・fc00::/7）は最初は止め、利用者が「社内の行き先」（`egress.rs` の lan・設定の `lan`）に足した名前（とその下の名前）・番号・範囲（IPv4 は /16 と同じ広さか、それより狭く・IPv6 は /48 まで。ポート付きは断る）だけ通す。部屋自身と出口の番号を調べられないときは社内を全部止める。PC の番号は部屋を使っている間30秒ごとに見直す（VPN などで増えたとき）。PC 自身の番号は本体が `pc_addrs` で渡し、部屋自身と出口は関所が `ip -j` で調べて、足してあっても止める。決まりの試験＝`python src-tauri/room/tests/test_room_proxy.py`
- Rust から画面に出す文は `ui_lang::tr`／`trf!` で日本語・英語を選ぶ（画面が `set_ui_locale` で言語を渡す）。記録ファイルの理由（note）は比べるのに使うので訳さない
- 🚨 WSL2 の部屋どうしはネットワークを共有している。部屋の中で全部の通信を塞ぐと利用者の別の Ubuntu まで止まるので、`firewall.sh` は uid 47100 だけを塞ぐ
- 🚨 部屋の中の台本を変えたら `ROOM_VERSION`（vm.rs）と `provision.sh` の VERSION を一緒に上げる。上げないと古い部屋のまま動く
- `\\wsl.localhost` から読めない部屋がある。記録は部屋の中で tail して受け取る
- 部屋の試験は重いので普段は動かさない：`UNICREW_ROOM_NAME=UNICREW-AI-TEST … cargo test --lib room_live -- --ignored`（使い捨ての部屋で。利用者の部屋では試さない）
- PC 上で動く AI の関所（`egress.rs`）は記録用で、抜け道を塞ぐ役ではない
- 🚨 部屋のログインは、部屋の中の Claude Code・Codex が自分で行う（Codex は未ログインなら `codex login --device-auth` を先に動かす）。UNICREW は OAuth トークンを読まない・写さない（AGENTS.md 絶対ルール2）。2026-12-05 に PC と部屋で写し合う作りを入れて、監査6回目でルール違反として外した（入れ替わるトークンを2か所で使うので、PC のログインも壊しうる）
- 🚨 `wsl.exe -- …` は命令をログインシェルに通す（`$(…)` が外側で先に展開される）。道具から呼ぶときは必ず `-e`
- 通信の記録は14日（ファイル名の日付で消す）。部屋側の記録は関所の利用者だけが読める（700/600）

## 共通ルール（要遵守）
- デプロイとコミットはワンセット（未コミット残し禁止）。git add は個別ファイル指定
- APIキー・秘密は直書き禁止（環境変数参照）。.env* はコミットしない
- 出力は日本語

## クラウドエージェント（Claude Code on the web）
- 環境準備は `.claude/settings.json` の SessionStart フック → `scripts/session-setup.sh`（fresh clone でだけフルインストール。node_modules があるときは触らない＝起動中プロセス保護）
- Node.js は 22.13 以上。合格基準は check.yml と同一の3本：`npx tsc --noEmit -p tsconfig.json` / `npm run lint` / `npm test`
- 🚨 クラウドに出すのは **Next 側のロジックとテストまで**。Tauri の Rust ビルド・署名・公証・実機確認はクラウド不可（CI とローカル）
- 運用ルール: `docs/cloud-agent.md`

