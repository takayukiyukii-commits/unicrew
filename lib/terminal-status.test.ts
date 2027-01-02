// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  stripAnsi,
  detectModel,
  detectEffortRejected,
  appendTail,
} from "./terminal-status";
import { feedInput, EMPTY_ECHO, MAX_ECHO_LEN } from "./terminal-input-echo";

const ESC = "\x1b";

describe("stripAnsi", () => {
  it("色・カーソル移動を落として本文だけ残す", () => {
    expect(stripAnsi(`${ESC}[31merror${ESC}[0m`)).toBe("error");
    expect(stripAnsi(`${ESC}[2J${ESC}[H hello`)).toBe(" hello");
  });

  it("OSC（タイトル設定など）も落とす", () => {
    expect(stripAnsi(`${ESC}]0;title\x07body`)).toBe("body");
  });

  it("普通の文字列はそのまま", () => {
    expect(stripAnsi("plain text")).toBe("plain text");
  });
});

describe("detectModel", () => {
  it("claude の表示からモデルを読む", () => {
    expect(detectModel("Model: Sonnet 4.5 ready", "claude")).toBe("Sonnet 4.5");
    expect(detectModel("switched to Opus 4.1", "claude")).toBe("Opus 4.1");
  });

  it("codex / gemini / grok も読める", () => {
    expect(detectModel("model gpt-5.6-sol loaded", "codex")).toBe("gpt-5.6-sol");
    expect(detectModel("using gemini-2.5-pro", "gemini")).toBe("gemini-2.5-pro");
    expect(detectModel("grok-4 ready", "grok")).toBe("grok-4");
  });

  it("色付きの表示でも読める（ANSI を落としてから見る）", () => {
    expect(detectModel(`${ESC}[36mSonnet 4.5${ESC}[0m`, "claude")).toBe(
      "Sonnet 4.5",
    );
  });

  it("🚨 最後に出てきたものを採る（/model で切り替えた後を優先）", () => {
    expect(detectModel("Sonnet 4.5 ... later Opus 4.1", "claude")).toBe(
      "Opus 4.1",
    );
  });

  it("🚨 読めなければ null（推測しない）", () => {
    expect(detectModel("なにも書いていない出力", "claude")).toBeNull();
    expect(detectModel("gpt-5.6-sol", "claude")).toBeNull(); // CLI が違えば拾わない
    expect(detectModel("", "codex")).toBeNull();
  });

  it("CLI が分からないときは全部のパターンで探す", () => {
    expect(detectModel("model gpt-5.5 here", null)).toBe("gpt-5.5");
  });

  it("知らない CLI では何も返さない（勝手に当てない）", () => {
    expect(detectModel("Sonnet 4.5", "opencode")).toBeNull();
  });
});

describe("detectEffortRejected", () => {
  it("claude の「不正な --effort を無視した」警告を拾う", () => {
    expect(
      detectEffortRejected(
        "Warning: Unknown --effort value 'x' — ignoring it and using the default effort.",
      ),
    ).toBe(true);
  });

  it("普通の出力では false", () => {
    expect(detectEffortRejected("effort: high")).toBe(false);
    expect(detectEffortRejected("")).toBe(false);
  });
});

describe("appendTail", () => {
  it("末尾だけを保持する（長時間セッションで膨らませない）", () => {
    const tail = appendTail("", "a".repeat(50), 20);
    expect(tail.length).toBe(20);
    expect(appendTail("xy", "z", 10)).toBe("xyz");
  });
});

describe("feedInput（送った指示の写し取り）", () => {
  it("Enter で 1 件確定し、バッファは空になる", () => {
    let st = feedInput(EMPTY_ECHO, "npm run dev");
    expect(st.buffer).toBe("npm run dev");
    expect(st.last).toBeNull();
    st = feedInput(st, "\r");
    expect(st.last).toBe("npm run dev");
    expect(st.buffer).toBe("");
  });

  it("\\n でも確定する", () => {
    const st = feedInput(EMPTY_ECHO, "ls\n");
    expect(st.last).toBe("ls");
  });

  it("バックスペースで消える", () => {
    const st = feedInput(EMPTY_ECHO, "abc\x7f\x7fZ");
    expect(st.buffer).toBe("aZ");
  });

  it("Ctrl+C / Ctrl+U で入力中の行を捨てる", () => {
    expect(feedInput(EMPTY_ECHO, "abc\x03").buffer).toBe("");
    expect(feedInput(EMPTY_ECHO, "abc\x15").buffer).toBe("");
  });

  it("矢印キー等のエスケープ列は無視する（変な記号を混ぜない）", () => {
    const st = feedInput(EMPTY_ECHO, `a${ESC}[Ab${ESC}[Dc${ESC}OAd${ESC}OHe`);
    expect(st.buffer).toBe("abcde");
  });

  it("端末が自分で返す答え（Codex が起動のときに聞く背景の色・版の名前）を、打った文に混ぜない", () => {
    for (const end of [`${ESC}\\`, "\x07"]) {
      const colors = `${ESC}]10;rgb:1f1f/2323/2828${end}${ESC}]11;rgb:fafa/f9f9/f6f6${end}`;
      for (const shell of [true, false]) expect(feedInput(feedInput(feedInput(EMPTY_ECHO, colors), "見出しを直して"), "\r", "› 見出しを直して", shell).last).toBe("見出しを直して");
      expect(feedInput(EMPTY_ECHO, `${colors}${ESC}P>|xterm.js(5.5.0)${end}見出しを直して\r`).last).toBe("見出しを直して");
    }
  });

  it("ブラケットペーストのマーカーを本文に混ぜない", () => {
    const st = feedInput(EMPTY_ECHO, `${ESC}[200~貼り付けた文${ESC}[201~\r`);
    expect(st.last).toBe("貼り付けた文");
  });

  it("空 Enter は記録しない（直前の指示を消さない）", () => {
    let st = feedInput(EMPTY_ECHO, "hello\r");
    st = feedInput(st, "\r");
    st = feedInput(st, "   \r");
    expect(st.last).toBe("hello");
  });

  it("日本語もそのまま記録する", () => {
    const st = feedInput(EMPTY_ECHO, "この関数を直して\r");
    expect(st.last).toBe("この関数を直して");
  });

  it("パスワードなどを聞かれて打った文字は記録せず、前の指示を残す", () => {
    const before = feedInput(EMPTY_ECHO, "ssh user@host\r");
    for (const screen of [
      "user@host's password: ", "[sudo] password for taro: ", "[sudo] taro のパスワード: ****", "taro のパスワード：", "Password: ",
      "Enter passphrase for key '/home/taro/.ssh/id_ed25519': ", "Enter passphrase for key 'D:/keys/id_ed25519': ",
      "Enter pass phrase for server.key:", "Password for 'https://taro@github.com': ", "Enter PIN for authenticator: ",
      // 聞いている文の途中に「:」がある（ssh-add・openssl は場所を引用符で囲まない。borg・aws）
      "Enter passphrase for D:\\work\\keys\\id_ed25519: ", "Bad passphrase, try again for D:\\work\\keys\\id_ed25519: ", "Enter pass phrase for D:\\keys\\server.key:", "Enter passphrase for key ssh://taro@host:22/./repo: ",
      "Enter MFA code for arn:aws:iam::123456789012:mfa/taro: ",
      // 場所・鍵の名前・注の中に全角の「：」や「: 」がある（Windows のフォルダの名前に「：」は使える）
      "Enter passphrase for D:\\案件：本番\\id_ed25519: ", `Enter passphrase for D:\\案件：本番\\${"a".repeat(230)}\\id_ed25519: `, "Bad passphrase, try again for D:\\案件：本番\\id_ed25519: ",
      'Passphrase for key "案件：本番": ', "パスワード（例：abc123）: ", "DB password (default: none): ",
      // 環境変数の名前で聞く・下の行に貼らせる（cargo login）・何の値かを上の行に書く（terraform）
      "OPENAI_API_KEY: ", "Enter your CLOUDFLARE_API_TOKEN: ", "please paste the token found on https://crates.io/me below\n", "please paste the token found on https://crates.io/me below\nS3cret-pass!", "var.github_token\n  Enter a value: ", "Token for app.terraform.io:\n  Enter a value: ",
      ...[135, 136, 259].flatMap((length) => ["Enter passphrase for", "Bad passphrase, try again for"].map((ask) => `${ask} ${"D:\\customer-operations".padEnd(length - 11, "\\production")}\\id_ed25519: `)),
      // 答えを画面に出さないと断っている（vercel env add・bw unlock・vault）・2回目を聞いている（psql の \\password・click の道具）・印で終わる（wrangler）
      "? What's the value of API_URL? [input is masked]", "? Master password: [input is hidden] ", "Unseal Key (will be hidden): ", 'Enter new password for user "postgres": \nEnter it again: ', "Password: \nRepeat for confirmation: ",
      "? Password » ", "? Password » *", "? Enter your password", "◆  Enter your token\n│  ▪▪▪▪\n└", "Enter the 6-digit code from your authenticator app: ",
      "Enter your 6-digit authentication code: ", "? Enter a secret value: » ",
      "? Paste your authentication token: ************", "  Paste code here if prompted > ************\n\n  Esc to cancel",
      "Permission denied, please try again.\nuser@host's password: \n\n",
      "> Password:", "❯ API key: ", "? 続けるには\n› パスワード：", "Password: ********\nHelp: Esc to cancel", "❯ Password: ********\n\n  Enter to submit · Esc to cancel",
      // 打った最後の1文字だけを見せる作り・伏せ字と聞いている文が別の行・枠の中
      "> Password: ***********!", "Password: ***********!", "***********!", "Password:\n> ****", "Password:\n> ***********!", "Password:\n> ", "│ Password: ●●●● │", "Enter your token: ▪▪▪▪",
      // 打った文字がそのまま見えていても、聞いているのが秘密なら写さない
      "Enter your token: S3cret-pass!", "│ API key: S3cret-pass! │",
    ]) {
      expect(feedInput(feedInput(before, "S3cret-pass!"), "\r", screen), screen).toEqual({ buffer: "", last: "ssh user@host" });
      expect(feedInput(before, `${ESC}[200~S3cret-pass!${ESC}[201~\r`, screen).last, screen).toBe("ssh user@host");
    }
  });

  it("シェルで打った文が画面に映っていなければ、聞き方の言葉によらず記録しない", () => {
    const shell = (typed: string, screen: string) => feedInput(feedInput({ buffer: "", last: "前の指示" }, typed), "\r", screen, true).last;
    for (const screen of ["合言葉は？ ", "Vault key? ", "PS D:\\work> .\\login.ps1\n管理者の方のみ\n> ", "taro@pc:~$ sudo ls\n指紋が読めません。", "Passwort: ********", "Vault>", "合言葉（16字）", "Fingerabdruck #1 fehlgeschlagen"]) expect(shell("S3cret-pass!", screen), screen).toBe("前の指示");
    // 映っている文・入力待ちの行で Tab を押して変わった文・灰色の続きが出ている文・遠い相手でまだ半分しか映っていない文・画面の幅より長く、頭が流れた文は記録する
    for (const [typed, screen] of [
      ["S3cret-pass!", "Project name: S3cret-pass!"], ["cd d:\\pro", "PS D:\\work> cd 'D:\\Program Files\\'"], ["git st", "work on main\n❯ git status --short"], ["ls -la", "host% \n> ls -"],
      [`echo ${"長い文".repeat(40)}終わり`, `${"長い文".repeat(20)}終わり`],
      // 手で起こした Codex は、日本語を描き終える前に Enter が届く
      ["見出しの文を直して", "• こんにちは\n\n› Ask Codex to do anything"], ["見出しの文を直して", "› 見"],
      // 遠い相手や混んだ PC では、短い命令は1文字も映らないうちに Enter が届く
      ...["[ec2-user@ip-172-31-0-1 ~]$", "/ #", "taro@mac ~ %", "taro@pc ~/work>", "➜  work", "work  main \ue0b0", "[taro@web ~]$ l"].map((at) => ["ls", `Welcome\n${at}`]),
    ]) expect(shell(typed, screen), screen).toBe(typed);
    // 打つと同時に Enter が届いた文と、AI の欄で折りたたまれた貼り付けは、まだ映っていなくても記録する
    expect(feedInput(EMPTY_ECHO, "見出しを直して\r", "› ", true).last).toBe("見出しを直して");
    for (const screen of ["❯ [Pasted text #1 +12 lines]", "│ > [Pasted Text: 12 lines]", "│ > [Pasted Text: 12 │\n│   lines]            │", "> [Pasted Content 1767 chars]", "┃ [Pasted ~12 lines]"]) expect(shell(`${ESC}[200~貼り付けた文${ESC}[201~`, screen), screen).toBe("貼り付けた文");
    // 秘密は、貼り付けても（印がつく道具でも、改行まで一緒に貼っても）出さない
    expect(shell(`${ESC}[200~S3cret-pass!${ESC}[201~`, "Vault key? ")).toBe("前の指示");
    expect(feedInput({ buffer: "", last: "前の指示" }, "S3cret-pass!\r", "Vault key? ", true).last).toBe("前の指示");
    // 質問文を出さずに秘密を待つ命令では、打っている行は空いている。その上の命令の行を、入力待ちと読まない
    for (const screen of ["taro@pc:~$ read -s API_KEY\n", "$ read -s S3\n",
      // 前の画面に残った貼り付けの印（その後に打った命令が待っている）
      "$ echo '[Pasted text #1 +12 lines]'\n[Pasted text #1 +12 lines]\n$ read -s K\n", "❯ [Pasted text #1 +12 lines]\nResume this session with:\nclaude --resume 0123\nPS D:\\work> .\\login.ps1\n", "$ read -s -p '[Paste API key here] ' K\n[Paste API key here] ", "$ ./login.sh\n[Pasted keys stay hidden] ", "PS D:\\work> $s = Read-Host -AsSecureString\n", "PS D:\\work> $s = Read-Host -AsSecureString\n************"]) expect(shell("S3cret-pass!", screen), screen).toBe("前の指示");
    // 改行のないとても長い出力のすぐ後でも、Enter を待たせない（直す前は、この1行に何秒もかかった）
    const began = performance.now();
    expect(shell("git status", "/".repeat(100_000))).toBe("前の指示");
    expect(performance.now() - began).toBeLessThan(1_000);
    // AI のペインは、描くのが遅れることがあるので、映っていないだけでは消さない
    expect(feedInput(feedInput(EMPTY_ECHO, "続けて"), "\r", "❯ ").last).toBe("続けて");
  });

  it("まるごと鍵の形の1行は、見えている欄（Codex の API キーの欄など）でも写さない。鍵の話をする文は写す", () => {
    const codex = "  Paste or type your API key below.\n\n╭API key────────────────────╮\n│sk-proj-Abcdefghijklmn12   │\n╰───────────────────────────╯\n  Press Enter to save\n  Press Esc to go back";
    for (const key of ["sk-proj-Abcdefghijklmn12", ["ghp", "abcdefghijklmnop1234"].join("_"), "AIzaSyabcdefghijklmnop", "hf_AbcdefGhijklMnopqr"]) expect(feedInput(EMPTY_ECHO, `${key}\r`, codex).last, key).toBeNull();
    for (const text of ["sk- で始まる鍵の入れ方を教えて", "sk-test", "hf_hub_download の使い方", "hf_hub_download", "sk_buff_head_init_class"]) expect(feedInput(EMPTY_ECHO, `${text}\r`, `❯ ${text}`).last, text).toBe(text);
  });

  it("伏せ字がまだ1つで、打った最後の文字だけが見えている欄でも写さない", () => {
    for (const typed of ["ax", "abcdefx"]) for (const screen of ["Password:\n> *x", "Enter PIN:\n❯ *x"]) {
      expect(feedInput(EMPTY_ECHO, `${typed}\r`, screen).last, `${typed} / ${screen}`).toBeNull();
    }
    expect(feedInput(EMPTY_ECHO, "*x\r", "直しました\n> *x").last).toBe("*x");
    // 打った秘密が、伏せ字の見え方と同じ字
    for (const [typed, screen] of [["*x", "Password:\n> *x"], ["**x", "Enter PIN:\n> **x"], ["x", "Password:\n> x"]]) expect(feedInput(EMPTY_ECHO, `${typed}\r`, screen).last, screen).toBeNull();
  });

  it("道具が問いを途中で折り返していても写さず、幅で折り返した指示は記録する", () => {
    for (const screen of ["❯ Please enter your pass\nword:", "Please enter your pass\nword:\n> *x", "? Enter the password for the\n  production database: ", "パスワードを入力して\nください："]) {
      expect(feedInput(EMPTY_ECHO, "ax\r", screen).last, screen).toBeNull();
    }
    for (const screen of ["❯ 前の版で出た、この失敗の訳を教えて。Explain the error: invalid\n  token:", "│ > Explain the error: invalid │\n│   token:                     │", "Secret created.\nNext steps:\n$ Explain the error: invalid token:"]) {
      expect(feedInput(EMPTY_ECHO, "前の版で出た、この失敗の訳を教えて。Explain the error: invalid token:\r", screen).last, screen).toBe("前の版で出た、この失敗の訳を教えて。Explain the error: invalid token:");
    }
  });

  it("よく似た行でも、ふつうの指示と命令は記録する", () => {
    for (const screen of [
      "", "$ ", "> ", "Do you want to proceed? (y/n)", "パスワードの変更が終わりました。", "❯ password を変える画面を直して",
      "$ grep -rn password:", "PS D:\\repo> echo password:", "taro@pc:~/repo$ git log --grep=token:", "D:\\repo>findstr password:",
      "user@host's password: \nWelcome to Ubuntu\ntaro@pc:~$ ", "**********\n> ", "● 直しました\n> テストを直して",
      "Password: \nProject name: テストを直して", "パスワード：設定済み\n接続先：テストを直して", "Enter passphrase for D:\\keys\\id: \nOK\nProject name: テストを直して",
    ]) expect(feedInput(EMPTY_ECHO, "テストを直して\r", screen).last, screen).toBe("テストを直して");
  });

  it("伏せ字に見える記号で終わる文も、画面に見えていれば記録する", () => {
    for (const typed of ["**重要**", "ここを ****", "●●を直して", "rm -rf ./*"]) for (const screen of [`❯ ${typed}`, `│ > ${typed} │`, `taro@pc:~$ ${typed}`]) {
      expect(feedInput(EMPTY_ECHO, `${typed}\r`, screen).last, screen).toBe(typed);
    }
  });

  it("打った文が画面に見えていれば、上に伏せ字やパスワードの行が残っていても記録する", () => {
    for (const [typed, screen] of [
      ["demo12", "Password: ******\n$ demo12"], ["demo12", "******\nWelcome\n❯ demo12"], ["ls -la", "> Password:\n$ ls -la"],
      ["token: を消して", "❯ token: を消して"],
    ]) expect(feedInput(EMPTY_ECHO, `${typed}\r`, screen).last, screen).toBe(typed);
  });

  it("長すぎる入力は切り詰める（画面を占領させない）", () => {
    const st = feedInput(EMPTY_ECHO, "x".repeat(5000) + "\r");
    expect(st.last?.length).toBe(MAX_ECHO_LEN);
  });

  it("変化が無ければ同じオブジェクトを返す（無駄な再描画を起こさない）", () => {
    const st = feedInput(EMPTY_ECHO, "a");
    expect(feedInput(st, "")).toBe(st);
    expect(feedInput(st, "\t")).toBe(st);
  });
});
