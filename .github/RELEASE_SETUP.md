# Release ワークフロー セットアップ

`tag v*` を push すると、Windows / macOS (universal) / Linux の3プラットフォーム向けに自動ビルドして GitHub Release のドラフトを作る、というフロー。Windows だけの版も出せます（下の「Windows だけの版」）。

## 必要な GitHub Secrets

Repository → Settings → Secrets and variables → Actions → New repository secret から登録:

| シークレット名 | 内容 | 取得方法 |
|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | minisign 秘密鍵の本文 | 配布担当の管理先から、値を画面やログに出さずに登録 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 上記鍵のパスフレーズ | 同じく配布担当の管理先から登録 |

> 秘密鍵を紛失すると、配布済みの UNICREW の自動アップデートが永久に止まります。
> リリースの前に、鍵の控えが別の場所にもあることを確認してください。

Windows のコード署名は `AZURE_TENANT_ID`・`AZURE_CLIENT_ID`・`AZURE_CLIENT_SECRET` を使います（`.github/workflows/release.yml`）。

## リリースする手順

1. 版を上げる（正本は `package.json`）:
   ```
   - package.json: "version"
   - package-lock.json: 先頭の2か所（npm install --ignore-scripts --no-audit --no-fund で同期）
   - src-tauri/Cargo.toml: version
   - src-tauri/Cargo.lock: name = "unicrew" の version（cargo check で同期）
   - src-tauri/tauri.conf.json: "version"
   - lib/whatsnew.ts: UNICREW_VERSION_FALLBACK
   - public/whatsnew/<version>.md 新規作成（リリースノート）
   ```
   `next.config.ts` は `package.json` を読むので直しません。

2. 検査が ERROR 0 であることを確かめる:
   ```bash
   python3 scripts/verify_version_sync.py
   python3 scripts/verify_public_repo.py
   python3 scripts/test_release_files.py
   ```
   main に push すると `check` が、画面側の検査に加えて Windows・macOS・Linux の Rust のコンパイルも確かめます。

3. 対象を確定し、承認したコミットを main に送る。自分が変えたファイルだけを足します。
   ```bash
   git add <変えたファイル>
   git commit -m "vX.Y.Z: <要約>"
   git push origin main
   ```

   3 OS の検査結果、公開中の README と実装・使える機能の一致、配布中の旧版の入手先、戻す手順を確かめます。その後、同じコミットに注釈付きタグを作ります。

   ```bash
   python3 scripts/verify_version_sync.py --tag vX.Y.Z
   git tag vX.Y.Z <確認したコミット> -m "UNICREW vX.Y.Z"
   git push origin vX.Y.Z
   ```

   タグの版・対象が一致しない場合、同じタグで公開済みの場合、下書きの重複や別のコミットが見つかった場合は停止します。下書きの末尾にある対象の印は残してください。

4. GitHub Actions の終了を待つ。OS ごとに順番に作ります。

5. `verify` が下書きから配布物を取得し直し、更新先、署名、Windows の発行元と時刻を調べます。3 OS の版は14点・更新先11件・署名6件、Windows だけの版は5点・更新先3件・署名2件で、多くても少なくても止まります。Windows で `python -X utf8 scripts/verify_release_files.py <下書きのID> <新しいフォルダ>` を実行し、対象コミット、検査結果と実機での起動・更新、公開する案内を再確認してから公開してください。確認できない項目がある場合は下書きで止めます。

6. 公開後は同じ検査に `--published` を付けて別の新しいフォルダで実行し、一般に届く最新版を確かめます。既存の利用者には、次回起動時などに更新を案内します。インストールするかは本人が選びます。
   - 🚨 ただし更新の確認は画面の JS が動いてから走る。**JS が動かない版を入れている利用者には自動更新が届かない**（2026-10-13：古い Safari の Mac で v0.6.2 以前がこの状態だった）。そういう修正を出すときは、リリース本文に「dmg から入れ直してください」と書く

## Windows だけの版

急ぎの直しを Windows だけに出すときは、版を上げるコミットで `.github/release-scope.json` に、その版と、Mac・Linux の人が使い続ける版を書きます。

```json
{ "windows_only": { "0.13.2": "0.12.4" } }
```

- タグでも手動実行でも、Windows の分だけを作ります。書いていない版は 3 OS です。
- 説明は `.github/release-body-windows.md` から作り、先頭に Mac・Linux の行き先を置きます。下書きを作り直さずに使い回した場合、説明は前のままです。`verify` が行き先の有無と、その版が公開中であることを確かめます。
- `latest.json` に macOS・Linux が載りません。0.12.4 では、起動時の確認は何も表示しません。［アップデートを確認］を押すと「更新の確認に失敗しました（ネットワークをご確認ください）」と出ます。
- 次に 3 OS を出すときは、その版を書かないでください。前の行は残します。

## macOS の注意

- 現状 **Apple Developer ID で署名していない** ため、初回起動時に「開発元が未確認」警告が出ます。
  - 暫定: 一度開こうとして警告を閉じたあと「システム設定」→「プライバシーとセキュリティ」→「このまま開く」（macOS 15 以降は右クリック →「開く」では通らない。14 以前は右クリックでも可）
  - 恒久: Apple Developer Program 加入 (年 $99) + 証明書設定 + notarytool が必要
- 画面は Mac の Safari（WKWebView）で表示されるため、**Safari 15.4 以上が必要**（Tailwind v4 の CSS が @layer を使う）。JS は package.json の browserslist で Safari 14 まで読める形に変換し、配布ビルドごとに `scripts/verify_webkit_compat.mjs` が機械で止める
- 声の入力でマイクを使うため、`src-tauri/Info.plist` に利用目的の文（`NSMicrophoneUsageDescription`）を置いている。この文が無いと、macOS はマイクの許可を聞かずに断る
- universal binary なので Apple Silicon / Intel どちらでも動く

## Linux の注意

- AppImage / .deb / .rpm が同時に出る
- ビルド環境は Ubuntu 22.04。実際に起動や更新を確認した環境は版ごとに記録する

## 手元のビルド

画面は `npm run build:tauri`、アプリは `npm run tauri:build` で試せます。Windows のインストーラーは `src-tauri/target/release/bundle/{msi,nsis}/` に出ます。個人用ビルドでは署名を省けるため、公式配布には上記の検査を通った配布物を使ってください。
