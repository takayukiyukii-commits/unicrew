# UNICREW — Pure CLI Conductor 設計

## 1. 目的と画面

UNICREW は、チャット（会話画面）で AI に仕事を頼み、ターミナルで CLI を操作するデスクトップアプリ。過去の会話（読むだけ）と RUNner の画面にも切り替えられる。
Tauri v2のウィンドウにNext.js / Reactの画面を表示する。

`app/page.tsx` が次の画面を切り替える。

| 画面 | 実装 | 用途 |
|---|---|---|
| チャット（中心） | `components/office/OfficeView.tsx`（並び）・`CrewChat.tsx`（会話） | プロジェクト（作業フォルダ）ごとの会話。メインの会話で頼み、メインの AI が足した AI に仕事を渡す。確認・結果・知らせ・変更の確認・Git / GitHub・プレビューもここから |
| 過去の会話 | `components/PastConversation.tsx` | v0.9.3 までのチャット（前のチャット）で保存した会話を読むだけ。前のチャットの画面とキャラクター・人格は 0.10.2 で撤去した。確認した会話だけ削除できる |
| RUNner | `components/RunnerView.tsx` | RUNner の仕事の一覧と進み具合。［止める］［追加の指示］「この仕事に入る」 |
| ターミナル | `components/TerminalPanes.tsx` | 1ページ6ペイン×4ページ（最大24）でCLIを操作。ペインの見出しの AI の名前から、そのペインの中で別の AI・シェルに切り替える |

前のチャットの機能（並列・議論・サイドチャット・チェックポイント・タスクキュー・差分・相互監査・スラッシュコマンド）は撤去した。復活させない。
前の版で「AIオフィス」に作った会社は、チャットの会話として引き継ぐ。前の保存は、起動時の `maskSavedSecrets`（自動で通した記録と知らせの鍵らしい文字を伏せ、許可の札の本文と吹き出しを空にする）のほかは書き換えない。0.10.2 で「AIオフィスの記録」の窓を外し、いまの会話へ全部写った前の版の記録は起動時に消す（`pruneLegacyRecords`）。

## 2. アーキテクチャ

```text
app/page.tsx
  ├─ OfficeView → OfficeRunner → agent_start / agent_send / agent_stop
  │                  │                         │
  │                  ├─ engine.step            ▼
  │                  └─ protocol.ts     Rust CliProvider → CLI subprocess
  │                                             │
  │                  ← agent events ← NormalizedEvent
  ├─ TerminalPanes → InteractiveTerminal → PTY
  │       └─ terminal-link → チャットの一覧の「ターミナルと RUNner の作業」
  ├─ RUNnerのローカル記録 → run-link → 同じ欄
  ├─ 定期実行 / ターミナルの「AI に渡す」 → boss-bus → メインの会話
  └─ PastConversation（過去の会話。読むだけ） ← storage.ts ← threads/<id>.json（旧localStorage は移し終えて控えを取ってから消す）
```

### Pure CLI Conductorの制約

- 公式CLI・OSSエージェントをsubprocessとして起動する。例外は Claude の会話で、既定は Agent SDK のつなぎ役（本人が入れた claude を起動）、設定1つで CLI に戻せる。ほかの商用AI SDKはimportしない
- 商用サービスのOAuthトークンを読み取り・保管・中継しない。ログインはCLIの機能を呼ぶ
- 会話の API キーは必要な CLI にだけ渡す。音声処理や短文の直接接続は `reviewed_api.rs` で利用者が見た依頼を1回だけ送る。SDK でもログインは本人の claude の機能を使い、OAuth のトークンは扱わない
- 公式ロゴ画像を同梱しない。識別はカテゴリ色・lucideアイコン・テキストを使う
- 「Official Claude app」「Powered by Anthropic」など提携を示唆する表現は禁止。Aboutには各社と無関係の独立アプリである旨を表示する
- 利用案内は「公式CLIのログイン状態を使う」と記述する
- OSSライセンス・NOTICEを同梱し、Aboutで表示する

利用条件は提供元の規約による。[Claude Codeの認証・利用条件](https://code.claude.com/docs/en/legal-and-compliance)と[Anthropic Consumer Terms](https://www.anthropic.com/legal/consumer-terms)を参照。CLIを起動するという実装方式だけで、規約への完全適合を断定しない。

## 3. プロジェクト・会話・仕事の進行

`lib/office/projects.ts` が、同じ作業フォルダの会話を1つのプロジェクトにまとめる。
プロジェクトの番号・名前・場所は `lib/project-catalog.ts` の一覧に持つ（1フォルダに1つ。同じ名前は許す）。会話には番号を持たせず、作業フォルダ（別フォルダの会話は元のフォルダ）で結び付ける。AI が働く場所はフォルダで決まるので、番号を二重に持つと食い違うため。一覧に無いフォルダの会話も、フォルダ名のプロジェクトとして出す（`lib/office/project-list.ts`）。前の版からの移し替えは要らない。
名前だけで作るときは、`src-tauri/src/project_folder.rs` がホームの `UNICREW/<名前>` を作り、Git が使えれば最初の空のコミットまで用意する。場所の変更と一覧から外す操作は、中の会話が全部止まっていて、予定・作業場所のコマンド・別の窓・Git の別フォルダが使っていないときだけ通す（`idleProject`）。フォルダの中身は動かさず、消さない。
会話1本は `lib/office/types.ts` の `Office`（名前・作業フォルダ・AI の一覧）。その中の AI は `Staff`（プロバイダ・モデル・役割・仕事のやり方・メインの AI かどうか）。型の名前は前の版の「会社・社員」のままで、画面には「会話」「AI」と出す。

新しい会話は、メインの AI 1つから始まる（`new-chat.ts` の `soloOffice`）。あとから「AI を追加」で増やせる。AI の表示名は、割り当てた AI の名前と番号から作る（`lib/office/agents.ts`）。

### 状態と副作用を分ける

`engine.step(run, office, input, locale)` は新しい `OfficeRun` と `OfficeEffect[]` を返す。
言語の既定は日本語。画面・Tauri・localStorageは読み書きしない。
通知・記録・attentionの文は `lib/office/i18n.ts` で日本語と英語を出し分ける。
AIの返答・利用者の入力・保存済みの記録は翻訳し直さない。

会話の実行中の状態は `lib/office/live-conversations.ts` に保持する。別の会話を開いたときは、先に開いた会話の仕事を続けられる。別の窓が使用している会話はロックで守り、停止・再開・引き継ぎを区別する。`OfficeRunner` が各担当の起動と応答を管理する。
同じ AI への起動と送信は順番に処理する。起動時にメインの AI・足した AI それぞれのシステムプロンプトを渡し、保存済みCLIセッションIDがあれば再開に使う。
足した AI は、手が空いて（作業中でも確認待ちでも許可待ちでもない）2分（`IDLE_STOP_MS`）たったら止めてメモリを空ける。CLIセッションIDは残すので、次に仕事を渡すと続きから起動し直す。その AI が出した道具の画面を開いている間は止めない。止める前に頼まれた仕事があれば止めずに先に通す。メインの AI は止めない。
AI ごとの会話は `OfficeRun.threads`（渡された仕事 `in`・使った道具の一覧 `tool`・返事 `out`・止まった知らせ `system`・利用者が直接送った文 `direct`）に残す。
人が止めたとき（`stop`）と、ほかの会話や場所へ移って止めるとき（`suspend`）は、書きかけの文と道具の記録を残し、文に `stopped` の印を付ける（道具の記録だけのとき、取りまとめ役はその記録に印を付け、足した AI は「途中で止めた」の行を足す）。合図は実行せず、完成した返事としても扱わない。`suspend` に `moved` を付けたときだけ、会話を移ったので止めたと記録する。
ブラウザのみでは `demo.ts` の見本を使い、本物のAIを呼ばない。

### メインの AI の合図

`lib/office/protocol.ts` が返答から合図を読み取る。表示が英語でも合図とAI向けシステムプロンプト・伝言は日本語のまま。

| 合図 | 動き |
|---|---|
| `[[依頼:宛先ID]] … [[/依頼]]`（`[[依頼:宛先ID\|仕事名]]` も可） | 足した AI に送る。1回の返事で複数へ依頼できる。`\|` の後ろの仕事名（20文字まで）は画面に「〇〇担当（Claude 2）」と出すだけで、宛先の照合は `\|` の前だけ |
| `[[質問]] … [[/質問]]` | 利用者の返事を待つ（自動で進める度合いが「完全自動」のときは、1つの仕事で8回まで「おすすめの案で進めて」と自動で返す） |
| `[[確認:題名]] … [[/確認]]` | 確認カードを出す。`ファイル: 場所` で成果物を指定（自動で進める度合いが「完全自動」のときは、1つの仕事で8回まで待たずに OK として進め、題・内容・ファイルを記録に残す） |
| `[[返事]] … [[/返事]]` | 相談の受け箱に返事の下書きを置く |
| `[[完了]]` | 仕事を完了にする |

足した AI の報告がそろったらメインの AI へまとめて渡す。途中の失敗も報告として返す。

送る `[[依頼]]` は最後の道具の後の文に書かれたものだけ。道具より前に書かれた依頼は控えておき（`engine.ts` の `carryDelegations`）、最後の文に同じ宛先・同じ本文で無く、その返事のうちに道具（`delegate_task`・`task_resume`）で同じ宛先・同じ本文の依頼を始めていなければ（`begun`。時刻では比べない）送らず、会話に「送っていません」と出し、メインの AI に1回だけ確かめてもらう（完了にしない・`unsentNote`）。ほかの AI の報告を待っている間に最後の文で書いた依頼も実行しないので、同じく知らせる。止めた返事・失敗・許可を断って止まった返事では知らせず、全体を止めたら知らせを捨てる。利用者の発言をメインの AI へ渡すときは、ほかの AI への最後の依頼の状態（作業中・報告済み・止まった）を添える（`withLeadFacts`）。添える事実は送る指示の本文ではなく別の欄（`before`／`after`）に置き、照合（添付・共有・再開）の後に `runner.ts` がつなぐ。終了を確かめられなかった接続がある会話では、利用者の発言（`【利用者から】` で始まる送信・確認への答え・作業途中の追加指示・許可を断るときの代わりの指示。定期実行と完全自動の代わりの返事は除く・`fromUser`）に「止まった記録も確かでない」を添える（`withStopNote`）。通常の送信では従量制の確認画面に出す前の本文に入れ、作業途中の追加指示と代わりの指示では `agentSend`／`steerAgent`／許可の答えの直前に入れる（依頼の状態は添えず注意だけ。Claude の代わりの指示は2000字の上限を超えるなら注意を付けない）。画面の記録・保存には出さない。前の接続の終了を確かめられないとき、メインの AI の `task_resume` は断る（同じ仕事を二重に動かさない）。
確認の「OKを出す」「差し戻す」はメインの AI への伝言になる。CLIの道具実行許可は別のpermission応答で扱う。
会話ごとに「自動で進める度合い」を持つ（`Office.autoLevel` の `ask` 毎回聞く、`tools` ほぼ全自動、`full` 完全自動）。初期値は `ask`。古い保存の `autoMode: true` は `full` として読む。毎回聞く場合、対応する CLI に確認を求める方式で接続する。自動で通した操作は `OfficeRun.autoLog` に最大200件残す。本人の判断を要する操作、委任時の上限、組織が定めた上限は別に確認する。接続先から届く選択式の質問は、本人に代わって回答しない。どの段階でも画面で回答を待ち、会話での質問に対する自動応答の回数に含めない。
許可・確認の通知にはボタンを付ける（Windows だけ。`src-tauri/src/attention.rs` の `notify_with_actions`）。通知に入りきらない長い操作には「許可する」を出さず、開いて全部読んでもらう。
許可の札に出す文は `lib/office/ask-text.ts` が作る（道具に渡す項目を全部出す・見えない文字や大量の空行は印に置き換える・4000字で切ったら切ったと書く）。
できた物は `lib/turn-artifacts.ts` で道具の実行結果から集め、完了時には設定に応じてプレビューを開く。

## 4. CLIプロバイダ

`src-tauri/src/providers/mod.rs` の `CliProvider` / `SessionHandle` がプロバイダ差異を吸収する。
`build_provider` と `lib/types.ts` の `Provider` は15種類。`PROVIDER_LABELS` と `HIDDEN_PROVIDERS` から選択できる接続を決める。ターミナル用の一覧は `lib/terminal-clis.ts` に持つ。

| 通信経路 | プロバイダ |
|---|---|
| Agent SDK のつなぎ役（既定）または CLI の JSON 出力 | Claude |
| 公式 CLI の app-server（毎回確認）または exec | Codex |
| 毎回確認は ACP、それ以外は CLI の JSON 出力 | Gemini / Cursor |
| ACP（JSON-RPC over stdio） | Goose / OpenCode / Codex-ACP / Kiro / Qwen / Kimi / Grok / Antigravity / fx |
| 専用の標準入出力 | Pi（RPC） / Muse Code（MSP） |

OpenCode は、Ollama が動いていてモデルが入っていればそこへつなぐ（`opencode_local.rs`。利用者が OpenCode の設定でモデルを選んでいれば、その設定に従う）。ネットの無料 AI に回るときは、最初の依頼を送る前に会話の中で知らせる。
イベント型は `src-tauri/src/providers/types.rs` の `NormalizedEvent`。フロントは `lib/tauri.ts` を経由して購読し、チャットの進行役へ渡す。
CLI引数の具体は各provider実装を正本にする。Codexの新規・再開では利用できる引数が異なるため、変更時は `scripts/verify_codex_route.py` で検証する。

### 統合の運用ルール

- L1: 外部CLIのsubprocess起動。L2: 導入補助の後、subprocess起動。L3: ACP対応CLIのsubprocessと標準ACPで通信する
- L3は対象CLIがACPを実装していることが前提。プロトコルを独自拡張しない
- ACP crateのバージョン範囲を固定し、無断で更新しない。現在のCargo.tomlは `agent-client-protocol = "0.11"`
- `THIRD_PARTY_LICENSES/agent-client-protocol/` にLICENSE / NOTICEを同梱し、Aboutに `Includes agent-client-protocol (Apache-2.0)` を表示する
- Goose本体crateの内蔵（L4）とベンダー専用SDK経由は採用しない
- プロバイダを増やすときはカテゴリでまとめ、設定は折り畳みで扱う。画面の色・操作ステップ・スクロール量を増やさない。詳細な制約は `AGENTS.md` に従う
- CLIの検出・インストール・ログインは既存のRust実装を使う。WindowsのPATHEXT解決と静かなプロセス起動を維持し、インストーラの多重起動を防ぐ
- Rustの非同期共有状態は `tokio::sync::Mutex` を使う

## 5. ターミナル・RUNner・定期実行

### ターミナル

`TerminalPanes.tsx` の上限は1ページ6ペイン×4ページ（最大24）。
`terminal-link.ts` が開始・道具使用・許可待ち・停止の知らせを運び、`OfficeView.tsx` がチャットの一覧の「ターミナルと RUNner の作業」の欄に出す（見るだけ）。プロジェクトの仕事の進行状態へは書き込まない。
「AI に渡す」は `app/page.tsx` → `boss-bus.ts` でメインの会話へ指示を送る。会話などの準備不足なら再送用の文を保持する。

貼り付け（Ctrl+V・Shift+Insert・右クリックの貼り付け）と一斉送信は `lib/hidden-chars.ts` で見えない文字を探し、見つかれば `PasteGuardDialog.tsx` で貼る前に聞く。
作業中の判定は `lib/pane-work-state.ts`（Claude はタイトルの合図、他は出力からの推定）。`WorkGuards.tsx` がそれを読んで、作業中は PC を眠らせず（Rust `keep_awake.rs`）、30秒ごとに「動いている」印を書く。前回が途中で止まったかを起動時に見て、帯で知らせる（印は起動ごとの ID。Rust `clean_exit.rs` がふつうに閉じた起動の ID を `clean_exits/` に1つずつ残し、そこに無い ID の古い印を「止まった」と読む。90秒以内の印は約100秒後に見直す）。会話は自動で開かない。

### 公式リモコン（Remote Control）

入口は「ファイル」→「スマホから操作（公式リモコン）…」（`RemoteControlModal.tsx`）。Claude・Codex の公式の Remote Control を始めるだけで、UNICREW は中継しない。Codex のサーバーは UNICREW を閉じても動き続けるので、画面に「サーバーを停止」を置く。Codex の Remote Control は Windows 未対応（Codex 公式の制約）。

本人の PC 間や UNIHUB からの接続は別経路。`owned_link.rs` が接続を管理し、`lib/office/owner-link.ts` で許可を確かめる。取り出す会話や表示は `owner-view.ts`、引き継ぎは `device-move.ts` と `device_changes.rs` が担当する。招待客の経路は選択した報告とコメントに限る。本人の PC の操作権限と分け、切断後の返事を適用しない。同じ PC の外部アプリとの連携は `local_tools/outside.rs` で扱う。

### RUNner

`run-link.ts` の `RunWatcher` はローカルの実行記録を読み、作業中・返事待ち・完了を知らせる。
`OfficeView.tsx` が約5秒ごとに確認し、チャットの一覧の「ターミナルと RUNner の作業」欄に出す（見るだけ）。
RUNnerの承認はしない（承認は UNIHUB）。RUNner の画面の［止める］［追加の指示］と、UNICREW だけで終えた仕事の終了は、ランナーの受け箱へ書き込む（RUNner につながった PC だけ。チャットで終えた仕事は、設定の `recordDoneWork` をオンにしたときだけ。横の相談は書かない）。動いている仕事の入口は `https://hub.uni-core.jp/app/run` を開く。

### 定期実行

`lib/routines.ts` は1回・毎日・平日・曜日・何時間ごと（1〜24時間）に対応する。前の版の保存（毎日だけ）も読む。`lib/routine-clock.ts` が起動中に次の分の境目を知らせる。
時刻を決める型（毎日・平日・曜日）は、同日未実行なら予定時刻を過ぎても対象になる。何時間ごとは、最後に動かした時刻（初回は作った時刻）から間隔を数える。メインの AI が受け取った場合だけ実行済みにする（その日と時刻を記録）。日付を指定した一度限りの予定と、担当・接続先を再照合する予定は `unicrew.routines.guarded.v1` に保管する。0.10.0でほかの予定を編集しても消えず、古い確認方法で実行されることもない。通常の繰り返しは `unicrew.routines.v2` に保存し、さらに前の版が読む `unicrew.routines.v1` には送り先を固定していない毎日の予定だけを書く（前の版は型を見ずに全部を毎日として動かすため）。
送り先は指定した会話。固定していない予定は実行時に選択中の会話を使う。過去の会話には追記しない。AI が提案して本人が承認した予定は、実行前に担当や権限を再確認する。

## 6. 保存と過去の会話

| データ | 保存・読込 |
|---|---|
| プロジェクトと会話の一覧 | localStorage `unicrew.projects.v1` |
| プロジェクトの名前と場所 | localStorage `unicrew.project.preferences.v1.projects`。一覧の絞り込みは `unicrew.project.scope.v1` |
| 選択中の会話 | localStorage `unicrew.projects.active.v1` |
| 会話の「いま」 | localStorage `unicrew.projects.run.v1.<会話ID>` |
| 前の版の会社・その「いま」 | localStorage `unicrew.offices.v1` / `unicrew.offices.active.v1` / `unicrew.office.run.v1.<会社ID>`。ふだんは読むだけで書き換えない。例外は起動時の `maskSavedSecrets` で、自動で通した記録と知らせの鍵らしい文字を伏せ、許可の札の本文と吹き出しを空にする。鍵らしい道具の名前も空にする。会話を消したとき、その会話の前の版の記録と一覧の行も消す。0.10.2 から、起動時に `pruneLegacyRecords`（`store.ts`）が、いまの会話へ全部写った記録とその一覧の行だけを消す（同じ番号の会話が自分の新しい保存を持ち、読み戻した後の新しい保存（と読み戻せる巻き戻しの控え）に、前の版の記録のやり取り・相談と返事・成果物・各 AI とのやり取りが中身ごと全部あり、作業の記録・確認の依頼（見せるファイル・頼んだ AI・時刻まで）・預けた指示・止めた後に再開できる指示も同じで、担当ごとの書きかけが無いときだけ。確かめられない記録、取り込み前の記録、`.broken` の控え、取り込みの印には触らない）。取り込んだ番号とそのときの印は `unicrew.projects.imported.v1` に控え、前の版に戻して進めた分は、次の起動で別の会話として足す |
| アプリ設定 / 定期実行 / 言語 | localStorage `unicrew.settings.v2` / `unicrew.routines.guarded.v1` / `unicrew.routines.v2`（前の版用に毎日の予定だけ `unicrew.routines.v1` にも書く。`unicrew.routines.v1.copy` は最後に見た v1 の控えで、前の版に戻して変えた分を見分ける） / `unicrew.locale` |
| 過去の会話（前のチャットの会話） | アプリ専用フォルダ `threads/<id>.json` と旧localStorage `unicrew.threads.v2` |
| AI の通信の記録 | アプリ専用フォルダ `ai-traffic/`（14日） |
| 成果物 | 会話で選んだ作業フォルダ |

`lib/office/store.ts` の `serializeRun` は応答途中の一時データや CLI の裏の仕事を保存しない。普通の許可の説明（`permissions[].text`）と吹き出しは保存しない。自動で通した操作（`autoLog`）と知らせにはコマンドなどが入るが、鍵らしい文字を含むものは道具の名前だけにする（名前も鍵らしければ名前も出さない。`secret-mask.ts`）。MCP の許可の引数や質問の選択肢は実行時の画面だけに出す。
記録は200件・通知60件・納品100件・相談30件・AI ごとの会話は1つ100行（1行4,000字まで。超えた分は切って「…」を付ける）に制限する。開き直すと実行中だった仕事を停止状態に戻し、続きの指示を待つ。

`lib/storage.ts` は過去の会話をアプリ専用フォルダの `threads/<id>.json` から読む（一覧が変わったとき＝移し替えと削除のときだけ書く）。起動時に旧localStorageの会話をこのフォルダへ移し、全部移せて控え（threads-backup/）も取れたあとで元を消す（何も上書きしない。同じIDで内容が違えば「（復元）」付きの別の会話として足す）。
確認後の削除は対象の会話だけに適用し、旧worktreeやチェックポイントは削除しない。

## 7. 検証

ロジックはVitest、型はTypeScript、書き方はESLintで検証する。
実機の操作手順は [E2E_TEST.md](E2E_TEST.md)。ブラウザの見本だけでCLI接続・成果物の実在を確認した扱いにはしない。
公開前は `python scripts/verify_public_repo.py` で、社内の場所・個人の連絡先・鍵・他社のロゴ画像が入っていないかを検査する。
Rust は `check` の `cargo` の仕事で、Windows（試験まで）・macOS・Linux（コンパイルまで）を確かめる。
