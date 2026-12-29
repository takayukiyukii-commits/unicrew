## UNICREW デスクトップアプリ

**Windows (x64)**
- `UNICREW_x.y.z_x64-setup.exe`（NSIS インストーラ、推奨）
- `UNICREW_x.y.z_x64_ja-JP.msi`（MSI インストーラ）
- Windows で表示される発行元は「ZUBOLAND株式会社」です。署名が有効か、発行元の名前が一致するかを確かめてください。

**macOS 11+（Apple Silicon / Intel 両対応 universal・Safari 15.4 以上が必要）**
- `UNICREW_x.y.z_universal.dmg`
- 初回起動で「開発元を検証できない」と出る場合：一度開こうとして警告を閉じたあと、「システム設定」→「プライバシーとセキュリティ」→「このまま開く」を押してください（macOS 14 以前は .app を右クリック →「開く」でも可）。以後は通常通り起動できます。
- UNICREW の画面は Mac に入っている Safari の部品で表示されます。Safari が 15.4 より古い場合は「ソフトウェアアップデート」で更新してください（足りないときはアプリが案内を表示します）。
- v0.6.2 以前で「起動はするがボタンが反応しない」状態だった Mac の方へ：その状態では自動更新が届きません。アプリを終了し、この dmg から UNICREW を入れ直してください（v0.6.3 で修正）。

**Linux（x86_64）**
- `UNICREW_x.y.z_amd64.AppImage`
- `UNICREW_x.y.z_amd64.deb`
- `UNICREW-x.y.z-1.x86_64.rpm`
- Ubuntu 22.04 上で作成します。お使いの環境での起動や更新は、導入前にお確かめください。
- サインインを残すには、鍵を保管する部品 `libsecret-tools` と、GNOME キーリングなどの保管サービスが必要です。Ubuntu では `sudo apt install libsecret-tools` を実行してください。入れなくても使えますが、初めて使う PC では、開くたびにサインインが必要です。

---

**必要なもの**
- AI を使うときは、Claude / Codex / Gemini / OpenCode などの CLI と利用できるアカウントやモデルを用意してください。AI や外部サービスには、別途契約や料金が必要な場合があります。
