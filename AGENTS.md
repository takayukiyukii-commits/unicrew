# UNICREW 開発エージェント向けルール

このリポジトリは **UNICREW 配布版**（Pure CLI Conductor 方式）。
各社の CLI を起動して使う形で、ToS に適合した配布を行う。Claude の会話だけは Agent SDK（本人が入れた `claude` を起動する）を既定にし、設定1つで CLI に切り替えられる（下の絶対ルール1）。

## 絶対ルール（順守）

1. **商用 SDK は Claude の Agent SDK だけを、決めた1か所で使う（2026-12-15 改定）**
   - `@anthropic-ai/claude-agent-sdk` は `sidecar/claude-sdk/`（つなぎ役）だけが import する。Claude 本体は `pathToClaudeCodeExecutable` で本人が入れた `claude` を指定する
   - つなぎ口は `src-tauri/src/providers/claude.rs` の1か所。中身は SDK（`claude_sdk.rs` 経由・既定）と CLI（`claude -p` の stream-json）の2つで、設定 `claudeConnection` で切り替える。SDK で起動できないときは CLI で動く
   - つなぎ役のビルド出力（`src-tauri/resources/claude-sdk/bridge.mjs`）は Anthropic の条件の部品なのでリポジトリに入れない。NOTICE に Apache-2.0 と分けて書く
   - 画面には「Claude Code」の名前を出さない（Agent SDK の名前の決まり）。`@anthropic-ai/sdk`（API の直呼び）・`codex-sdk` など、ほかの商用 SDK は import しない
2. **OAuth トークン（Anthropic / OpenAI / Google 等の商用サービス）を UNICREW 側で読み取り・保管・中継しない**
   - CLI の login 機能だけを呼び出す。トークンは CLI が自前で `~/.claude/credentials` 等に持つ
3. **公式ロゴ画像（Anthropic / OpenAI / Claude / ChatGPT / Google / Gemini 等）を public/ に置かない**
   - テキスト名称・絵文字・カスタム色のみで識別する
   - 例外（2026-12-24・12-30 メンテナの判断）：AI とモデルを選ぶ所、設定の「AI の接続とモデル」、契約の残りを並べる使用量の一覧は、`brand-marks/` に置いた配布元の原本をそのまま出す（部品は `components/office/AgentIcon.tsx` の `OfficialMark` 1つ）。会話の一覧・吹き出しなど、ほかの画面には出さない
   - `brand-marks/sources.json` に、持ち主・出典・利用条件の場所・確かめた日・許可の状態・守る条件を控える。**取っていない許可を「取った」と書かない**（許可が明記されているのは一部だけ）
   - 足す・替えるときは、配布元の原本を1バイトも変えずに置いて控えを書く。自作・生成・似せた絵は置かない。公式の素材が無い会社は、代わりの印（lucide）のままにして `none` に理由を書く
   - `python scripts/verify_public_repo.py`（控えと中身の照合）と `tests/model-rail-marks.test.tsx` を通す。配布元から求めがあれば、その印を外す
4. **「Official Claude app」「Powered by Anthropic」等の提携訴求を書かない**
   - 各社とは無関係の独立アプリと明記する
5. **OSS エージェント（Apache-2.0 / MIT 系）を内蔵する場合は NOTICE 同梱と About 表記を必須**
   - 詳細は「プロバイダ統合の3層モデル」節参照

## プロバイダ統合の3層モデル（2026-05-10 採用）

UNICREW は候補ごとに以下の層を使い分ける。**業界標準 ACP（Agent Client Protocol）対応** のエージェントは L3 で一気に複数対応。

| 層 | 方式 | 通信プロトコル | 適用条件 | 例 |
|---|---|---|---|---|
| **L1** 外部 CLI subprocess | 公式 CLI または対応するプログラムを起動 | 各 CLI の標準入出力。Claude の既存のつなぎ役は絶対ルール1に従う | 商用 SDK 禁止対象 / OAuth 絡みなど | Claude / Codex / Gemini / Cursor / Pi / Muse Code |
| **L2** 自動インストール | 利用者が画面で頼んだときに UNICREW が `npm i -g` 等を実行、以後は subprocess 方式 | 各社独自 stream-json | OSS だが ACP 未対応 | 今は該当なし |
| **L3** **業界標準 ACP プロトコル経由** | ACP 対応コマンドを起動。導入経路は `resolve_acp_install_command` を確認 | `agent-client-protocol` で JSON-RPC over stdio | **ACP 対応エージェント** | Goose / OpenCode / Codex-ACP / Kiro / Qwen / Kimi / Grok / Antigravity / fx。Gemini・Cursor の毎回確認にも使用 |

> **Kimi は L3 の手動導入**：`kimi acp` で接続する（`src-tauri/src/providers/kimi.rs`）。導入は公式のスクリプト（Python は不要。Windows は Git for Windows が要る）で、自動では入れず、設定で「手動のみ」と案内する。ログインは Kimi CLI 側が持つ。

> **L4（Rust crate 内蔵）は採用見送り**: 検討の結果、`goose-sdk` は ACP client であって embed SDK ではないことが判明。本物の embed には goose 本体 crate が必要だが V8 同梱・MSRV 1.91.1 強制・ビルド時間爆発でコスト対価値が悪い（2026-05-10 再評価）。

### L3 採用の必須条件

- 対象エージェントが `<agent> acp` 等の ACP サブコマンドを実装していること
- `agent-client-protocol` crate（Apache-2.0 / Zed主導、crates.io 公開）を Cargo.toml に追加
- crate のメジャーバージョンを Cargo.toml で固定し、自動更新を防ぐ
- About 画面に "Includes agent-client-protocol (Apache-2.0)" 表記
- リポジトリ直下に `THIRD_PARTY_LICENSES/agent-client-protocol/` で NOTICE / LICENSE 同梱

### L3 採用のメリット

1. **業界標準採用** — Zed エディタと同じプロトコル、ベンダーロックイン無し
2. **型付き JSON-RPC** — stdout 文字列パースのバグ温床ゼロ
3. **許可の受け渡し**　CLI が送る許可の要求と選択肢に対応する。Kiro は全操作を事前許可する引数を渡さない
4. **共通の通信処理**　ACP の接続は `src-tauri/src/providers/acp_transport/` に集め、候補や権限の違いを確認する
5. **将来の拡張性** — 新しい ACP 対応 agent が出てきたら provider ファイル1つ追加するだけ

## やっていいこと

- 公式インストーラ（`irm https://claude.ai/install.ps1 | iex` / `curl -fsSL https://claude.ai/install.sh | bash`）を spawn してインストール手助け。Windows で失敗したときのみ `winget install --id Anthropic.ClaudeCode` にフォールバック
- `claude` / `codex` CLI を subprocess として動かす（L1。`agy` は L3 の `agy acp`）
- 利用者が画面で頼んだときに `npm install -g @qwen-code/qwen-code` 等を実行。コマンドの正本は `src-tauri/src/lib.rs` の `resolve_acp_install_command`
- `agent-client-protocol` crate を Cargo.toml に追加し、ACP 対応エージェントと型付き通信（L3）
- CLI の `--output-format stream-json` の出力を parse して UI 表示
- CLI の `--allowedTools` / `--permission-mode` で許可制御を渡す
- CLI の `--append-system-prompt-file` で、AI への決まり（役割・権限・初心者向けの説明など）を渡す（長い文を引数に直接入れない）。キャラクター・人格は撤去したので渡さない
- ターミナルを最大6分割×4ページにして、複数の CLI を並べて動かす
- 前のチャット（並列・議論・スラッシュコマンドなど）は 0.10.2 で撤去した。保存した会話は `components/PastConversation.tsx` で読むだけ。旧画面の手順を復活させない

## やってはいけないこと（追記）

- ❌ goose 本体 crate を Cargo.toml に直接追加（V8 同梱でバンドル爆発）
- ❌ ベンダー専用 SDK crate（goose-sdk 等）を介する（業界標準 ACP を直接使えるので不要）
- ❌ ACP プロトコル仕様を独自拡張（互換性壊れる）
- ❌ プロバイダが増えても UI に**プロバイダ毎のセクションをそのまま追加しない**（複雑化禁止、下記原則参照）

## UI 複雑化を避ける4原則（プロバイダ拡張時の絶対遵守）

プロバイダ数が 3 → 10+ に増えるため、UI を**カテゴリ抽象化**で守る。

### 原則1: 「カテゴリ」でまとめ、個別に並べない

UI で見せる単位は **モデルカテゴリ**（Claude系 / OpenAI系 / Google系 / OSS-ローカル系）。プロバイダ実体（claude / goose / opencode 等）は内部実装。

```
[Claude系]   公式Claude / Goose+Claude / Antigravity+Claude
[OpenAI系]   公式Codex / Codex-acp / OpenCode+OpenAI
[Google系]   公式Gemini / Antigravity+Gemini
[OSS-ローカル] OpenCode+Ollama / Qwen / Kimi
```

→ 視覚要素は4色のみ（カテゴリ色）、プロバイダ毎の色定義はしない

### 原則2: 初回の案内は「無料モード」を1ボタンで上位提示

初回起動時の status 一覧表示は禁止。「無料で始める」を最大ボタンで上位、既存ユーザー向けは小リンク。

### 原則3: SettingsModal は accordion 化

カテゴリ単位で折りたたみ、デフォルト全閉。バッジで「○件 接続中」のみ常時表示。プロバイダ毎の100行セクションをフラットに並べることを禁止。

### 原則4: 識別はカテゴリ色 + lucide アイコン + テキストで統一

`PROVIDER_BADGES` の絵文字は廃止。lucide-react アイコン + カテゴリ色の組合せで識別する。

### 守るべき不変量

新プロバイダを追加するとき、以下が破られたら**追加を中止して UI 設計を見直す**:

- SettingsModal のスクロール量が増えていない（accordion 折り畳みで吸収）

## 設計方針

詳細は [DESIGN.md](./DESIGN.md) 参照。要点:
- VSCode との差別化軸: **AI を動かすことに特化**（中身の確認や小さな直しはアプリ内のエディタ窓で。本格的なコード編集は外部）
- マルチAI対応の provider 抽象を Rust 側に置く（`src-tauri/src/providers/` に claude.rs・codex.rs・gemini.rs ほか）
- React 側は NormalizedEvent を購読する設計（プロバイダ依存を漏らさない）

## 開発時の制約

- Windows 11 + PowerShell が想定環境
- `tokio::sync::Mutex` 必須（std版はNG、`!Send` 制約）
- `build_silent_command` の PATHEXT 解決ヘルパは継承（npm.cmd / claude.cmd 対応）
- アバター画像は data URL 方式（Tauri asset protocol 不使用）

## やる前に必ず読む

- DESIGN.md — アーキテクチャ全景
- Anthropic ToS の最新版（CLI exempt の文言確認）


<!-- DOCDRIFT:rule -->
このファイル・README・設計書に書かれた「コードについての事実」（ファイルの場所・関数名・方式・DB名・使っているライブラリ・書き方の慣習）が、いまのコードと食い違っていたら、いまのコードに従う。動いている既存のコードを古い記述に合わせて書き換えない。見つけた食い違いは、最後の返答に全部挙げる（どの文書のどの記述が、コードのどこと違うか）。文書を直すかどうかは依頼者が決める。ただし運用ルール（書き込み先・禁止事項・承認・検査の手順・「直すべき基準」として書かれたもの）はこの対象外で、文書のほうに従う。（2026-10-26。指示ファイルの記述がコードと食い違うと、AIは古い記述に従いやすいという研究報告を受けて）
<!-- /DOCDRIFT:rule -->
