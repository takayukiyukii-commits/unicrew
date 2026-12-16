# 自分で作った画面で UNICREW を開く

[English](#open-unicrew-with-your-own-screen)

UNICREW の画面（Next.js の部分）を自分で手直しし、入れてある UNICREW でそのまま使うための機能です。Rust を組み直す必要はありません。会話と設定は、同じものを使います。Windows の配布版だけで使えます。

ふつうの使い方では、この機能は要りません。

## 先に知っておくこと

- **自分の画面は、UNICREW と同じことが全部できます。** 会話やファイルを読む・書く・消す、コマンドを動かす、保存してある鍵を使う、外へ送る、などです。一部だけに絞ることはできません。
- **人からもらった画面は使わないでください。** UNICREW の署名は、自分の画面には付きません。
- 保存の形を変えた画面は、会話や設定を壊すことがあります。先に `%LOCALAPPDATA%\jp.unilinks.unicrew` と `%APPDATA%\jp.unilinks.unicrew` を別の場所へ写しておくと安心です。

## 作って使う

1. 入れてある UNICREW と**同じ版**のコードを用意します（版は「設定 → 更新とアプリ情報」に出ています）。

   ```powershell
   git clone --branch v<版> https://github.com/takayukiyukii-commits/unicrew.git
   cd unicrew
   npm install
   ```

2. 画面を手直しして、組み立てます。

   ```powershell
   npm run build:screen
   ```

   `out` フォルダができます。動いている UNICREW は止まりません。

3. UNICREW の「設定 → 更新とアプリ情報」のいちばん下、「自分で作った画面」で「フォルダを選ぶ」を押し、`out` を選びます。
4. 確認の小窓で「使えるようにする」を押します。
5. 次に UNICREW を開くと、どちらの画面で開くかを聞かれます。「自分の画面で開く」を押したときだけ、自分の画面になります。窓の題に「（自分で作った画面）」と付きます。

UNICREW は写しを使います。手直しして組み立て直したときは、もう一度フォルダを選んでください。

## 元の画面に戻す

- **次に開くとき**：「元の画面で開く」を押します。×で閉じても、Esc でも、元の画面になります。
- **真っ白で動かないとき**：画面右下の通知領域にある UNICREW を右クリックして「UNICREW を終了」を選び、開き直して「元の画面で開く」を押します。
- **やめるとき**：設定の「使うのをやめる」を押します。次から聞かれません。会話・設定・元のフォルダは、そのまま残ります。

## 使えない物

次の物は、選んでも断ります。

- 版が違う物。UNICREW を更新したときも、元の画面で開いて、1回だけお知らせします。新しい版で組み立て直して、選び直してください
- 開発サーバーの住所（`http://localhost:1420` など）や、外のサイト
- 外のサイトからスクリプトを読み込む HTML。ただし、JavaScript の中から読み込む物までは調べられません。外の物を読み込む作りにはしないでください
- リンクやジャンクションが入ったフォルダ
- 5,000個・1つ64MB・合計300MBのどれかを超える物

選んだ後に写しが1文字でも変わっていたら、使わずに元の画面で開きます。これは壊れや取り違えを見つけるための物で、あなたの PC に入り込んだ別のプログラムからは守れません。

自分の画面では、Service Worker は使えません（元の画面に戻れなくなるのを防ぐためです）。また、UNICREW の更新のお知らせを消した画面を使い続けると、安全の直しが届いても気づけません。ときどき元の画面で開いてください。

---

# Open UNICREW with your own screen

You can change the UNICREW screen (the Next.js part) yourself and use it with the UNICREW you already have installed, without rebuilding the Rust part. It uses the same conversations and settings. This works only in the released Windows version.

Most people don't need this.

## Before you start

- **Your own screen can do everything UNICREW can**: read, change and delete conversations and files, run commands, use saved keys, and send data out. It can't be limited to only some of these.
- **Don't use a screen that someone else gave you.** The UNICREW signature doesn't cover it.
- A screen that changes how data is saved can damage your conversations and settings. Copy `%LOCALAPPDATA%\jp.unilinks.unicrew` and `%APPDATA%\jp.unilinks.unicrew` somewhere else first.

## Build and use it

1. Get the code for **the same version** as your installed UNICREW (shown in Settings → Updates & about).

   ```powershell
   git clone --branch v<version> https://github.com/takayukiyukii-commits/unicrew.git
   cd unicrew
   npm install
   ```

2. Change the screen, then build it.

   ```powershell
   npm run build:screen
   ```

   This makes the `out` folder. It doesn't stop a running UNICREW.

3. In UNICREW, go to the bottom of Settings → Updates & about. Under "Your own screen", press "Choose a folder" and choose `out`.
4. Press "Allow" in the confirmation.
5. The next time you open UNICREW, it asks which screen to open. Your screen opens only when you press "Open my screen". The window title then shows "(your own screen)".

UNICREW uses a copy. After you change and rebuild the screen, choose the folder again.

## Go back to the normal screen

- **Next time you open UNICREW**: press "Open the normal screen". Closing the question or pressing Esc also opens the normal screen.
- **If the screen is blank**: right-click UNICREW in the notification area, choose "UNICREW を終了" (Quit UNICREW), open it again, and press "Open the normal screen".
- **To stop using it**: press "Stop using it" in Settings. UNICREW won't ask again. Your conversations, settings and folder stay as they are.

## What can't be used

UNICREW refuses:

- A screen built from a different version. After an update, UNICREW opens the normal screen and tells you once. Build the screen again from the new version and choose it again
- A development server address (such as `http://localhost:1420`) or another site
- HTML that loads scripts from another site. UNICREW can't check what your JavaScript loads by itself, so don't load anything from outside
- A folder that contains links or junctions
- More than 5,000 files, a file over 64 MB, or more than 300 MB in total

If even one character of the copy changes after you choose it, UNICREW opens the normal screen instead. This catches damage and mix-ups. It can't protect you from another program that is already running on your PC.

Service workers are turned off, because they could keep you from getting back to the normal screen. If your screen hides the update notice, you won't hear about security fixes, so open the normal screen from time to time.
