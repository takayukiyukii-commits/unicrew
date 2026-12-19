# Release ワークフロー セットアップ

`tag v*` を push すると、Windows / macOS (universal) / Linux の3プラットフォーム向けに自動ビルドして GitHub Release のドラフトを作る、というフロー。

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

4. GitHub Actions が走り出すのを待つ。3プラットフォーム並列で 10〜20 分。
   - 手動実行の `windows_only` は、急ぎの直しを Windows 版だけ出すためのものです。`latest.json` に macOS・Linux が載らず、その版では自動更新が届きません。

5. 通常配布では `verify` が下書きから14点を取得し直し、更新先11件、署名6件と Windows の発行元・時刻を調べます。Windows で `python -X utf8 scripts/verify_release_files.py <下書きのID> <新しいフォルダ>` を実行し、対象コミット、検査結果と実機での起動・更新、公開する案内を再確認してから公開してください。確認できない項目がある場合は下書きで止めます。

6. 公開後は同じ検査に `--published` を付けて別の新しいフォルダで実行し、一般に届く最新版を確かめます。既存の利用者には、次回起動時などに更新を案内します。インストールするかは本人が選びます。
   - 🚨 ただし更新の確認は画面の JS が動いてから走る。**JS が動かない版を入れている利用者には自動更新が届かない**（2026-10-13：古い Safari の Mac で v0.6.2 以前がこの状態だった）。そういう修正を出すときは、リリース本文に「dmg から入れ直してください」と書く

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
