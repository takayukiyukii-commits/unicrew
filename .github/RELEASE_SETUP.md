# Release ワークフロー セットアップ

`tag v*` を push すると、Windows / macOS (universal) / Linux の3プラットフォーム向けに自動ビルドして GitHub Release のドラフトを作る、というフロー。

## 必要な GitHub Secrets

Repository → Settings → Secrets and variables → Actions → New repository secret から登録:

| シークレット名 | 内容 | 取得方法 |
|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | minisign 秘密鍵の **本文**（base64含む全文） | `Get-Content -Raw <鍵保管フォルダ>\unicrew.key` の出力をそのまま貼り付け |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 上記鍵のパスフレーズ | 鍵保管フォルダの README にある「パスワード」行を参照 |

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

3. コミット & タグ（足すのは自分が変えたファイルだけ）:
   ```bash
   git add <変えたファイル>
   git commit -m "vX.Y.Z: <要約>"
   git tag vX.Y.Z -m "UNICREW vX.Y.Z"
   git push origin main
   git push origin vX.Y.Z
   ```

   タグの版と `package.json` の版が違うと、ドラフトを作る前に止まります。

4. GitHub Actions が走り出すのを待つ。3プラットフォーム並列で 10〜20 分。
   - 手動実行の `windows_only` は、急ぎの直しを Windows 版だけ出すためのものです。`latest.json` に macOS・Linux が載らず、その版では自動更新が届きません。

5. Release のドラフトが出来上がるので、Web UI でリリースノートを最終確認 → 「Publish release」。

6. `latest.json` が更新され、既存ユーザーの自動アップデートが翌起動で走る。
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
- 動作確認は Ubuntu 22.04 のみ。他のディストリビューションは確認していない

## 単発の手動リリース（Actions を待たない場合）

Windows ローカルでは:
```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw <鍵保管フォルダ>\unicrew.key)
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<パスワード>"
npm run build:tauri
npm run tauri:build
```

成果物: `src-tauri/target/release/bundle/{msi,nsis}/UNICREW_x.y.z_*.{msi,exe}` + `.sig`
