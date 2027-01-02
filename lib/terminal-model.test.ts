// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  appendTail,
  awaitsAnswer,
  isAwaitingChoice,
  isClaudePane,
  mayPressEnter,
  modelCommand,
  splitModelTargets,
} from "./terminal-model";

describe("ターミナルのモデル一括切替", () => {
  it("Claude Code のペインだけが対象（シェル・他社AIには流さない）", () => {
    const panes = [
      { key: "a", kind: "claude" as const },
      { key: "b", kind: "claude" as const, cliId: "claude" },
      { key: "c", kind: "shell" as const, cliId: "codex" },
      { key: "d", kind: "shell" as const },
      { key: "e", kind: "shell" as const, cliId: "gemini" },
      { key: "f", kind: "claude" as const },
    ];
    const { targets, skipped } = splitModelTargets(panes);
    expect(targets.map((p) => p.key)).toEqual(["a", "b", "f"]);
    expect(skipped).toBe(3);
    expect(isClaudePane({ kind: "shell" })).toBe(false);
  });

  it("切替の1行に Enter は含めない（文と Enter は分けて送る。1回で流すと貼り付け扱いで送信されないことがある）", () => {
    expect(modelCommand("haiku")).toBe("/model haiku");
  });

  it("許可の確認画面が出ているペインは見分ける（Enter が「はい」を押してしまうため送らない）", () => {
    const prompt =
      "\x1b[1mBash command\x1b[0m\r\n  rm -rf build\r\n Do you want to proceed?\r\n\x1b[36m❯ 1. Yes\x1b[0m\r\n  2. Yes, and don't ask again\r\n  3. No";
    expect(isAwaitingChoice(prompt)).toBe(true);
    expect(isAwaitingChoice("Do you want to make this edit to page.tsx?")).toBe(true);
    // ふつうの入力待ち・作業中の表示は確認画面ではない
    expect(isAwaitingChoice("> \r\n  ? for shortcuts")).toBe(false);
    expect(isAwaitingChoice("✻ Thinking… (12s · esc to interrupt)")).toBe(false);
  });

  it("出力の末尾は決まった長さだけ保つ", () => {
    const t = appendTail("a".repeat(3990), "b".repeat(20), 4000);
    expect(t.length).toBe(4000);
    expect(t.endsWith("b".repeat(20))).toBe(true);
  });

  it("知らない値は送らない（シェルなら任意コマンドになりうる）", () => {
    // @ts-expect-error わざと不正な値
    expect(() => modelCommand("opus; rm -rf ~")).toThrow();
  });
});

describe("mayPressEnter（話した「送信」を Enter に変えてよいかの判断）", () => {
  const status = "  gpt-6.3 high · Approve for me · 97% left";
  it("返事の本文や状態の行に「Approve」などがあるだけなら、送ってよい", () => {
    for (const [screen, cli] of [
      ["Approve で進めます。Do you want to use A or B?\n> ", "claude"],
      [`• 許可しますか、の文を直しました\n\n› Ask Codex to do anything\n\n${status}`, "codex"],
      ["PS D:\\work> gh pr view\nApproved by taro\nPS D:\\work> ", "shell"],
    ]) expect(mayPressEnter(screen, cli), cli).toBe(true);
  });
  it("確認が出ている間は変えない。画面を確かめていない AI では、「Approve」などがあるだけでも変えない", () => {
    for (const [screen, cli] of [
      ["Do you want to proceed?\n❯ 1. Yes\n  2. No", "claude"],
      ["  Would you like to run the following command?\n\n› 1. Yes, proceed (y)\n  2. No (esc)\n\n  Press enter to confirm or esc to cancel", "codex"],
      ["Run this?\n  Approve   Reject", "another-ai"],
      ["Approve で進めます。\n\n> ", "another-ai"],
    ]) expect(mayPressEnter(screen, cli), screen).toBe(false);
  });
});

describe("showsNumberedAsk（話した文字を入れてよいかの判断）", () => {
  it("CLI ごとに違う選択中の印でも、番号で答える確認が出ていれば止める", async () => {
    const { showsNumberedAsk } = await import("./terminal-model");
    for (const screen of [
      "Do you want to proceed?\n❯ 1. Yes\n  2. No",
      "Would you like to run the following command?\n› 1. Yes, proceed (y)\n  2. No (esc)",
      "│ ● 1. Allow once │\n│   2. Allow always │",
      "Pick\n  1. Yes\n› 2. No",
    ]) expect(showsNumberedAsk(screen), screen).toBe(true);
  });
  it("返事の本文の言い回しや、自分で書いた番号だけでは止めない", async () => {
    const { showsNumberedAsk, isAwaitingChoice } = await import("./terminal-model");
    for (const screen of ["Do you want to use A or B?\n\n> ", "Approve で進めます。\n\n> "]) {
      expect(isAwaitingChoice(screen)).toBe(true);
      expect(showsNumberedAsk(screen), screen).toBe(false);
    }
    expect(showsNumberedAsk("直した所\n1. 見出し\n2. 本文\n\n› ")).toBe(false);
    expect(showsNumberedAsk("› 1. 見出しを直して")).toBe(false);
  });
});

describe("awaitsAnswer（文と Enter を送ってよいかの判断・画面を読む）", () => {
  const rule = "─".repeat(40);
  const own = `❯ 前に送った文\n\n● 作ります\n\n`;
  const long = "長い説明".repeat(60);
  it.each<[string, string, string?]>([
    ["Codex の許可", "› 前に送った文\n\n• 作ります\n\n  Would you like to run the following command?\n\n  $ npm test\n\n› 1. Yes, proceed (y)\n  2. Yes, and don't ask again for commands that start with `npm test` (p)\n  3. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel", "codex"],
    ["Codex のフォルダの確認で、いいえを選んでいる", "  Do you trust the contents of this directory?\n\n  1. Yes, continue\n› 2. No, quit\n\n  Press enter to continue", "codex"],
    ["Claude の許可", own + " Do you want to create a.txt?\n ❯ 1. Yes\n   2. Yes, allow all edits during this session (shift+tab)\n   3. No\n\n Esc to cancel · Tab to amend"],
    ["Claude の許可（細いペインで折り返した）", own + " Do you want to\n make this edit\n to page.tsx?\n ❯ 1. Yes\n   2. No"],
    ["Claude の質問", own + "どちらにしますか？\n\n❯ 1. 全部消して作り直す\n  2. 残して直す"],
    ["Claude の質問（説明が長く、選択中の行が末尾から遠い）", own + `どちらにしますか？\n\n❯ 1. A\n     ${long}\n  2. B\n     ${long}\n  3. C\n     ${long}`],
    ["Claude の複数選ぶ質問で、決定の行にいる", own + "どれを直しますか？\n\n  1. [✔] A\n  2. [ ] B\n  3. [ ] Type something\n❯    Submit"],
    ["Claude の質問（選択肢の間が1行ずつ空いている）", own + "どちらにしますか？\n\n❯ 1. 全部消して作り直す\n\n  2. 残して直す"],
    ["Claude の質問（空いた並びの、最後の選択肢にいる）", own + "どちらにしますか？\n\n  1. A\n     説明\n\n❯ 2. B\n     説明"],
    ["Claude の複数選ぶ質問で、空きの行の下の決定にいる", own + "どれを直しますか？\n\n  1. [✔] A\n  2. [ ] B\n\n❯    Submit"],
    ["Claude の複数選ぶ質問で、説明つきの選択肢の下の決定にいる", own + "どれを直しますか？\n\n  1. [✔] A\n     長い説明が\n     折り返している\n  2. [ ] B\n     説明\n\n❯    Submit"],
    ["Claude の番号の無い確認", "Claude Code を信じますか？\n\n❯ Yes, I accept\n  No, exit"],
    ["Claude の会話を選ぶ画面", "Resume session\n\n❯ 直しの続き\n  2 hours ago · main\n\n  前の相談\n  3 hours ago · main\n\nEsc to cancel"],
    ["Qwen の許可（枠つき）", "│ Do you want to proceed?      │\n│ ● 1. Yes, allow once         │\n│   2. Allow always            │\n│   3. No (esc)                │", "qwen"],
    ["Qwen の許可（日本語）", "> 前に送った文\n\n│ ● 1. はい、一度だけ許可 │\n│   2. いいえ (esc) │", "qwen"],
    ["Qwen の許可（選択肢の間が1行ずつ空いている）", "> 前に送った文\n\n│ ● 1. はい │\n│           │\n│   2. いいえ │", "qwen"],
    ["Gemini の許可（入力欄を出したままの設定）", "Apply this change?\n● 1. Allow once\n  2. Allow for this session\n  3. No, suggest changes (esc)\n\n> Type your message or @path/to/file", "gemini"],
    ["OpenCode の許可（横に並ぶボタン）", "┃ △ Permission required\n┃   → Edit lib/a.ts\n┃\n┃  Allow once   Allow always   Reject      ⇆ select  enter confirm", "opencode"],
    ["Antigravity の許可", "Run this command?\n> Yes, allow once\n  No, deny access\n\n> ", "antigravity"],
    ["OpenCode の複数選ぶ質問（Enter で印が付く）", "┃ Fruit   Drink   Confirm\n┃\n┃ どれにしますか？ (select all that apply)\n┃\n┃ 1. [ ] りんご\n┃    赤い\n┃ 2. [ ] みかん\n┃ 3. [ ] Type your own answer\n┃\n┃ ⇆ tab  ↑↓ select  enter toggle  esc dismiss", "opencode"],
    ["Grok のフォルダの確認", "Do you trust the contents of this directory?\n  y  Yes, proceed\n  n  No, quit\n  Enter or y to trust · esc to cancel", "grok"],
    ["Kimi の許可", "→ [1] Approve once\n  [2] Approve for this session\n  [3] Reject", "kimi"],
    ["Kimi の複数選ぶ質問", "╭─ question ──────────╮\n│ ? どれにしますか？   │\n│   (SPACE to toggle, ENTER to submit) │\n│                      │\n│ [✓] りんご           │\n│ [ ] みかん           │\n│ [ ] Other            │\n╰──────────────────────╯", "kimi"],
    ["Kimi の続けて聞く質問で、自分の言葉で答える行にいる", "│ (●) Fruit  (○) Drink │\n│ ? どれにしますか？   │\n│ [✓] りんご           │\n│ [ ] Other            │\n│                      │\n│   ◄/► switch question  ▲/▼ select  ↵ submit  esc exit │", "kimi"],
    ["goose の許可", "│  ● Allow\n│  ○ Always Allow\n│  ○ Deny\n└", "goose"],
    ["シェルの y/n", "PS D:\\work> npx thing\nNeed to install the following packages:\nthing@1.0.0\nOk to proceed? (y)", "shell"],
    ["シェルの Y/n", "Do you want to continue? [Y/n]", "shell"],
    ["ssh の初めての相手の確認", "PS D:\\work> ssh example.com\nThe authenticity of host 'example.com' can't be established.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ", "shell"],
    ["パスワードの入力待ち", "PS D:\\work> ssh example.com\nPassword: ", "shell"],
    ["sudo のパスワードの入力待ち", "user@host:~$ sudo apt update\n[sudo] password for taro: ", "shell"],
    ["ssh-add のパスフレーズ（場所に引用符が無い）", "PS D:\\work> ssh-add D:\\work\\keys\\id_ed25519\nEnter passphrase for D:\\work\\keys\\id_ed25519: ", "shell"],
    ["ssh-add のパスフレーズの聞き直し", "PS D:\\work> ssh-add D:\\work\\keys\\id_ed25519\nBad passphrase, try again for D:\\work\\keys\\id_ed25519: ", "shell"],
    ["ssh-add のパスフレーズ（場所がとても長い）", `PS D:\\work> ssh-add key\nEnter passphrase for ${"D:\\work".padEnd(248, "\\production")}\\id_ed25519: `, "shell"],
    ["openssl のパスフレーズ（場所に引用符が無い）", "PS D:\\work> openssl rsa -in D:\\keys\\server.key\nEnter pass phrase for D:\\keys\\server.key:", "shell"],
    ["vercel env add の値（打った字を出さない）", "PS D:\\work> vercel env add API_URL\n? What's the value of API_URL? [input is masked]", "shell"],
    ["bw unlock のパスワード", "PS D:\\work> bw unlock\n? Master password: [input is hidden] ", "shell"],
    ["psql の \\password の2回目", "postgres=# \\password\nEnter new password for user \"postgres\": \nEnter it again: ", "shell"],
    ["eas login のパスワード（「:」が無い）", "PS D:\\work> eas login\n√ Email or username » taro\n? Password » ", "shell"],
    ["枠で聞く道具のパスワード（「:」が無い）", "PS D:\\work> npx thing login\n◆  Enter your password\n│  ▪▪▪▪\n└", "shell"],
    ["PowerShell の pause", "PS D:\\work> .\\build.ps1\n続行するには、Enter キーを押してください...: ", "shell"],
    ["gh auth login の、ブラウザを開く前", "! First copy your one-time code: AB12-CD34\nPress Enter to open https://github.com/login/device in your browser... ", "shell"],
    ["heroku login", "PS D:\\work> heroku login\nheroku: Press any key to open up the browser to login or q to exit: ", "shell"],
    ["ssh-add のパスフレーズ（フォルダの名前に「：」がある）", "PS D:\\work> ssh-add x\nEnter passphrase for D:\\案件：本番\\id_ed25519: ", "shell"],
    ["ssh-add のパスフレーズ（フォルダの名前に「：」と空きがある）", "PS D:\\work> ssh-add x\nEnter passphrase for D:\\案件： 本番\\id_ed25519: ", "shell"],
    ["手製の道具のパスワード（例つき）", "PS D:\\work> .\\a.ps1\nパスワードを入力してください（例：abc123）：", "shell"],
    ["cargo login", "PS D:\\work> cargo login\nplease paste the token found on https://crates.io/me below\n", "shell"],
    ["terraform apply の確認", "PS D:\\work> terraform apply\nDo you want to perform these actions?\n  Terraform will perform the actions described above.\n  Only 'yes' will be accepted to approve.\n\n  Enter a value: ", "shell"],
    ["django の確認", "PS D:\\work> python manage.py flush\nAre you sure you want to do this?\n\n    Type 'yes' to continue, or 'no' to cancel: ", "shell"],
    ["落としたスクリプトを動かすときの PowerShell の確認", "PS D:\\work> .\\setup.ps1\nD:\\work\\setup.ps1 を実行しますか?\n[D] 実行しない(D)  [R] 一度だけ実行する(R)  [S] 中断(S)  [?] ヘルプ (既定値は \"D\"): ", "shell"],
    ["任意のキーで続ける", "PS D:\\work> .\\a.exe\n続行するには任意のキーを押してください...", "shell"],
    ["stripe login", "PS D:\\work> stripe login\nYour pairing code is: a-b-c-d\nPress Enter to open the browser or visit https://dashboard.stripe.com/stripecli/confirm_auth?t=abcdefghijklmnopqrstuvwxyz0123456789 (^C to quit)", "shell"],
    ["git mergetool", "PS D:\\work> git mergetool\nHit return to start merge resolution tool (vscode): ", "shell"],
    ["symfony の確認（下の行で答える）", "PS D:\\work> php bin/console doctrine:migrations:migrate\n Are you sure you wish to continue? (yes/no) [yes]:\n > ", "shell"],
    ["laravel の確認", "PS D:\\work> php artisan migrate\n ┌ Are you sure you want to run this command? ─┐\n │ ○ Yes / ● No                                │\n └─────────────────────────────────────────────┘", "shell"],
    ["create-astro の確認", "PS D:\\work> npm create astro@latest\n  deps   Install dependencies?\n         ● Yes  ○ No ", "shell"],
    ["create-astro の選ぶ画面", "PS D:\\work> npm create astro@latest\n  tmpl   How would you like to start your new project?\n         ● A basic, helpful starter project\n         ○ Use blog template", "shell"],
    ["drizzle-kit の選ぶ画面（頭に印の無い質問）", "PS D:\\work> npx drizzle-kit push\n\nIs full_name column in users table created or renamed from another column?\n❯ + full_name        create column\n  ~ name › full_name rename column", "shell"],
    ["rails の上書き", "PS D:\\work> rails g controller x\nOverwrite D:/work/x.rb? (enter \"h\" for help) [Ynaqdhm] ", "shell"],
    ["deno の許可", "PS D:\\work> deno run a.ts\n┏ ⚠️  Deno requests read access to \"foo.txt\".\n┗ Allow? [y/n/A] (y = yes, allow; n = no, deny; A = allow all read permissions) > ", "shell"],
    // 道具が自分で折り返した形（言葉の途中・ドライブの文字・閉じる括弧の前で切れる）
    ["cmd の pause（言葉の途中で折り返した）", "D:\\work>build.bat\n続行するには何かキーを押\nしてください . . . ", "shell"],
    ["cmd の pause（点の途中で折り返した）", "D:\\work>build.bat\nPress any key to continue . \n. . ", "shell"],
    ["gh auth login（場所の途中で折り返した）", "! First copy your one-time code: AB12-CD34\nPress Enter to open https://github.com/lo\ngin/device in your browser... ", "shell"],
    ["ssh の鍵（ドライブの文字で折り返した）", "PS D:\\work> ssh prod\nEnter passphrase for key 'D:\n\\keys\\id_ed25519': ", "shell"],
    ["手製の はい/いいえ（区切りの前で折り返した）", "PS D:\\work> .\\a.ps1\n本番に出しますか？（はい/いいえ）\n：", "shell"],
    ["click の道具の、確かめのパスワード", "PS D:\\work> flask user add\nPassword: \nRepeat for confirmation: ", "shell"],
    ["aider の許可", "PS D:\\work> aider\nRun shell command? (Y)es/(N)o/(D)on't ask again [Yes]: ", "shell"],
    ["aws の確認コード", "PS D:\\work> aws s3 ls\nEnter MFA code for arn:aws:iam::123456789012:mfa/taro: ", "shell"],
    ["PowerShell の確認", "PS D:\\work> Remove-Item a\n[Y] はい(Y)  [A] すべて続行(A)  [N] いいえ(N)  [?] ヘルプ (既定値は \"Y\"):", "shell"],
    ["PowerShell の確認（細いペインで、言葉の途中で折り返した）", "PS D:\\work> Remove-Item a\n[Y] はい(Y)  [A] すべて続行(A)  [\nN] いいえ(N)  [?] ヘルプ (既定値\nは \"Y\"):", "shell"],
    ["ssh の初めての相手の確認（細いペインで折り返した）", "PS D:\\work> ssh example.com\nAre you sure you want to continue connecting (yes/\nno/[fingerprint])? ", "shell"],
    ["ssh のパスワード（細いペインで折り返した）", "PS D:\\work> ssh x\nalice@server.example.org's passw\nord: ", "shell"],
    ["sudo のパスワード（細いペインで折り返した）", "user@host:~$ sudo ls\n[sudo] password for verylonguse\nrname: ", "shell"],
    ["conda の確認", "(base) PS D:\\work> conda install x\n\nProceed ([y]/n)? ", "shell"],
    ["git add -p の確認", "PS D:\\work> git add -p\n(1/1) Stage this hunk [y,n,q,a,d,e,p,?]? ", "shell"],
    ["npm init の確認", "PS D:\\work> npm init\n}\n\nIs this OK? (yes) ", "shell"],
    ["cmd の choice", "D:\\work>start.bat\n続けますか [Y,N]?", "shell"],
    ["cmd の pause", "D:\\work>start.bat\n続行するには何かキーを押してください . . . ", "shell"],
    ["手製の道具の はい/いいえ", "D:\\work>deploy.bat\n本番に出しますか？（はい/いいえ）：", "shell"],
    ["手製の道具の y/n（選ばれる答えの説明つき）", "PS D:\\work> .\\deploy.ps1\n上書きしますか [y/N] 何も打たなければ N: ", "shell"],
    ["create-next-app の No / Yes", "PS D:\\work> npx create-next-app\n? Would you like to use TypeScript? » No / Yes", "shell"],
    ["gh の選ぶ画面", "PS D:\\work> gh pr create\n\n? Title 直し\n? What's next?  [Use arrows to move, type to filter]\n> Submit\n  Submit as draft\n  Cancel", "shell"],
    ["npm の道具の選ぶ画面", "PS D:\\work> npx thing\n? Which package manager? (Use arrow keys)\n  npm\n❯ pnpm", "shell"],
    ["npm の道具の選ぶ画面（◆ の形）", "PS D:\\work> npx thing\n\n◆  Directory not empty. Continue?\n│  ● Yes / ○ No\n└", "shell"],
    ["番号の無い はい／いいえ（間が空いている）", "続けますか\n\n❯ はい\n\n  いいえ"],
    ["番号の無い Yes／No（間が空いていて、いいえを選んでいる）", "Continue?\n\n  Yes\n\n❯ No", "shell"],
    ["印の付いた行でパスワードを聞いている", "> Password:", "shell"],
    ["印の付いた行でパスワードを聞いている（シェル）", "PS D:\\work> login\n❯ Password: ***", "shell"],
    ["パスワードの行の下に、空の入力欄がある", "Password:\n> ", "qwen"],
    ["暗証番号の行の下に、伏せ字の入力欄がある", "Enter PIN:\n> **x", "shell"],
    ["番号の無い Yes／No（説明が長い）", "PS D:\\work> ./x\nContinue?\n\n❯ Yes, I accept the terms of service and the privacy policy\n\n  No, exit", "shell"],
    ["番号の無い Yes／No（説明が次の行へ続く）", "PS D:\\work> ./x\nContinue?\n\n  Yes, I accept\n  the terms\n\n❯ No, exit", "shell"],
    ["番号の無い Yes／No（間に、ほかの選択肢がある）", "PS D:\\work> ./x\nContinue?\n\n❯ Yes\n\n  Show details\n\n  No", "shell"],
    ["印の付いた行で聞いている問いが、語の途中で折り返している", "❯ Please enter your pass\nword:", "shell"],
    ["問いが語の途中で折り返していて、下の欄に伏せ字がある", "Please enter your pass\nword:\n> *x", "shell"],
    ["問いが次の行へ続いていて、下の欄が空", "? Enter the password for the\n  production database:\n> ", "shell"],
    ["命令の中に、印で始まる行がある Claude の許可（問いかけとの間が空いていない）", own + " Bash command\n   echo x \\\n   > out.txt\n Do you want to proceed?\n ❯ 1. Yes\n   2. No"],
    ["命令の中に、印で始まる行がある Codex の許可", "› 前に送った文\n\n  Would you like to run the following command?\n  $ echo x \\\n  > out.txt\n  1. Yes, proceed (y)\n› 2. No (esc)\n\n  Press enter to confirm or esc to cancel", "codex"],
    ["命令の中に、印で始まる行がある Qwen の許可（案内なし・最後の選択肢にいる）", "> 前に送った文\n\n  Allow execution of: 'echo'?\n  → out.txt\n  1. Yes, allow once\n  2. Always allow\n› 3. No, suggest changes (esc)", "qwen"],
    ["Codex の初めてのサインイン", "  Sign in with ChatGPT to use Codex as part of your paid plan\n\n> 1. Sign in with ChatGPT\n     Usage included\n\n  2. Provide your own API key\n     Pay for what you use\n\n  Press Enter to continue", "codex"],
    ["Codex の許可のしかたを選ぶ画面", "› /permissions\n\n  Update Model Permissions\n\n› 1. Ask for approval (current)\n  2. Approve for me\n  3. Full access\n\n  Press enter to confirm or esc to go back", "codex"],
    ["キーの案内がまだ出ていない Codex の許可", "› 前に送った文\n\n  Would you like to run the following command?\n\n  1. Yes, proceed (y)\n› 2. No, and tell Codex what to do differently (esc)", "codex"],
    ["Qwen の許可（› の形）", "> 前に送った文\n\n  Apply this change?\n\n› 1. Yes, allow once\n  2. No, suggest changes (esc)", "qwen"],
    ["PowerShell の確認（英語・折り返した）", "PS D:\\work> Remove-Item a\n[Y] Yes  [A] Yes to All  [N] No  [L] No to\nAll  [S] Suspend  [?] Help (default is \n\"Y\"):", "shell"],
  ])("%s は、答えを待っている", (_name, screen, cli) => expect(awaitsAnswer(screen, cli)).toBe(true));

  it.each<[string, string, string?]>([
    ["手の空いた Claude", `● できました\n\n${rule}\n❯ \n${rule}\n  ⏸ manual mode on`],
    ["作業中の Claude", `✻ Thinking… (12s · esc to interrupt)\n\n${rule}\n❯ \n${rule}\n  ⏵⏵ accept edits on (shift+tab to cycle)`],
    ["返事の本文に Approve や問いかけがある", `● Approve で進めます。Do you want to use A or B?\n\n${rule}\n❯ \n${rule}`],
    ["返事が番号の並びで始まる", `● 1. 見出しを直しました\n  2. 本文を直しました\n\n${rule}\n❯ \n${rule}`],
    ["返事の番号の並びが1行ずつ空いていて、入力欄がまだ無い", "● 1. 見出しを直しました\n\n  2. 本文を直しました"],
    ["シェルから開いた Claude の返事が番号の並びで、入力欄がまだ無い", "● 1. 見出しを直しました\n\n  2. 本文を直しました", "shell"],
    ["自分で送った番号つきの返事", `❯ 1.はい\n  2.いいえ\n\n● わかりました\n\n${rule}\n❯ \n${rule}`],
    ["入力欄に番号つきの文を打ちかけている", `● どうしますか\n\n${rule}\n❯ 1.はい\n  2.いいえ\n${rule}\n  ? for shortcuts`],
    ["答えた後の Codex", "✔ You approved codex to run npm test this time\n\n• 通りました\n\n› Ask Codex to do anything\n\n  gpt-6.3 · 97% context left", "codex"],
    ["入力欄に番号つきの1行を打ちかけている Codex", "• できました\n\n› 1. 見出しを直して\n\n  ? for shortcuts", "codex"],
    ["作業中の Qwen", "⠏ 考えています (12s · esc to cancel)\n\n> \n", "qwen"],
    ["作業中の Gemini（返事に Approve がある）", "✦ Approve で進めます\n\n⠏ Thinking... (esc to cancel, 12s)\n\n> Type your message or @path/to/file", "gemini"],
    ["作業中の OpenCode", "┃ 直して\n\n  ▣  Build · big-pickle\n\n┃\n┃  Build  big-pickle OpenCode Zen\n╹▀▀▀▀▀▀▀▀▀▀▀▀\n  ⬝⬝■■■■  esc interrupt                tab agents  ctrl+p commands", "opencode"],
    ["手の空いた OpenCode", "┃ 直して\n\n  Approve の所を直しました\n\n┃\n┃  Build  big-pickle OpenCode Zen\n╹▀▀▀▀▀▀▀▀▀▀▀▀\n                tab agents  ctrl+p commands", "opencode"],
    ["手の空いたシェル", "PS D:\\work> git log\nApprove the change? (y)\n1. Yes\n2. No\nPS D:\\work> ", "shell"],
    ["番号の並びを出し終えた bash", "1. Yes\n2. No\nuser@host:~$ ", "shell"],
    ["確認に答え終えた bash", "Do you want to proceed? [y/N] y\nできました\n(venv) user@host:~/repo$ ", "shell"],
    ["確認に答え終えた Git Bash", "Do you want to proceed? [y/N] y\n\nuser@PC MINGW64 /d/work (main)\n$ ", "shell"],
    ["確認に答え終えた zsh", "Do you want to proceed?\n  1. Yes\n  2. No\nhost% ", "shell"],
    ["確認に答え終えた、飾りの無い bash", "Approve the change? (y)\n1. Yes\n2. No\nbash-5.2$ ", "shell"],
    ["パスワードを入れ終えたシェル", "Password: \nWelcome\nuser@host:~$ ", "shell"],
    ["パスワードに答えた後の、自由な質問", "PS D:\\work> .\\a.ps1\nPassword: \nProject name: ", "shell"],
    ["ssh-add に答えた後の、自由な質問", "PS D:\\work> .\\a.ps1\nEnter passphrase for D:\\keys\\id_ed25519: \nOK\nProject name: ", "shell"],
    ["y/n に答えた後の、自由な質問", "PS D:\\work> .\\a.ps1\nContinue? [Y/n] y\nProject name: ", "shell"],
    ["Enter だけで y/n に答えた後の、自由な質問", "PS D:\\work> .\\a.ps1\nContinue? [Y/n] \nProject name: ", "shell"],
    ["何かキーを押して進んだ後の、自由な質問", "D:\\work>build.bat\n続行するには何かキーを押してください . . .\nProject name: ", "shell"],
    ["terraform の確認に答えた後", "PS D:\\work> terraform apply\n  Enter a value: yes\n\naws_instance.web: Still creating... [10s elapsed]", "shell"],
    ["vite の開発用のサーバー", "PS D:\\work> npm run dev\n\n  ➜  Local:   http://localhost:5173/\n  ➜  press h + enter to show help", "shell"],
    ["node の入力待ち", "PS D:\\work> node\nWelcome to Node.js v22.1.0.\n> ", "shell"],
    ["質問に答えて、続きが動いているシェル", "PS D:\\work> pip uninstall x\nProceed (Y/n)? y\nRemoving", "shell"],
    ["仮想環境の PowerShell", "1. Approve\n2. Cancel\n(.venv) PS D:\\work> ", "shell"],
    ["oh-my-zsh", "Approve the change? (y)\n➜  work git:(main) ✗ ", "shell"],
    ["シェルから開いた、手の空いた Gemini", "✦ 直しました\n\n ? for shortcuts\n▄▄▄▄▄▄▄▄\n > Type your message or @path/to/file\n▀▀▀▀▀▀▀▀", "shell"],
    ["fish", "Approve the change? (y)\ntaro@pc ~/work> ", "shell"],
    ["番号の並びのすぐ下の、空の入力待ち（starship）", "1. Yes\n2. No\nwork on main\n❯ ", "shell"],
    ["gh の質問が終わった後の、空の入力待ち（starship）", "? Title 直し\n? What's next? Submit\nhttps://github.com/a/b/pull/1\n❯ ", "shell"],
    ["「(N/A)」で終わる行が最後に出ている、動いているシェル", "PS D:\\work> npm test\na.ts  10  (N/A)", "shell"],
    ["入力欄の見本が Run で始まり、返事が No で終わる Codex", "• 直しました\n\n  No other problems found.\n\n› Run /review on my current changes\n\n  gpt-6.3 · 97% left", "codex"],
    ["返事が「パスワード：」で終わった Codex", "• 次を入れてください\n\n  新しいパスワード：\n\n› Ask Codex to do anything\n\n  gpt-6.3 · 97% left", "codex"],
    ["返事が「Password:」で終わった Claude", `● Enter the following password:\n\n${rule}\n❯ \n${rule}`],
    ["返事が No で終わり、欄に Run tests と打った Codex", "• Done\n\n  No other problems found.\n\n› Run tests\n\n  gpt-6.3 · 97% left", "codex"],
    ["返事が いいえ で終わり、欄に 続けて と打った Codex（状態の行なし）", "• 調べました\n\n  いいえ、ほかに問題はありません。\n\n› 続けて", "codex"],
    ["問いかけと No の後に、欄で はい と答えた Codex", "• ほかも直しますか？\n\n  No other problems found.\n\n› はい", "codex"],
    ["許可のしかたの名前が状態の行に出ている Codex", "• できました\n\n› Ask Codex to do anything\n\n  gpt-6.3 high · Approve for me · 97% left", "codex"],
    ["番号の続きを打った Codex", "• 次のどれにしますか？\n\n  1. A案\n  2. B案\n  3. C案\n\n› 4. を足して\n\n  gpt-6.3 · 97% left", "codex"],
    ["番号つきの文を何行か打ちかけた Codex", "• できました\n\n› 1. 見出しを直して\n  2. 本文を直して\n\n  gpt-6.3 · 97% left", "codex"],
    ["返事が No で終わり、欄に Run tests と打った Qwen", "✦ No other problems found.\n\n╭──────────────╮\n│ > Run tests and\n│   no more       │\n╰──────────────╯\n  ? for shortcuts", "qwen"],
    ["前の形の入力欄の Claude", "● ほかも直しますか？\n\n  No other problems found.\n\n╭──────────────╮\n│ > はい        │\n╰──────────────╯\n  ? for shortcuts"],
    ["秘密を聞く言葉で終わる文を打った Claude", `● できました\n\n${rule}\n❯ Explain the error: invalid token:\n${rule}\n  ? for shortcuts`],
    ["秘密を聞く言葉で終わる文を打った Codex", "• できました\n\n› Explain the error: invalid token:\n\n  gpt-6.3 · 97% left", "codex"],
    ["No の行を出し終えた、空の入力待ち（starship）", "Continue? [Y/n] n\nNo changes made.\n\nwork on main\n❯ ", "shell"],
    ["動いているシェル", "PS D:\\work> npm run dev\n\n> site@1.0.0 dev\n> next dev\n\n ✓ Ready in 1.2s", "shell"],
    ["まだ何も出ていない", ""],
  ])("%s は、待っていない", (_name, screen, cli) => expect(awaitsAnswer(screen, cli)).toBe(false));

  it("ふつうの依頼を入れた入力欄は、文が何行に折り返しても、待っていない", () => {
    const fold = (text: string, cols: number) => text.match(new RegExp(`.{1,${cols}}`, "g")) ?? [""];
    const status = ["  ? for shortcuts", "  gpt-6.3 high · Approve for me · 97% left", ""];
    for (const text of [
      "続けて", "はい、お願いします。キャンセルはしないで", "承認します", "いいえ", "中止して、前の版に戻して", "Run all of the tests again and make sure that there are no errors remaining", "Yes, go ahead and never touch main",
      "1. でお願いします", "4. を足して", "1. 見出しを直して 2. 本文を直して 3. 写真を替えて", "画面の「許可しますか」という文を直して", "Change the text of the Approve button and the Allow once button",
      "「Do you want to proceed?」の文を日本語にして", "質問の終わりの [Y/n]", "画面に出る press any key", "Enter to confirm を日本語に", "次のパスワードの決まりに直して:", "> の引用を直して", "❯ の色を変えて",
    ]) for (const reply of ["直しました。", "No other problems found.", "どちらにしますか？\n\n  1. はい\n\n  2. いいえ", "ほかも直しますか？\n\n  はい、直せます。"]) for (const cols of [90, 26, 11]) for (const foot of status) {
      const rows = fold(text, cols);
      const typed = (first: string, rest: string) => rows.map((row, i) => (i ? rest : first) + row).join("\n");
      expect(awaitsAnswer(`● ${reply}\n\n${rule}\n${typed("❯ ", "  ")}\n${rule}\n${foot}`), `Claude：${text}`).toBe(false);
      // 状態の行を消した Codex だけは、番号つきの文が折り返すと、選ぶ画面と同じ見た目になる
      if (foot || !text.startsWith("1. 見出し")) expect(awaitsAnswer(`• ${reply}\n\n${typed("› ", "  ")}\n\n${foot}`, "codex"), `Codex：${text} ／ ${reply} ／ ${foot}`).toBe(false);
      expect(awaitsAnswer(`✦ ${reply}\n\n╭──────────╮\n${typed("│ > ", "│   ")}\n╰──────────╯\n${foot}`, "qwen"), `Qwen：${text}`).toBe(false);
    }
  });
});

describe("showsChoiceMenu（作業中のまま残すかの判断・2026-12-13 監査）", () => {
  it("番号つきの選択肢が出ていれば true", async () => {
    const { showsChoiceMenu } = await import("./terminal-model");
    expect(showsChoiceMenu("Do you want to proceed?\n❯ 1. Yes\n  2. No, and tell Claude what to do differently")).toBe(true);
    expect(showsChoiceMenu("Allow?\n  1. Yes\n❯ 2. Yes, and don't ask again\n  3. No")).toBe(true);
  });
  it("改行のないとても長い1行が出ていても、見分けに時間をかけない", () => {
    const began = performance.now();
    expect(awaitsAnswer(`${"[y/n] ".repeat(1_500)}done`, "shell")).toBe(false);
    expect(performance.now() - began).toBeLessThan(1_000);
  });
  it("返事の本文に Approved や Yes があるだけなら false（毒味：広い判定では true になる）", async () => {
    const { showsChoiceMenu, isAwaitingChoice } = await import("./terminal-model");
    const text = "Approved the changes.\nYes, all tests pass.\n> ";
    expect(showsChoiceMenu(text)).toBe(false);
    expect(isAwaitingChoice(text)).toBe(true);
    expect(showsChoiceMenu("Done.\n1. Yes\n2. Tests passed\n> ")).toBe(false);
    expect(showsChoiceMenu("Do you want to make this edit to a.ts?\n  1. Yes\n  2. No\n")).toBe(true);
  });
});
