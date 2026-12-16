# UNICREW

> AI を動かすことに特化した、マルチ AI デスクトップ。
> サブスクでも、ローカルでも、複数 AI を同時に動かせるランチャー。

**完全無料** で個人利用・商用利用ともに OK。Apache-2.0 ライセンス（[LICENSE](./LICENSE)）。

## 何ができる？

UNICREW は、AI に仕事を頼む **チャット**（起動時の画面）と、CLI を直接操作する **ターミナル** を備えたデスクトップアプリです。v0.9.3 までのチャットは **前のチャット** として残っていて、保存した会話の続きもそこで書けます。

**チャット**

- **プロジェクトごとの会話** — 名前を付けてプロジェクトを作り、その中で会話を始めます。名前だけで作ると、作業フォルダも `UNICREW` フォルダの中に用意します。一覧からは、絞り込み・名前の変更・場所の変更・一覧から外す（会話のある物は、あとで戻せます）ができます
- **頼み方** — 定額で使う Claude と Codex には、画像（PNG・JPEG）と文字のファイルを、入力欄に貼るか落とすだけで渡せます（PDF・Excel・Word は渡せません）。空の入力欄で ↑ を押すと、前に頼んだ文をもう一度出せます。作業中は、何をしているかとかかった時間が出ます。途中で止めても、そのとき書いていた文と、した作業の記録が残ります
- **会話を探して移る** — `Ctrl+K`（Mac は `Cmd+K`）で最近の会話を開けます。左の検索では、ほかの会話の本文も探せます。AI の作業が止まる移り方をするときは、先に確かめます
- **AI を足して分担** — メインの AI に頼むと、足した AI に仕事を渡して、報告・質問・確認・納品をまとめます。足した AI に直接頼むこともできます。手の空いた AI は2分で止まり、次の仕事で前の会話の続きから動きます
- **確認と納品** — 確認カードから「OKを出す」「差し戻す」を選び、できた物をその場で開けます。返事の中の、下線の付いたファイル名を押しても開け、コードは「コピー」ボタンで写せます。コード・Markdown・PDF・表・ノートブックなどを見る画面もあります
- **やり直しと会話の分岐** — 指示の直前まで、会話とファイルを戻せます。途中の返事から会話を分けることもできます
- **変更の確認・Git・GitHub** — AI が変えた所を見比べ、コミットやプルリクエストまで進められます（GitHub は公式の `gh` を使います）
- **自動で進める度合い** — 「毎回聞く／ほぼ全自動／完全自動」から選べます。「許可する」は、その1回だけの許可です。Codex・Kiro・Cursor は「毎回聞く」でも許可を求めずに動きます。Goose・OpenCode も、その AI の側で「確認する」設定にしていなければ同じです。Codex-ACP・Kimi は、版や設定によって求めないことがあります
- **定期の仕事** — 毎日・平日・曜日・何時間ごとに、決めた指示を会話へ送ります（アプリ起動中）。見本（朝の報告・週の振り返り・夜の片付けの点検）から作れます。頼む文と時刻は、あとから直せます（送り先を変えるときは作り直します）
- **相談の受け箱** — 貼り付けた相談に対する返事の下書きを依頼できます。送信は利用者が行います

**前のチャット**（左の一覧の「前のチャット」で開きます）

- 並列・議論・サイドチャット・チェックポイント・タスクキュー・差分・相互監査・キャラクター人格・スラッシュコマンドが、これまでどおり使えます
- 保存してある会話はそのまま残ります。「過去の会話」から開いて、続けて書けます

**ターミナルと RUNner**

- **ターミナル** — 1ページ6分割×4ページで CLI を操作します。選択した文字は「AI に渡す」でチャットに送れます。ペインで開けるAI＝Claude / Codex / Gemini CLI / Grok CLI / OpenCode / Qwen Code / Kimi CLI / Goose / Antigravity CLI / Muse Code（Windows は WSL の中で動きます）/ Cursor Agent（Windows を除く）。ペインの見出しの AI の名前を押すと、そのペインの中で別の AI に切り替えられます（同じ場所で開き直し、いまの会話は終わります。作業フォルダはそのペインで最後に分かっているフォルダを使い（シェル統合を入れていないと cd の移動は追えません）、無くなっていればいつもの作業フォルダで開きます。ターミナルで開く OpenCode は、OpenCode 自身の設定のまま動きます）
- **RUNner連動** — このPCにあるRUNnerの記録を読み、仕事の進み具合をサイドバーの「RUNner」に流します。そこから［止める］と［追加の指示］を出せます。仕事が終わったあとは「この仕事に入る」で、同じAIとの会話の続きをターミナルで開けます。承認はRUNner（UNIHUB）の画面で行います

**どの画面でも**

- **11 プロバイダ対応** — Claude / Codex / Gemini / Goose / OpenCode / Codex-ACP / Kiro / Qwen / Kimi / Grok / Cursor。AI ごとにモデルを選べます
- **押して話す** — 右 Alt を押しながら話して離すと、文字にして送ります。Windows では、右 Alt を短く押すと Windows の音声入力が開き、話しながら文字が入ります。PC の中だけで文字にする方法も選べます（声の送り先は [PRIVACY.md](./PRIVACY.md)）
- **AIの守り** — 「ファイル」→「AIの守り」で、AI がどこと通信したかを記録します（14日分・PC の外へは送りません）。Windows では Claude と Codex を AI 専用の部屋（WSL）で動かせます。部屋の AI には作業フォルダ1つだけを見せ、会社のネットワークの中へは「社内の行き先」に足したところにだけつなぎます
- **WSL の Codex** — Windows で自分の WSL に Codex を入れている人は、設定の「Codex を動かす場所」で、会話の画面の Codex を WSL の中で動かせます。WSL の中の Codex のログインを使います。「AIの守り」の部屋とは別で、通信の記録は残らず、「決めた行き先だけ通す」も効きません。「会話に途中経過や結果を表示」・スキルと MCP の切り替え・専用の作業フォルダとは、まだ一緒に使えません。WSL の中のフォルダは作業フォルダに選べず、WSL で動かしている間は Codex の利用枠を表示できません
- **Free モード** — 「ファイル」→「無料で使える AI を準備する」からOllama + OpenCodeを準備できます
- **スマホから操作（公式リモコン）** — 「ファイル」→「スマホから操作（公式リモコン）…」から、Claude・Codex の公式の Remote Control を始められます（Codex は Windows 未対応）
- **作業中は PC を眠らせない・落ちたあとの知らせ** — AI の作業中だけスリープを止めます（Windows）。途中で止まったら、次に開いたときに知らせます
- **貼り付けの見張り** — ターミナルに貼り付ける文に見えない文字（AI への隠れた指示に使われる文字）があれば、貼る前に知らせます

Windows 版だけの機能：アプリ内のブラウザー、端末から開く `unicrew` コマンド、Android の画面の見本（試験中）、[自分で作った画面](./docs/custom-screen.md)、WSL の Codex、AI 専用の部屋、作業中のスリープ防止、MCP の道具が返す画面を会話の中に出すこと、通知のボタンからの返事。

## 動かす経路は 3 種類

| 経路 | 必要なもの | 月額 |
|---|---|---|
| **完全無料（Free モード）** | Ollama + OpenCode（アプリ内ボタンで自動セットアップ） | 0 円 |
| **サブスク経路** | Claude Pro / Max / ChatGPT Plus / Pro 等の既存契約 | 既存契約のみ |
| **BYOK 経路** | 各プロバイダの API キー（OpenAI / Alibaba Cloud 等） | 従量課金 |

利用するCLIの認証・契約に合わせて設定し、会話ごとに使うAIを選べます。

## 設計の核：Pure CLI Conductor

UNICREW は公式CLI・OSSエージェントを subprocess として起動します。
Claude の会話は Anthropic の Agent SDK で、あなたが入れた Claude の CLI を起動して動かします（設定でターミナルと同じ CLI の形に切り替えられます）。そのほかの商用SDK（`codex-sdk` 等）は使いません。どの経路でも OAuth トークンの読み取り・保管・中継はせず、ログインは各CLIの機能を使います。

各サービスの利用条件は提供元の規約に従います。[Claude Codeの認証・利用条件](https://code.claude.com/docs/en/legal-and-compliance)と[Anthropic Consumer Terms](https://www.anthropic.com/legal/consumer-terms)を参照してください。

ACP 対応プロバイダ（Goose / OpenCode / Codex-ACP / Kiro / Qwen / Kimi / Grok）は業界標準 ACP プロトコル経由で接続します。

詳細は [DESIGN.md](./DESIGN.md) と [AGENTS.md](./AGENTS.md) を参照。

## アーキテクチャ

```text
Tauri + Next.js / React
  ├─ チャット → 進行役 → AIごとのセッション
  │                          ├─ Agent SDK のつなぎ役 または JSON出力: Claude
  │                          ├─ JSON出力: Codex / Cursor / Gemini
  │                          └─ ACP: Goose / OpenCode / Codex-ACP / Kiro / Qwen / Kimi / Grok
  ├─ 前のチャット → 選んだCLIのセッション（並列・議論では複数）
  ├─ ターミナル（1ページ6分割×4） → CLIを直接操作 → チャットの一覧に状態を表示
  ├─ RUNnerのローカル記録 → サイドバーの「RUNner」で仕事の進み具合を流す（止める・追加の指示はランナーの受け箱にファイルで置く）
  └─ 保存した会話（threads/） ⇄ 前のチャット
```

## 必要環境

- **OS**: Windows 10 1809+ / Windows 11 / macOS 11+ / Linux（3 OS 分のインストーラーを Releases で配布）
  - macOS は **Safari 15.4 以上**が必要です（UNICREW の画面は Mac に入っている Safari の部品で表示されます）。古い場合は「ソフトウェアアップデート」で Safari か macOS を更新してください。足りないときはアプリが起動時に案内を表示します
- **AI を動かすために、以下のいずれか 1 つ以上**:
  - Claude Pro / Max のサブスクリプション
  - ChatGPT Plus / Pro のサブスクリプション
  - 任意のプロバイダの API キー
  - Free モード（Ollama + OpenCode、アプリから自動セットアップ可能）

### 開発（ソースから動かす場合）

- **Node.js 22.13+**
- **Rust（rustup） 1.91.1+**
- **Visual Studio 2022 Build Tools**（Windows・C++ workload 必須）

## 起動

### 配布バイナリ

[Releases](https://github.com/takayukiyukii-commits/unicrew/releases/latest) から、お使いの OS 向けのファイルをダウンロードしてインストール。

| OS | ファイル |
|---|---|
| Windows | `UNICREW_*_x64-setup.exe` / `UNICREW_*_x64_ja-JP.msi` |
| macOS | `UNICREW_*_universal.dmg` |
| Linux | `UNICREW_*_amd64.AppImage` / `*_amd64.deb` / `*.x86_64.rpm` |

**コード署名の状況**

| OS | 署名 | 初回起動時 |
|---|---|---|
| **Windows** | **ZUBOLAND株式会社名義で署名済み**（v0.2.47〜） | 通常は警告が出ません。出た場合は「詳細情報」→「実行」で、発行元が ZUBOLAND株式会社 であることを確認してください |
| **macOS** | 未署名（Apple Developer Program 未加入のため） | 一度開こうとして警告を閉じたあと、「システム設定」→「プライバシーとセキュリティ」→「このまま開く」（macOS 14 以前はアプリを右クリック →「開く」でも可） |
| **Linux** | 未署名 | AppImage は実行権限を付けてから起動してください（`chmod +x`） |

配布物には Tauri Updater 用の署名ファイル（`.sig`）が付いており、自動更新はこの署名を検証してから適用されます。

### 開発起動

```powershell
# 初回のみ
npm install

# 開発起動
npm run tauri:dev
```

初回ビルドは Rust のコンパイルで 5–10 分かかります。

## 配布ビルド

```powershell
npm run tauri:build
```

成果物：
- Windows: `src-tauri/target/release/bundle/msi/UNICREW_*.msi`
- macOS: `src-tauri/target/release/bundle/dmg/UNICREW_*.dmg`

画面だけを自分で手直しして、入れてある UNICREW（Windows の配布版）で使うこともできます。手順と注意は [docs/custom-screen.md](./docs/custom-screen.md)。

## ディレクトリ構成

以下は主要なファイルです。

```text
unicrew/
├── app/
│   ├── page.tsx                  # チャット・前のチャット・RUNner・ターミナルの切替
│   ├── editor/                   # 別ウィンドウのエディタ
│   └── preview/                  # 成果物プレビュー
├── components/
│   ├── office/                   # チャット（会話の一覧・会話・変更の確認・GitHub）
│   ├── ClassicChat.tsx           # 前のチャットの全体（保存した会話の続きもここで書く）
│   ├── ClassicSidebar.tsx        # 前のチャットの会話の一覧
│   ├── ChatPane.tsx              # 前のチャットの会話1つ分
│   ├── RunnerView.tsx            # RUNner の仕事の画面
│   ├── AiGuardModal.tsx          # AIの守り（通信の記録・AI専用の部屋・社内の行き先）
│   ├── TerminalPanes.tsx         # ターミナル（1ページ6分割×4）
│   ├── InteractiveTerminal.tsx
│   ├── Sidebar.tsx
│   ├── SettingsModal.tsx
│   ├── FreeModeWizard.tsx
│   └── RoutinesModal.tsx
├── lib/
│   ├── office/
│   │   ├── engine.ts             # 仕事の進行
│   │   ├── runner.ts             # CLIとの接続
│   │   ├── protocol.ts           # メインの AI の合図
│   │   ├── projects.ts           # プロジェクト（作業フォルダ）
│   │   ├── store.ts              # 会話・現在の仕事の保存
│   │   ├── i18n.ts               # チャットの日本語・英語
│   │   ├── terminal-link.ts      # ターミナルの作業表示
│   │   ├── run-link.ts           # RUNnerの記録を読む
│   │   ├── run-view.ts           # RUNner の画面に流す仕事の中身・受け箱に置くファイル
│   │   └── run-resume.ts         # 「この仕事に入る」（会話の続きを開く）
│   ├── storage.ts                # 前のチャットの会話・設定の保存
│   ├── routines.ts               # 定期の仕事
│   ├── types.ts
│   └── tauri.ts
├── src-tauri/
│   ├── src/
│   │   ├── lib.rs
│   │   ├── thread_store.rs       # 前のチャットの会話ファイル
│   │   └── providers/            # CLI subprocess / ACP
│   └── Cargo.toml
├── sidecar/claude-sdk/           # Claude の Agent SDK とのつなぎ役
├── THIRD_PARTY_LICENSES/
├── public/whatsnew/
├── LICENSE
├── NOTICE
├── PRIVACY.md
└── TERMS.md
```

## 使い方フロー

1. 設定の「AI の接続とモデル」で、使うAI CLIの導入・ログインを確認します。Free モードは「ファイル」→「無料で使える AI を準備する」から開けます
2. チャットの「プロジェクトを始める」でプロジェクトの名前（または今ある作業フォルダ）と最初に依頼する AI を選び、「会話を始める」を押します
3. メインの会話に、頼みたい仕事を書きます。必要なら AI が質問し、足した AI に仕事を渡します。一覧の AI の名前を押すと、その AI の会話が見られます
4. 確認カードが届いたら中身を見て「OKを出す」か、理由を書いて「差し戻す」を選びます
5. できた物を開いて確かめます。ターミナルで直接CLIを操作することもできます

新しい会話は、メインの AI 1つから始まります。「AI を追加」で増やせます。AI ごとに、モデルと仕事のやり方を決められます。

## ターミナル・RUNnerとの連動

ターミナルで Claude を動かすと、その作業（作業中・許可待ち・終わった）が、チャットの一覧の「ターミナルと RUNner の作業」の欄に出ます（ほかの AI のターミナルは、いまは出ません）。ターミナルの許可にはターミナル側で答えます。

RUNner連動は、このPCにあるRUNnerの作業記録を読みます。作業中・返事待ちの仕事があると「UNIHUB で開く」入口が出ます。

- **RUNner の画面**：RUNnerが仕事を始めると、サイドバーの「RUNner」の一覧に足され、AIが何をしているかが流れます（ターミナルには開きません。AIに直接打ち込む画面ではありません）。まだ見ていない仕事は、サイドバーに数が出ます。
  - ［止める］はこのPCですぐに効きます。
  - ［追加の指示］はRUNnerに届き、AIが次にRUNnerの道具を使うときに受け取ります（すぐ割り込むわけではありません）。このPCを「このパソコンをつなぐ」でつないでいて、頼んだ人の鍵のときだけ受け付けます。
  - 送った指示がAIに渡ったかどうかは、RUNner の画面に出ます。
- **この仕事に入る**：仕事が終わったか返事待ちのとき、その仕事の作業フォルダで、AIとの会話の続きをターミナルに開きます（Claude と Codex で動いた仕事）。
- **UNICREWで終えた仕事をRUNnerに残せます**：「この仕事に入る」で仕上げた仕事は、AIが終わりのメモを作業フォルダに書くと、そのゴールをRUNnerで終了にします。チャットで始めて終えた仕事は、「設定 → プライバシーと合言葉 →「チャットで終えた仕事を RUNner に残す」」をオンにしたときだけ、RUNnerに済んだ仕事として書き込みます（はじめはオフ。AI への「相談」は書き込みません）。どちらも、このPCのランナーを通して送ります。**ランナー 0.8.5 以降が必要です**（それより前のランナーや、RUNner につないでいない PC では何も書き込みません）。「この仕事に入る」の後に RUNner が同じ仕事の依頼を始めたら、その仕事のメモは送りません。
- 承認はRUNnerの画面で行います。UNICREW からは承認できません。

定期の仕事は、毎日・平日・曜日を選んで・何時間ごと（1〜24時間）のどれかで、決めた指示を会話に届けます。送り先は、選んでいる会話か、予定ごとに固定した会話です。アプリが動いている間だけ、約60秒ごとに確認します。時刻を決める型（毎日・平日・曜日）は、その日まだ実行していなければ指定時刻を過ぎてからでも1回だけ届けます。何時間ごとは、最後に届けた時刻（初回は作った時刻）から数えます。会話や作業フォルダの準備ができていない場合は実行済みになりません。

## トラブルシューティング

- **Rust ビルド時の link.exe エラー** → Visual Studio Build Tools (C++ workload) が必要
- **「next dev server is already running」** → `Get-NetTCPConnection -LocalPort 1420` で確認、`Stop-Process -Id <PID> -Force`
- **Claude CLI が見つからない** → 下の「Claude Code が入らない時」を参照
- **認証エラー** → 設定 → AI の接続とモデル → ログイン
- **SmartScreen 警告**（インストール時）→ 詳細情報 → 実行

### Claude Code が入らない時

UNICREW の「インストール」ボタンは、内部で公式のネイティブインストーラを実行しています。うまくいかない場合は同じことを手で実行してください。

1. UNICREW を閉じる（インストーラを二重に走らせないため）
2. PowerShell を開いて `irm https://claude.ai/install.ps1 | iex`
3. PowerShell を開き直して `claude --version` → バージョンが出れば成功
4. UNICREW を起動すると「インストール済」になります

`winget install --id Anthropic.ClaudeCode` で入れようとして

```
remove: The process cannot access the file because it is being used by another process
```

が出た場合は、winget が二重に走って一時ファイルを取り合っています。**その表示が出ても実際にはインストールが完了していることがあるので、まず `claude --version` を確認してください。** 入っていなければ、

```powershell
Remove-Item "$env:TEMP\WinGet" -Recurse -Force -ErrorAction SilentlyContinue
```

で一時ファイルを消してから 2. をやり直してください。

### Gemini CLI が入らない時

Gemini CLI は npm 配布です。**Node.js（npm）が先に必要**です。

1. `node -v` で確認（出なければ https://nodejs.org からインストール）
2. **Node.js を入れた直後は UNICREW を一度終了して起動し直す**（起動中のアプリは新しい PATH を知らないため）
3. `npm install -g @google/gemini-cli`
4. `gemini --version` で確認

### Codex CLI が入らない時

1. UNICREW を閉じる
2. PowerShell で `irm https://chatgpt.com/codex/install.ps1 | iex`（mac/Linux は `curl -fsSL https://chatgpt.com/codex/install.sh | sh`）
3. `codex --version` で確認

Codex は任意です。使う場合は設定で導入・ログインを確認してください。

## 更新

新しい版が出ると、アプリが **GitHub Releases の `latest.json`** を見て通知します（Tauri Updater）。

- 配布物に付いている **minisign 署名（`.sig`）を検証してから**適用します。署名が合わないものは適用されません
- Windows 版は Authenticode 署名済みの実行ファイルに対して更新署名を作っているため、
  **手元で差し替えたビルドでは更新が通りません**（正規の配布物だけが更新される設計です）

## データはどこに保存されるか

会話と仕事の記録は、このPCのアプリ内に保存されます。AIへの指示は利用するCLIを通じて選択したプロバイダへ送られます。

| OS | 場所 |
|---|---|
| Windows | `%APPDATA%\jp.unilinks.unicrew\` |
| macOS | `~/Library/Application Support/jp.unilinks.unicrew/` |
| Linux | `~/.local/share/jp.unilinks.unicrew/` |

- **チャットの会話とプロジェクト**：WebViewのlocalStorage（`unicrew.projects.v1` / `unicrew.projects.active.v1` / `unicrew.projects.run.v1.<会話ID>`）。プロジェクトの名前と場所は `unicrew.project.preferences.v1.projects`。AI ごとの会話は100行まで（1行4,000字まで。超えた分は切る）残します。書きかけの返事は保存しません
- **前の版の「AIオフィス」の会社**：localStorage（`unicrew.offices.v1` / `unicrew.office.run.v1.<会社ID>`）。チャットの会話として引き継ぎ、元の記録は書き換えません（「AIオフィスの記録」で読めます）。その会話を削除したときは、元の記録も消えます。前の版に戻して進めた分は、次に新しい版で開いたとき「（前の版で進めた分）」という別の会話で足します（取り込んだ控え＝`unicrew.projects.imported.v1`）
- **前のチャットの会話**：上記アプリ専用フォルダの `threads/<id>.json` に保存し、会話が変わるたびに書き戻します。旧localStorageの `unicrew.threads.v2` は起動時にこのフォルダへ移し、全部移せて控え（`threads-backup/`）も取れたあとで元を消します。削除は確認した会話だけです
- **アプリ設定・定期の仕事・表示言語**：localStorage（`unicrew.settings.v2` / `unicrew.routines.v2`（前の版用に、毎日の予定だけを `unicrew.routines.v1` にも書き、その控えを `unicrew.routines.v1.copy` に残します） / `unicrew.locale`）
- **知らせの記録**：localStorage（`unicrew.hintsSeen`＝一度だけのヒントを見たか / `unicrew.sendCount`＝AI に送った回数 / `unicrew.starPrompt.done`＝GitHub のスターのお願いを押したか閉じたか）。どれも外へは送りません
- **作業中にアプリが止まったかの記録**：localStorage の `unicrew.running.<起動ごとのID>`（30秒ごとに書き直し、ふつうに閉じると消えます）と、上記アプリ専用フォルダの `clean_exits/`（ふつうに閉じた起動の ID。新しい50件だけ残します）
- **AI の通信の記録**：上記アプリ専用フォルダの `ai-traffic/`（14日分）
- **作業用の別フォルダ・取り込み用のパッチ**：上記アプリ専用フォルダの `worktrees/`・`patches/`。巻き戻し用の記録は、対象のリポジトリの中（`refs/unicrew/checkpoints/`）に残ります。会話を消しても、どれも残ります
- **道具の画面**（Windows）：`%LOCALAPPDATA%\jp.unilinks.unicrew\mcp-apps\`。MCP の道具が返した画面・渡した内容・結果を、新しい100件・合計200MBまで残します。会話を消すと一緒に消えます（分けた会話でも使っている画面は、その会話も消したときに消えます）
- **自分で作った画面の写し**（Windows）：`%LOCALAPPDATA%\jp.unilinks.unicrew\custom-screen\`。設定の「自分で作った画面」で選んだときだけ作り、「使うのをやめる」で消えます（その画面で開いている間は、次に開いたときに消えます）
- **画面の好みや下書きなど、そのほかの控え**：localStorage の `unicrew.` で始まる項目（一覧の並び・送る前の下書き・見送った更新の版など）。外へは送りません
- **端末内の文字起こしのモデル**：Windows は `%LOCALAPPDATA%\jp.unilinks.unicrew\whisper`（macOS・Linux はキャッシュ用のフォルダの同じ名前の場所）
- **成果物**：会話で選んだ作業フォルダ。会話を削除しても作業フォルダのファイルは削除しません
- **配布アプリから登録するAPIキー**：OSの資格情報ストア（`src-tauri/src/lib.rs` のkeyring経路）
- **CLIの認証・セッション履歴**：各CLIが管理します。チャットは再開に使うCLIセッションIDを記録します

- AI との会話は、あなたが選んだプロバイダ（Claude / Codex / ローカルの Ollama など）へ直接送られます。会話が自動で当社に届くことはありません
- UNICREW の会話で OpenCode を使うと、このPCの Ollama にあるモデル（Free モードで入れた qwen2.5-coder:7b を優先）につなぎます。OpenCode の設定で自分でモデルを選んでいる場合は、その設定に従います。Ollama が動いていないときは OpenCode のネットの無料の AI で動くため、そのことを最初の返事の頭でお知らせします（会話は PC の外へ送られます）
- 当社へ届くのは、①何台で使われているかを知るための**匿名の起動情報**（設定でオフにできます）②**使い心地のアンケート**（書いて「送信する」を押したときだけ）③RUNner につないだ PC での**終えた仕事の記録・追加の指示・押して話した声**（チャットで終えた仕事の題と最後の返事は、設定をオンにしたときだけ）の3つです。詳しくは [PRIVACY.md](./PRIVACY.md)

## アンインストール

- **Windows**: 「設定 → アプリ」から削除（msi 版は「プログラムの追加と削除」）
- **macOS**: アプリケーションフォルダから削除
- **Linux**: deb 版は `sudo apt remove <パッケージ名>`（`dpkg -l | grep -i unicrew` で確認）／ AppImage はファイルを削除

上のデータフォルダは残ります。設定やセッション履歴も消したい場合は、手で削除してください。
「AIの守り」で AI 専用の部屋を作った場合、部屋（WSL）はアプリを消しても残ります。先に「ファイル」→「AIの守り」→「部屋を消す」を押してから、アプリを削除してください（部屋の中の道具・通信の記録・ログインが消えます）。PC 側の通信の記録はデータフォルダの `ai-traffic` にあります。
なお UNICREW がインストールした AI CLI（Claude Code・Ollama など）は**別のソフト**なので、
それぞれの手順でアンインストールしてください。

## よくある質問

<details>
<summary><b>本当に無料ですか？ 何かを買う必要はありますか？</b></summary>

UNICREW 自体は完全無料（Apache-2.0）です。
AI を動かす経路として、①Free モード（Ollama + OpenCode・0円）②既存のサブスク ③APIキー のどれかを選びます。
**Free モードだけなら、1円も払わずに使えます。**
</details>

<details>
<summary><b>VSCode や Cursor の代わりになりますか？</b></summary>

なりません。UNICREW は**コードエディタではなく、AI を動かすことに特化した道具**です。
チャットでの仕事の分担と進行、ターミナルでのCLI操作を中心に使います。中身の確認や小さな直しはアプリ内の窓でもできますが、本格的な編集には外部のエディタをお使いください。
</details>

<details>
<summary><b>会社のコードを触らせても大丈夫ですか？</b></summary>

会話の送り先は、あなたが選んだプロバイダです。UNICREW は中身を預かりません。
外に出したくない場合は Free モード（ローカルの Ollama）を選んでください。会話が PC の外に出ないのは、Ollama が動いていて、OpenCode がこの PC のモデルにつながっているときです。つながっていないときは OpenCode のネットの無料の AI で動き、最初の返事の頭でお知らせします。
</details>

<details>
<summary><b>黒い画面（ターミナル）は必要ですか？</b></summary>

必須ではありません。チャットの入力欄から、ふつうの文で頼めます。CLIの導入・ログインは設定から行い、CLIを直接操作したい場合はターミナルを使えます。
</details>

<details>
<summary><b>前の会話の続きを書けますか？</b></summary>

書けます。左の一覧の「過去の会話」か「前のチャット」から会話を開くと、続きを書けます。前のチャットの会話が、新しいチャットの指示に自動で引き継がれることはありません。
</details>

<details>
<summary><b>RUNnerの承認もチャットでできますか？</b></summary>

できません。承認は「UNIHUB で開く」からRUNnerの画面で行ってください。UNICREWからできるのは、サイドバーの「RUNner」の画面での［止める］［追加の指示］と、「この仕事に入る」です。
</details>

<details>
<summary><b>不具合を見つけた・要望がある</b></summary>

[Issues](https://github.com/takayukiyukii-commits/unicrew/issues) へお願いします。
</details>

## ライセンス・法的事項

- 本アプリは **Apache License 2.0** に基づき提供されます（[LICENSE](./LICENSE)、[NOTICE](./NOTICE)）。
- 個人利用・商用利用ともに無料。改変・再配布も Apache-2.0 の範囲で自由です。
- 利用規約: [TERMS.md](./TERMS.md)
- プライバシーポリシー: [PRIVACY.md](./PRIVACY.md)（会話の内容・ファイルの中身・APIキーを自動では収集しません。当社へ届くもの・声の送り先・止め方をまとめています）

### 商標について

UNICREW は **Anthropic, PBC / OpenAI, Inc. / Google LLC / Alibaba / Moonshot AI / xAI / Anysphere, Inc. / Meta Platforms, Inc. / Block, Inc. / sst / Zed Industries / AWS Inc. / Ollama / GitHub, Inc. とは無関係の独立したクライアントアプリ**です。

- Claude / Anthropic は Anthropic, PBC の商標です。
- ChatGPT / Codex / GPT / Whisper は OpenAI, Inc. の商標です。
- Gemini / Antigravity は Google LLC の製品・商標です。
- Qwen は Alibaba Group の商標です。
- Kimi / Moonshot は Moonshot AI の商標です。
- Grok は xAI の製品です。
- Cursor は Anysphere, Inc. の製品です。
- Muse Code は Meta Platforms, Inc. の製品です。
- Ollama は Ollama の OSS プロジェクトです。
- GitHub は GitHub, Inc. の商標です。
- Goose は Block, Inc. の OSS プロジェクトです。
- OpenCode は sst の OSS プロジェクトです。
- Codex-ACP は Zed Industries, Inc. の OSS プロジェクトです。
- Kiro は AWS / kirodotdev の製品です。
- ACP（Agent Client Protocol）は Zed Industries, Inc. 主導のオープンプロトコルです。

UNICREW は各社のロゴ画像を使用していません（独自ロゴのみ使用）。

---

## 姉妹製品（ZUBOLAND の無料デスクトップアプリ）

| | 何をするもの | 行き先 |
|---|---|---|
| **KUZIRA** | マーケター特化のセカンドブラウザ。魚拓・タグ検知・競合ウォッチ | [製品ページ](https://zuboland.jp/products/kuzira) |
| **UNICREW** | （このリポジトリ）チャットとターミナルで仕事を進めるワークスペース | [製品ページ](https://zuboland.jp/products/unicrew) |
| **HONJIN** | 事業の今と動きを手元で見る作業台 | [Releases](https://github.com/zuboland/honjin/releases/latest) |

3つとも登録不要・無料で使えます。

## UNIシリーズ

AIから動かせるマーケティングの道具。UNICREW の「ファイル」→「UNI 製品 MCP 一括接続…」から
まとめて登録すると、UNICREW 上の AI にこれらの操作を任せられます。

[UNIHUB](https://hub.uni-core.jp) ／ [UNIPOST](https://post.uni-core.jp) ／ [UNISTEP](https://step.uni-core.jp) ／ [UNIREACH](https://reach.uni-core.jp) ／ [UNICORE](https://unilinks.uni-core.jp) ／ [UNIDESK](https://desk.uni-core.jp)

---

ZUBOLAND / uniLinks
