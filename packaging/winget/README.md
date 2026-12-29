# UNICREW を WinGet で配布する

## 公開前の確認

1. 製品の版とタグをそろえ、その版が対象にする OS（`.github/release-scope.json`。書いていない版は 3 OS）のリリースで配布物と署名を検査する。新規 PC にサインインを必須とする版は、次の順に進める。
   - UNIHUB を先に反映する。中継の一般受付は閉じたまま、`UNICREW_CONNECT_ENABLED` の `account` でサインインを受け付ける。すでに `live` の場合は既存の利用を止めず、同じ確認を行う。
   - 専用の検査環境で実際のサインインを 1 回通す。ブラウザでの登録またはログイン、8 桁の入力、照合番号の一致、PC 側での本人確定、再起動後の再認証、接続終了の `endSession` まで確認する。匿名ページが開くだけでは不可。未確認や失敗なら配布を止める。
   - 確認後に PC 版を配る。サインイン受付の 1 時間後と翌日に、失敗件数と影響を確認する。中継を開く前に、再ログイン後の許可保持と明示的な切断での取り消しを確かめる。
2. 公開の承認後に GitHub Releases の安定版を公開し、公開版の配布物の検査を通す。公式ダウンロードの `api/unicrew/dl.js` にある `STABLE_TAG` を同じタグへ変更して反映する。Windows だけの版では、macOS と Linux の転送先を前の版のまま残す。3 OS の転送先を実際に確認する。
3. WinGet の既存の登録を確認する。

```powershell
winget show --id ZUBOLAND.UNICREW --exact --source winget
```

[公開中の登録](https://github.com/microsoft/winget-pkgs/tree/master/manifests/z/ZUBOLAND/UNICREW) が基準になる。ここの `0.2.50/` は初回申請の記録。0.6.3 には以下の 2 種類がある。設定や言語により、表示される候補が変わる。

| インストーラー | 対象 | 申請時に確認する項目 |
|---|---|---|
| NSIS、英語、x64 | 利用者ごと | 公式ページと同じ EXE、製品コード `UNICREW` |
| WiX、日本語、x64 | PC 全体 | MSI の新しい製品コードを 2 か所に反映し、アップグレード用の番号の一致を確認 |

## 公開後に申請用ファイルを作る

公開したタグと同じソースのルートから実行する。Windows、PowerShell 7、Python 3.11 以降、PyYAML、WinGet が必要。出力先には未使用のフォルダーを指定する。

```powershell
python -X utf8 scripts/test_prepare_winget.py
$version = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
python -X utf8 scripts/prepare_winget.py $version "packaging/winget/$version"
```

生成器は公開済みの安定版とコードの版、アプリの自動更新先、更新一覧の URL と署名ファイルの対応、公式ダウンロードの 3 転送先を照合する。Windows の両ファイルを公開先から取得し、SHA-256、ファイルの版、MSI の登録情報を確認する。既存の英語・日本語の説明を引き継ぎ、前のリリースの説明を外し、新しい版へのリンクを入れる。最後に `winget validate` が通った 4 ファイルだけを出力する。

生成器はインストール、公開、申請を行わない。発行元の署名とアプリ内部は、別途 `verify_release_files.py` を使う出荷検査で確認する。公式ダウンロードが古い場合や、WinGet に同じ版または新しい版がある場合は生成を止める。

## 申請と反映確認

1. 同じ版の申請が既に審査中でないか確認し、新しい版の説明、対応 OS、使用条件と 4 ファイルを照合する。インストールを試していない場合は申請のチェックを付けない。
2. 申請の承認後、`microsoft/winget-pkgs` のフォークの `manifests/z/ZUBOLAND/UNICREW/<version>/` に 4 ファイルを置く。タイトルを `Update: ZUBOLAND.UNICREW to <version>` として PR を出し、検査と審査を追う。
3. 「申請済み」「審査中」「マージ済み」「配布元に反映済み」を区別する。マージ後に `winget show` で実際の版・URL・SHA-256 を確認し、公開中の登録で英語・日本語の両方を照合する。
4. 製品の公開と配布経路の反映を確認してから、製品ページの説明を更新する。利用できる機能、料金条件、OS の制約を公開版で確かめる。中継の受付が閉じている間は利用できる機能に含めない。

WinGet の経路でも警告が出ないとは保証できない。ブラウザから直接ダウンロードするときの警告は別途確認する。

---

## 初回申請時の記録（2026 年 8 月）

以下は当時の調査結果。初回のインストーラーは NSIS のみ。現在の配布対象と検査手順は上記を参照。

### なぜ winget なら警告が出ないのか（一次情報）

Microsoft Store を見送った理由（ブラウザ専用ポリシー＝Chromium 2メジャー以内）は、
**winget には存在しない**。winget のポリシーに browser / Chromium の語は1つも無い。
実際に Brave が GitHub Releases を InstallerUrl にして掲載されている。

警告が出ない理由は winget-cli のソースに書いてある（推測ではない）。

`src/AppInstallerCLICore/Workflows/DownloadFlow.cpp`

```cpp
// An initial MotW is always set to URLZONE_INTERNET at the time the file is downloaded.
// This function may change that to URLZONE_TRUSTED if appropriate
if (WI_IsFlagSet(context.GetFlags(), Execution::ContextFlag::InstallerTrusted))
{
    // We know the installer already went through multiple scans and we can trust it.
    Utility::ApplyMotwIfApplicable(installerPath, URLZONE_TRUSTED);
}
```

`src/AppInstallerRepositoryCore/SourceList.cpp` — 既定のコミュニティソースは

```cpp
details.TrustLevel = SourceTrustLevel::Trusted | SourceTrustLevel::StoreOrigin;
```

つまり **公式リポジトリ経由でハッシュが一致した場合に限り、Mark of the Web が
「インターネット」ではなく「信頼済みサイト」で付く**。だから SmartScreen の
「認識されないアプリ」が出ない。

🚨 これはドキュメント上の保証ではなく実装。Microsoft が変えたら変わる。
🚨 **Smart App Control は別物。** MotW に関係なく全実行ファイルの署名を見るので、
   同梱DLLの署名（`package.json` の `win.signExts`）は winget 経路でも必要。

### 検証の実態（2026-08-24 に確定した）

- **CLA は署名済み**（PR #423057 で `agree company="ZUBOLAND株式会社"`）。以後のPRでは不要
- 🚨 **Windows Sandbox は使えない。この開発機は Windows 11 Home で、Home は公式のサポート
  エディション一覧（Pro / Enterprise / Education）に入っていない。** 管理者権限の問題ではない
- そのかわり **winget-pkgs の検証パイプラインが無人インストールを実行する**。
  失敗すれば `Validation-Unattended-Failed` などのラベルが付く。
  KUZIRA の PR #423057 は `Azure-Pipeline-Passed` / `Validation-Completed` が付いた
  ＝Microsoft側の環境でインストールが通ったことが実証された
- したがって `winget install --manifest` のローカルテストは**こちらでは踏めない**。
  **チェックを付けず、その理由をPR本文に書く**のが正しい出し方

### 出したあとの見方

- 動きがあるとメールが来るが、**対応が要るのは `Needs-Author-Feedback` が付いたときだけ**
- `msftbot/requiresApproval/moderator` のコメントは「機械の検査は終わった。
  人間のボランティアの承認待ち」という状態通知であって、却下でも指摘でもない

### 変わらないこと

winget に載せても **サイトからの .exe 直ダウンロードの警告は消えない**。
消えるのは評判が貯まったときだけ。winget は「警告の出ない別の入口」であって
警告の解除ではない。

---

### UNICREW固有のメモ（KUZIRAとの違い）

- **Tauri なので「同梱DLLの署名漏れ」問題が構造的に無い。** ブラウザエンジンを同梱せず
  OSのWebView2を使うため、署名対象はアプリ本体exe / NSIS / MSI の3つだけ。
  Electron（KUZIRA）は Chromium のDLLを同梱するので `win.signExts` が要る。ここが違う
- **ライセンスが Apache-2.0**（KUZIRAは Proprietary）。manifest の `License` も違う
- インストーラは **Tauri v2 の NSIS**（`installMode: currentUser` → `Scope: user`）
- `ProductCode` は **`UNICREW`**（製品名そのもの）。根拠＝`tauri-v2.11.1` の `installer.nsi` の
  `UNINSTKEY` 定義が `...CurrentVersion\Uninstall\${PRODUCTNAME}` になっている。
  🚨 GUIDではない。KUZIRA（electron-builder）はGUIDなので、同じつもりで書かない
- **silent（`/S`）ではアプリが起動しない**（同テンプレートの `.onInstSuccess` は
  `/R` が渡されたときだけ起動する）。winget は `/R` を渡さないので問題ない
- 0.2.50 では NSIS のみを登録した。その後の 0.6.3 には日本語 MSI も含まれる。
