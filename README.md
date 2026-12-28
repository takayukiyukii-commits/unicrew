# UNICREW

> AI を動かすことに特化した、マルチ AI デスクトップ。
> サブスクでも、ローカルでも、複数 AI を同時に動かせるランチャー。

アプリ本体は個人・商用ともに無料です。Apache-2.0 ライセンス（[LICENSE](./LICENSE)）。利用する AI、音声、外部サービスには別途契約や料金が必要な場合があります。

## 何ができる？

UNICREW は、AI に仕事を頼む **チャット**（起動時の画面）と、CLI を直接操作する **ターミナル** を備えたデスクトップアプリです。v0.9.3 までのチャット（前のチャット）は 0.10.2 で外しました。保存した会話は、左の一覧の「過去の会話」で読めます。

**チャット**

- **プロジェクトごとの会話** — 名前を付けてプロジェクトを作り、その中で会話を始めます。名前だけで作ると、作業フォルダも `UNICREW` フォルダの中に用意します。一覧からは、絞り込み・名前の変更・場所の変更・一覧から外す（会話のある物は、あとで戻せます）ができます
- **頼み方** — 定額で使う Claude と Codex には、画像（PNG・JPEG）と文字のファイルを、入力欄に貼るか落とすだけで渡せます（PDF・Excel・Word は渡せません）。空の入力欄で ↑ を押すと、前に頼んだ文をもう一度出せます。作業中は、何をしているかとかかった時間が出ます。途中で止めても、そのとき書いていた文と、した作業の記録が残ります
- **会話を探して移る** — `Ctrl+K`（Mac は `Cmd+K`）で最近の会話を開けます。左の検索では、ほかの会話の本文も探せます。AI の作業が止まる移り方をするときは、先に確かめます
- **AI に仕事を分ける**　取りまとめ役の AI（画面では「Orchestrator(Claude)」のように、AI の名前を括弧に入れて表示します）から担当に渡すほか、担当に直接頼めます。別の仕事が長引いても、先に終わった担当の報告から確認できます。委任した仕事の状態、停止、失敗後の再開も扱えます
- **別々の案を比較する**　Claude や Codex の担当を選び、同じ依頼を別々の作業フォルダで実行します。返事と使用量を見比べ、選んだ返事を元の下書きに引用できます。元のファイルに採用する変更は、別に確認します
- **続きから始める**　作業を続けたまま別の会話に移れるようになりました。作業場所や権限を変える場合は、止める必要があるかを先に確認します。アプリを閉じて中断した依頼は、次に開いてから実行結果を確認し、必要な分を再開してください
- **確認と納品** — 確認カードから「OKを出す」「差し戻す」を選び、できた物をその場で開けます。返事の中の、下線の付いたファイル名を押しても開け、コードは「コピー」ボタンで写せます。コード・Markdown・PDF・表・ノートブックなどを見る画面もあります
- **やり直しと会話の分岐** — 指示の直前まで、会話とファイルを戻せます。途中の返事から会話を分けることもできます
- **変更の確認・Git・GitHub**　変更箇所を選んで確認、保存、コミット、取得や送信ができます。取得と送信には Git の接続設定を使います。GitHub のプルリクエストの作成とレビュー、課題の管理、取り込みには公式の `gh` を使います。送信前に宛先とアカウントを確認してください
- **自動で進める度合い**　初期設定は「毎回聞く」です。許可を求められたときは、対象を見て1回だけ許可するか、断るかを選べます。断って別の指示を出せる接続もあります。CLI の版、接続先や設定により、読み取りや一部の操作に確認が出ない場合があります。「ほぼ全自動」「完全自動」を選ぶと、確認なしで進む操作が増えます。「完全自動」でも選択式の質問と、本人の許可が必要な操作は返事を待ちます
- **計画と目標**　計画を先に頼んだり、達成したいことと使用量の上限を決めたりできます。上限は報告を受けてから次の依頼を止める仕組みで、実行中の分が超える場合があります。最後に AI が示す結果は、できた物と照らし合わせてください
- **予定と手順**　1回限りの予定、曜日ごとの仕事、順に進める仕事を作れます。手順や送り先を確認しておけば、別の会話を開いている間にも実行できます。事前に決めた外部サービスから、開始の合図を受け取ることもできます
- **相談の受け箱** — 貼り付けた相談に対する返事の下書きを依頼できます。送信は利用者が行います

**過去の会話**（左の一覧の「過去の会話」で開きます）

- 前のチャットで保存した会話を読めます。続きは書けません。続きを頼むときは「チャット」で新しい会話を始めます
- 確認してから1件ずつ削除できます

**ターミナルと RUNner**

- **ターミナル** — 1ページ6分割×4ページで CLI を操作します。選択した文字は「AI に渡す」でチャットに送れます。ペインで開けるAI＝Claude / Codex / Gemini CLI / Grok CLI / OpenCode / Qwen Code / Kimi CLI / Goose / Antigravity CLI / Muse Code（Windows では Muse Code (Windows) と Muse Code (WSL) から選択）/ Pi / fx（Windows は WSL）/ Cursor Agent（Windows を除く）。ペインの見出しの AI の名前を押すと、そのペインの中で別の AI に切り替えられます（同じ場所で開き直し、いまの会話は終わります。作業フォルダはそのペインで最後に分かっているフォルダを使い（シェル統合を入れていないと cd の移動は追えません）、無くなっていればいつもの作業フォルダで開きます。ターミナルで開く OpenCode は、OpenCode 自身の設定のまま動きます）
- **RUNner連動** — このPCにあるRUNnerの記録を読み、仕事の進み具合をサイドバーの「RUNner」に流します。そこから［止める］と［追加の指示］を出せます。仕事が終わったあとは「この仕事に入る」で、同じAIとの会話の続きをターミナルで開けます。［承認依頼を確認］を押すと、アプリ内にご本人専用のRUNner画面が開きます。
- **新しい PC のサインイン**　PC 名を確認してブラウザで UNIHUB にサインインします。初めての方は同じ画面から登録できます。PC に出た 8 桁の番号を 5 分以内に入力し、照合番号とアカウントを確認して PC 側で確定します。番号を発行できたときの PC 名は次回もこの PC に表示します。サインインだけで会話の共有は始まりません。
- 一度サインインすると、同じ OS ユーザーでは、アプリや PC を再起動しても番号の入力は不要です。ブラウザのログアウトとは別に、共用の PC では、左上のメニューの［自分の端末をつなぐ］を開き、［サインアウト］を押してください。UNIHUB での解除、パスワードの変更、1 年間の未使用で、サインインは終了します。20 台を超えたときも、長く使っていない PC から順に終了します。オフラインでも手元の作業は続けられます。解除は次に UNIHUB につながったときに反映されます。
- OS の保管庫が使えない場合や古い UNIHUB では、アプリの終了または最長 12 時間で再サインインが必要です。この場合、接続を最後に確認してから 12 分を過ぎたら、通信を復旧して再試行してください。確認中は、担当の報告や操作の返答を保留します。再開時に宛先や仕事が変わっていれば送りません。アプリを終了すると保留中の返答は失われます。サインアウトしても PC の会話や設定は残ります。OS の同じユーザーでは保存先を共有します。
- 更新前の会話ファイルや画面の保存領域が確認できる場合、今までどおり PC の機能をサインインなしで使えます。新しい OS ユーザーで起動したときや保存先が見つからないときは、初めての利用として扱う場合があります。
- **スマホから会話を使う（0.13.0 から）**　PC で開いている1つの会話をスマホで読み、続きを頼めます。無料で共有できる PC は3台までです（RUNner を有料で使っている人は20台まで）。使わなくなった PC は、スマホの一覧の［詳しい設定］から外せます。0.12.4 までの版ではつながりません。［アップデートを確認］から新しい版にしてください。
  1. PC の会話の見出しでスマホの印を押します。［この会話をスマホで使う］を押し、会話の名前と見せる内容を確認します。接続用プログラムの取得や中継の設定は不要です。
  2. スマホで QR を読み、同じアカウントで UNIHUB にサインインします。初めてのスマホでは、顔や指紋などのパスキーで本人を確認します。パスキーが無ければ、その場で登録できます。続けて、PC のカードの一番上で操作の範囲を確かめ、両方の画面の6桁の番号が同じなら［許可］を1回押します。操作を許可した端末では、依頼を送ったり確認に答えたりできます。
  3. PC の電源を入れ、UNICREW を開いておきます。窓を隠しても共有は続きます。スリープ中は使えません。共有中のスリープ防止は対応する PC で変更できます。［共有を止める］、会話・担当・権限の変更、サインアウト、アプリの終了で共有は終わります。再起動後は改めて共有してください。
  - 許可したスマホはカードで接続状態を確認でき、1台ずつ許可を取り消せます。QR をもう一度見るには［別のスマホを追加］を押します。受付が止まっているときは、再開をお待ちください。
  - 会話の中継には暗号文を使います。スマホでは UNIHUB が配る画面のプログラムが内容を復号します。接続時に記録する情報は [プライバシーの説明](./PRIVACY.md) にあります。
  - ［詳しい設定］で、見せるファイルや端末出力、Tailscale を選べます。接続用プログラムを取得して直接つなぐ選択肢は、UNIHUB がこの方法を提供している場合だけ表示します。別の PC への引き継ぎやゲストへの招待には、対応する接続方法と組織の許可が必要です。
- **報告を見せる（準備中）**　招待した相手に、選んだ報告と受け入れたコメントを見せる機能です。スマホの中継とは別のつなぎ方を使います。UNIHUB がその方法を用意するまで、画面には出ません。招待された人は会話全体を読んだり、PC や AI を操作したりできません

**仕事用ブラウザー（Windows）**

- **サイトを点検する**　アプリ内で HTTPS のページを開き、「ログイン・点検」から使います。KUZIRA は不要です。ログイン前の公開ページを同じサイト内で最大10件点検し、大見出しの数や表示できない画像の件数などを比べられます。前回との比較は同じ仕事・区画・ページに限ります。別に選んだ公開サイトとも比較できます。定期点検は画面を開いている間に1日または7日おきで最大3回です
- **保存した点検結果を確認する**　設定の「ブラウザーと表示の幅」→「サイト点検の履歴」→「履歴を見る」で、以前の仕事や再起動前の分を含め、端末に残っている履歴を確認できます。1件ずつ、またはすべてを選び、内容を確認してから消せます。履歴からページを開いたり、別の仕事に結果を引き継いだりはしません。v0.12.0 ではこの一覧がなく、再起動前の記録は端末に残っていても画面で確認・削除できません
- **仕事ごとにタブを分ける**　本人が使うページと AI が扱うページを分け、仕事が終わると AI の操作を停止します。ログインは本人が専用画面で行います。別途導入した 1Password CLI も選べます。ログイン後の AI の操作は、本人がその都度確認した同じサイト内の移動と表示設定に限ります。詳しくは[使い方と制約](./lib/browser-workspace/README.md)をご覧ください
- **数字を見ながら改善案を作る**　確認済みの集計を手入力できます。GA4 と Google 広告では、設定済みの[Google 公式ツールを使った集計](./lib/marketing-research/README.md)も試せます。確認した対象を1回だけ読みます。Meta 広告は手入力のみです。下書きから自動で投稿や出稿をする機能はありません

GA4 は `pipx install analytics-mcp`、Google 広告は `pipx install google-ads-mcp` で事前に導入します。`pipx run` の一時実行だけでは使えません。Google の既定の認証（ADC）に再度ログインすると以前の設定を上書きします。両方を使う場合は、[必要な権限をまとめて指定する手順と利用枠の設定](./lib/marketing-research/README.md)を先に確認してください。

**どの画面でも**

- **15 プロバイダ対応**　Claude / Codex / Gemini / Antigravity / Goose / OpenCode / Codex-ACP / Kiro / Qwen / Kimi / Grok / Cursor / Pi / Muse Code / fx。使えるモデルや推論の強さは接続先で決まります。Windows で Cursor の会話や fx を使う場合は WSL が必要です
- **契約や作業ごとの選択**　Claude と Codex では、CLI の設定フォルダを登録して担当ごとに契約を選べます。Antigravity は Google の個人アカウントで使えます。Gemini API や Google Cloud を選ぶ場合は、料金と送り先を確認してください
- **押して話す**　Windows で右 Alt を短く押すと OS の音声入力が開きます。押しながら話す場合は、この PC で文字にする、RUNner を使う、外部のサービスで文字にする方法を選べます。外へ送る録音や読み上げる文は事前に確認します。声の送り先は [プライバシーポリシー](./PRIVACY.md) で確認できます
- **道具と画面**　必要な種類だけを設定で有効にできます。AI に道具を追加する、別のアプリからこの PC の会話につなぐ、ページや画面の一部を下書きに入れるといった使い方ができます。自分の作業フォルダ以外に情報が渡る場合は、共有先と範囲をよく確認してください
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
| **完全無料（Free モード）** | Ollama + OpenCode（Windows はアプリ内のボタンで自動セットアップ。macOS と Linux は、先に [Ollama](https://ollama.com/download) を手動で入れます） | 0 円 |
| **サブスク経路** | Claude Pro / Max / ChatGPT Plus / Pro 等の既存契約 | 既存契約のみ |
| **BYOK 経路** | 各プロバイダの API キー（OpenAI / Alibaba Cloud 等） | 従量課金 |

利用するCLIの認証・契約に合わせて設定し、会話ごとに使うAIを選べます。

## CLI と外部サービスの使い分け

UNICREW は公式CLI・OSSエージェントを subprocess として起動します。
Claude の会話は Anthropic の Agent SDK で、あなたが入れた Claude の CLI を起動して動かします（設定でターミナルと同じ CLI の形に切り替えられます）。そのほかの商用SDK（`codex-sdk` 等）は使いません。どの経路でも OAuth トークンの読み取り・保管・中継はせず、ログインは各CLIの機能を使います。

各サービスの利用条件は提供元の規約に従います。[Claude Codeの認証・利用条件](https://code.claude.com/docs/en/legal-and-compliance)と[Anthropic Consumer Terms](https://www.anthropic.com/legal/consumer-terms)を参照してください。

Goose / OpenCode / Codex-ACP / Kiro / Qwen / Kimi / Grok / Antigravity / fx には ACP を使います。Gemini と Cursor の「毎回聞く」でも ACP を使います。Codex には確認や途中の指示に対応する app-server、Pi と Muse Code にはそれぞれの CLI の通信方式を使います。

利用者が別途選ぶ API による短文の作成と音声処理は、送る内容を確認した後に、指定した提供者へ直接接続します。

詳細は [DESIGN.md](./DESIGN.md) と [AGENTS.md](./AGENTS.md) を参照。

## アーキテクチャ

```text
Tauri + Next.js / React
  ├─ チャット → 進行役 → AIごとのセッション
  │                          ├─ Agent SDK のつなぎ役 または JSON出力: Claude
  │                          ├─ app-server または exec: Codex
  │                          ├─ ACP または JSON出力: Gemini / Cursor
  │                          ├─ ACP: Goose / OpenCode / Codex-ACP / Kiro / Qwen / Kimi / Grok / Antigravity / fx
  │                          └─ RPC / MSP: Pi / Muse Code
  ├─ ターミナル（1ページ6分割×4） → CLIを直接操作 → チャットの一覧に状態を表示
  ├─ RUNnerのローカル記録 → サイドバーの「RUNner」で仕事の進み具合を流す（止める・追加の指示はランナーの受け箱にファイルで置く）
  └─ 保存した会話（threads/） → 過去の会話（読むだけ）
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
│   ├── page.tsx                  # チャット・過去の会話・RUNner・ターミナルの切替
│   ├── editor/                   # 別ウィンドウのエディタ
│   └── preview/                  # 成果物プレビュー
├── components/
│   ├── office/                   # チャット（会話の一覧・会話・変更の確認・GitHub）
│   ├── PastConversation.tsx      # 過去の会話（読むだけ）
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
│   ├── storage.ts                # 過去の会話・設定の保存
│   ├── routines.ts               # 定期の仕事
│   ├── types.ts
│   └── tauri.ts
├── src-tauri/
│   ├── src/
│   │   ├── lib.rs
│   │   ├── thread_store.rs       # 過去の会話のファイル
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
3. 会話の入力欄に、頼みたい仕事を書きます。最初は取りまとめ役（Orchestrator）が受け取り、必要なら担当に分けます。担当の名前を押すと、その AI とのやり取りを確認でき、そこで直接依頼することもできます
4. 確認カードが届いたら中身を見て「OKを出す」か、理由を書いて「差し戻す」を選びます
5. できた物を開いて確かめます。ターミナルで直接CLIを操作することもできます

新しい会話は、取りまとめ役の AI 1つから始まります。「AI を追加」で担当を増やせます。AI ごとに、モデルと仕事のやり方を決められます。

## ターミナル・RUNnerとの連動

ターミナルで Claude を動かすと、その作業（作業中・許可待ち・終わった）が、チャットの一覧の「ターミナルと RUNner の作業」の欄に出ます（ほかの AI のターミナルは、いまは出ません）。ターミナルの許可にはターミナル側で答えます。

RUNner連動は、このPCにあるRUNnerの作業記録を読みます。作業中・返事待ちの仕事があると「UNIHUB で開く」入口が出ます。

- **RUNner の画面**：RUNnerが仕事を始めると、サイドバーの「RUNner」の一覧に足され、AIが何をしているかが流れます（ターミナルには開きません。AIに直接打ち込む画面ではありません）。まだ見ていない仕事は、サイドバーに数が出ます。
  - ［止める］はこのPCですぐに効きます。
  - ［追加の指示］はRUNnerに届き、AIが次にRUNnerの道具を使うときに受け取ります（すぐ割り込むわけではありません）。このPCを「このパソコンをつなぐ」でつないでいて、頼んだ人の鍵のときだけ受け付けます。
  - 送った指示がAIに渡ったかどうかは、RUNner の画面に出ます。
- **この仕事に入る**：仕事が終わったか返事待ちのとき、その仕事の作業フォルダで、AIとの会話の続きをターミナルに開きます（Claude と Codex で動いた仕事）。
- **UNICREWで終えた仕事をRUNnerに残せます**：「この仕事に入る」で仕上げた仕事は、AIが終わりのメモを作業フォルダに書くと、そのゴールをRUNnerで終了にします。チャットで始めて終えた仕事は、「設定 → プライバシーと合言葉 →「チャットで終えた仕事を RUNner に残す」」をオンにしたときだけ、RUNnerに済んだ仕事として書き込みます（はじめはオフ。AI への「相談」は書き込みません）。どちらも、このPCのランナーを通して送ります。**ランナー 0.8.5 以降が必要です**（それより前のランナーや、RUNner につないでいない PC では何も書き込みません）。「この仕事に入る」の後に RUNner が同じ仕事の依頼を始めたら、その仕事のメモは送りません。
- **承認依頼を確認**　サイドバーの［RUNner］から開きます。仕事が0件でも使えます。専用の窓でUNIHUBにサインインし、組織の設定で追加の本人確認を求められたら、画面に従ってください。窓を閉じた後は再ログインが必要です。Google・Apple・GitHubやメールのリンクでログインする方は、［ブラウザで承認依頼に回答］を押し、そのブラウザで回答してください。ログインは専用の窓に引き継がれません。
  - 支払いや削除は個別に確認。1件ずつ回答します。同じアカウントで同じ依頼を開いているときは、アプリとブラウザのどちらで回答しても、もう一方の一覧が更新された時点で、その段階の承認ボタンが消えます。
  - 仕事に残るのは依頼時の文面です。回答後も残ります。通信の途中で画面が閉じた場合や接続が切れて回答が届いたか分からない場合は、もう一度［承認依頼を確認］を開き、一覧で状況を確かめてください。

予定は、1回だけ・毎日・平日・曜日指定・何時間ごと（1〜24時間）を選べます。送り先は選択中の会話か、予定ごとに固定した会話です。アプリが動いている間に、分の切り替わりや復帰時に確認します。時刻を決める型は、その日まだ実行していなければ指定時刻を過ぎてからでも1回だけ届けます。何時間ごとは、最後に届けた時刻（初回は作った時刻）から数えます。準備ができないときは実行済みにしません。送り先の担当や権限を変えた場合は、もう一度内容を確認してください。

## トラブルシューティング

- **Rust ビルド時の link.exe エラー** → Visual Studio Build Tools (C++ workload) が必要
- **「next dev server is already running」** → すでに開いた開発画面を使えます。Windows では `Get-NetTCPConnection -LocalPort 1420` で使用状況を確認できます。別のアプリが使っている場合は、空くまでお待ちください。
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

- **チャットの会話とプロジェクト**：WebViewのlocalStorage（`unicrew.projects.v1` / `unicrew.projects.active.v1` / `unicrew.projects.run.v1.<会話ID>`）。プロジェクトの名前と場所は `unicrew.project.preferences.v1.projects`。AI ごとの会話は100行まで（1行4,000字まで。超えた分は切る）残します。書きかけの返事と、許可の札に出した道具の引数、作業中の吹き出しは保存しません
- **前の版の「AIオフィス」の会社**：localStorage（`unicrew.offices.v1` / `unicrew.office.run.v1.<会社ID>`）。チャットの会話として引き継ぎます。元の記録は、起動時に鍵を伏せる分（自動で通した記録と知らせにある鍵らしい文字を伏せ、許可の札の本文と吹き出しを空にする）のほかは書き換えません（0.10.2 で「AIオフィスの記録」の画面は外しました。いまの会話へ全部写った前の版の記録は、起動時に消します。写ったと確かめられない記録は残します）。その会話を削除したときは、元の記録も消えます。前の版に戻して進めた分は、次に新しい版で開いたとき「（前の版で進めた分）」という別の会話で足します（取り込んだ控え＝`unicrew.projects.imported.v1`）
- **過去の会話（前のチャットの会話）**：上記アプリ専用フォルダの `threads/<id>.json` に保存しています。旧localStorageの `unicrew.threads.v2` は起動時にこのフォルダへ移し、全部移せて控え（`threads-backup/`）も取れたあとで元を消します。削除は確認した会話だけです。控えにあるのは移した時点の内容で、削除した会話の本文も控えには残ります。控えまで消すときは、アプリを閉じてから `threads-backup/` を削除してください
- **アプリ設定・定期の仕事・表示言語**：localStorage（`unicrew.settings.v2` / `unicrew.routines.guarded.v1`（一度だけの予定と、実行前に担当の権限や接続先を確かめる予定。0.10.0に戻した間は動きません） / `unicrew.routines.v2`（前の版用に、毎日の予定だけを `unicrew.routines.v1` にも書き、その控えを `unicrew.routines.v1.copy` に残します） / `unicrew.locale`）
- **知らせの記録**：localStorage（`unicrew.hintsSeen`＝一度だけのヒントを見たか / `unicrew.sendCount`＝AI に送った回数 / `unicrew.starPrompt.done`＝GitHub のスターのお願いを押したか閉じたか）。どれも外へは送りません
- **作業中にアプリが止まったかの記録**：localStorage の `unicrew.running.<起動ごとのID>`（30秒ごとに書き直し、ふつうに閉じると消えます）と、上記アプリ専用フォルダの `clean_exits/`（ふつうに閉じた起動の ID。新しい50件だけ残します）
- **AI の通信の記録**：上記アプリ専用フォルダの `ai-traffic/`（14日分）
- **作業用の別フォルダ・取り込み用のパッチ**：上記アプリ専用フォルダの `worktrees/`・`patches/`。巻き戻し用の記録は、対象のリポジトリの中（`refs/unicrew/checkpoints/`）に残ります。会話を消しても、どれも残ります
- **道具の画面**（Windows）：`%LOCALAPPDATA%\jp.unilinks.unicrew\mcp-apps\`。MCP の道具が返した画面・渡した内容・結果を、新しい100件・合計200MBまで残します。会話を消すと一緒に消えます（分けた会話でも使っている画面は、その会話も消したときに消えます）
- **自分で作った画面の写し**（Windows）：`%LOCALAPPDATA%\jp.unilinks.unicrew\custom-screen\`。設定の「自分で作った画面」で選んだときだけ作り、「使うのをやめる」で消えます（その画面で開いている間は、次に開いたときに消えます）
- **画面の好みや下書きなど、そのほかの控え**：localStorage の `unicrew.` で始まる項目（一覧の並び・送る前の下書き・見送った更新の版など）。外へは送りません
- **端末内の文字起こしのモデル**：Windows は `%LOCALAPPDATA%\jp.unilinks.unicrew\whisper`（macOS・Linux はキャッシュ用のフォルダの同じ名前の場所）
- **成果物**：会話で選んだ作業フォルダ。会話を削除しても作業フォルダのファイルは削除しません
- **API キーと 1Password への参照**　OS の資格情報の保管庫。AI のログインは各 CLI が管理し、UNICREW はその認証トークンを読みません
- **仕事用ブラウザのログイン（Windows）**　接続名・サイト・ログインパス・分類・仕事と接続の識別子・方式・解除の状態を `%LOCALAPPDATA%\jp.unilinks.unicrew\browser-auth\connections-v1.json` に保存します。Cookie などのサイトデータは接続別の専用フォルダに残る場合があります。設定の「ブラウザのログイン」で接続を解除し、「保存データを削除」を選ぶと、この端末の接続記録と専用フォルダを削除できます。
- **仕事で使える時間**　本人が要求から5分以内にログインを確認すると、最長15分間、その仕事で接続を使えます。タブの切り替えや停止でも利用は終了します。セッション Cookie は利用終了後に失われる場合があります。サイトが保存する有効期限付き Cookie などは残る場合があります。
- **複数の契約の設定**　アプリのローカルデータにある `cli-profiles.json`。接続の名前、設定フォルダや起動方法などが入ります
- **保存を選んだターミナルの表示**　この PC のアプリの保存領域（IndexedDB）。再表示した内容はコマンドとして実行しません
- **CLIの認証・セッション履歴**：各CLIが管理します。チャットは再開に使うCLIセッションIDを記録します

- AI との会話は、あなたが選んだプロバイダ（Claude / Codex / ローカルの Ollama など）へ直接送られます。会話が自動で当社に届くことはありません
- UNICREW の会話で OpenCode を使うと、このPCの Ollama にあるモデル（Free モードで入れた qwen2.5-coder:7b を優先）につなぎます。OpenCode の設定で自分でモデルを選んでいる場合は、その設定に従います。Ollama が動いていないときは OpenCode のネットの無料の AI で動きます（会話は PC の外へ送られます）。送る前に、送ってよいかを確認します。許可したあとは、次にこの PC の AI で動くまで、もう一度は聞きません
- 当社へ届く情報には、停止できる匿名の起動情報、ご自身で送るアンケートや不具合の報告、RUNner につないだ仕事の記録、端末をつなぐときの登録・接続情報があります。共有を始める前に [送り先と停止方法](./PRIVACY.md) を確認してください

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

UNICREW は AI に依頼して作業を進めるためのアプリです。
チャットでの仕事の分担と進行、ターミナルでのCLI操作を中心に使います。中身の確認や小さな直しはアプリ内の窓でもできますが、本格的な編集には外部のエディタをお使いください。
</details>

<details>
<summary><b>会社のコードを触らせても大丈夫ですか？</b></summary>

選んだ AI や外部の道具には、依頼、添付、読み取ったファイルなどが渡ります。勤務先の規則と各提供者の契約を確認してください。
PC の中で完結させたいときは、OpenCode がこの PC の Ollama に接続していることを確認し、外部の道具や共有を無効にしてください。接続先にネット上の AI が表示された場合は、外に出せない内容を送らないでください。
</details>

<details>
<summary><b>黒い画面（ターミナル）は必要ですか？</b></summary>

必須ではありません。チャットの入力欄から、ふつうの文で頼めます。CLIの導入・ログインは設定から行い、CLIを直接操作したい場合はターミナルを使えます。
</details>

<details>
<summary><b>前の会話の続きを書けますか？</b></summary>

今のチャットの会話は、左の一覧から開けば続きを頼めます。v0.9.3 までのチャット（前のチャット）の会話は、続きを書けません。左の一覧の「過去の会話」で読むことはできます。続きを頼むときは「チャット」で新しい会話を始めてください。前のチャットの会話が、新しいチャットの指示に自動で引き継がれることはありません。
</details>

<details>
<summary><b>RUNnerの承認もチャットでできますか？</b></summary>

できません。ご本人が［RUNner］の［承認依頼を確認］から回答するか、普段のブラウザでRUNnerを開いてください。
</details>

<details>
<summary><b>不具合を見つけた・要望がある</b></summary>

[Issues](https://github.com/takayukiyukii-commits/unicrew/issues) へお願いします。
</details>

## ライセンス・法的事項

- 本アプリは **Apache License 2.0** に基づき提供されます（[LICENSE](./LICENSE)、[NOTICE](./NOTICE)）。
- 個人利用・商用利用ともに無料。改変・再配布も Apache-2.0 の範囲で自由です。
- [brand-marks/](./brand-marks/) の画像（各社のロゴ）は Apache-2.0 の対象外です。各社の著作物・商標で、出典と利用条件は [brand-marks/sources.json](./brand-marks/sources.json) に控えています。
- 利用規約: [TERMS.md](./TERMS.md)
- プライバシーポリシー: [PRIVACY.md](./PRIVACY.md)（会話の内容・ファイルの中身・APIキーを自動では収集しません。当社へ届くもの・声の送り先・止め方をまとめています）

### 商標について

UNICREW は **Anthropic, PBC / OpenAI, Inc. / Google LLC / Alibaba / Moonshot AI / xAI / Anysphere, Inc. / Meta Platforms, Inc. / Block, Inc. / sst / Zed Industries / AWS Inc. / Earendil / Ollama / GitHub, Inc. とは無関係の独立したクライアントアプリ**です。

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
- Pi は Earendil の製品です。
- ACP（Agent Client Protocol）は Zed Industries, Inc. 主導のオープンプロトコルです。

モデル選択の一覧では、各社が公開しているロゴの原本を、どの製品かを示す目的でそのまま表示しています（Claude / OpenAI / Gemini CLI / Antigravity / Cursor / OpenCode / Pi / Goose / Qwen Code / Kimi / Kiro）。これらのロゴは各社の商標・著作物で、表示は各社との提携・後援・公認を意味しません。出典・利用条件・許可の状態は [brand-marks/sources.json](./brand-marks/sources.json) に控えています。それ以外の画面では各社のロゴ画像を使用していません。

---

## 姉妹製品（ZUBOLAND の無料デスクトップアプリ）

| | 何をするもの | 行き先 |
|---|---|---|
| **KUZIRA** | マーケター特化のセカンドブラウザ。魚拓・タグ検知・競合ウォッチ | [製品ページ](https://zuboland.jp/products/kuzira) |
| **UNICREW** | （このリポジトリ）チャットとターミナルで仕事を進めるワークスペース | [製品ページ](https://zuboland.jp/products/unicrew) |
| **HONJIN** | 事業の今と動きを手元で見る作業台 | [Releases](https://github.com/zuboland/honjin/releases/latest) |

3製品ともアプリ本体は無料です。UNICREW を新しく使い始める場合は UNIHUB にサインインしてください。お持ちのアカウントをそのまま使えます。更新前の利用を確認できた PC では、手元の機能を引き続きサインインなしで使えます。

## UNIシリーズ

AIから動かせるマーケティングの道具。UNICREW の「ファイル」→「UNI 製品 MCP 一括接続…」から
まとめて登録すると、UNICREW 上の AI にこれらの操作を任せられます。

[UNIHUB](https://hub.uni-core.jp) ／ [UNIPOST](https://post.uni-core.jp) ／ [UNISTEP](https://step.uni-core.jp) ／ [UNIREACH](https://reach.uni-core.jp) ／ [UNICORE](https://unilinks.uni-core.jp) ／ [UNIDESK](https://desk.uni-core.jp)

---

ZUBOLAND / uniLinks
