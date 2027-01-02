// RUNner へ自動で送る報告の見分け（値はすべて作り物）。言い方を足すときは、隠しすぎないかも下の一覧で確かめる。
import { expect, it } from "vitest";
import { tellable } from "./report-secrets";

it("鍵やパスワードが書いてある文は、見出しの飾り・表・日本語の名前・環境変数の形でも見分ける", () => {
  expect([
    "**パスワード**：例示だけ", "APIキー：例示だけ", "API キー: abc", "パスワードは「hoge1234」です", "パスワードは hoge1234 です。", "パスワードを `hoge1234` に変更しました", "パスワード → hoge1234", "| パスワード | hoge1234 |",
    "| 項目 | 値 |\n|---|---|\n| ユーザー名 | admin |\n| パスワード | pass1234 |", "パスワード\nhoge1234", "### パスワード\n\nhoge1234", "ログインID: admin / パスワード: admin123", "PW：abcd", "PW: abcd", "pw=abcd",
    "仮パスワード：Temp2027", "初期パスワードは Temp-2027 です", "パスワード（仮）：Temp2027", "パスワード hoge1234 で入れます", "パスワードhoge1234", "ユーザー名 admin、パスワード pass1234", "ユーザー名とパスワードは admin / pass1234 です",
    "シークレットキー：abcdef", "シークレットキーは abcd1234 です", "アクセスキー: ABCD", "アクセスキー ID：ABCD1234", "シークレットアクセスキー：abcd/efgh", "署名シークレット：abcd", "署名鍵：abcd", "暗号鍵：abcd", "暗号化キー: abcd1234", "共有キー：abcd",
    "事前共有キー: abcd1234", "ライセンスキー：AAAA-BBBB", "プロダクトキー: AAAA-BBBB-1111", "シリアルキー：AAAA-1111", "リカバリーコード：1111-2222", "バックアップコード: 1111 2222", "復旧コード：12345678", "認証コード：123456", "確認コードは 123456 です",
    "ワンタイムパスワード: 123456", "ワンタイムコード：123456", "PINコード：1234", "PIN: 1234", "暗証番号は1234です", "合言葉：やま", "合い言葉：やま", "リカバリーフレーズ：apple banana", "シードフレーズ: apple banana", "トークン：abcd",
    "アクセストークンは abcd1234", "認証トークン: abcd", "接続文字列: Server=db;Pwd=abcd1234", "The password is hunter2.", "password: hunter2", "**Password:** hunter2", "Password = hunter2",
    "- **API key**: abcd", "api_key=abcd", "API_KEY=abcd", "`OPENAI_API_KEY` を `abcd1234efgh` にしました", "OPENAI_API_KEY に abcd1234efgh を入れました", "SUPABASE_SERVICE_ROLE_KEY=abcd1234",
    "STRIPE_SECRET_KEY=abcd", "DB_PASS=abcd1234", "DB_PASSWORD=abcd", "MYSQL_PWD=abcd", "export AWS_SECRET_ACCESS_KEY=abcd", "AWS_ACCESS_KEY_ID=ABCD", "ENCRYPTION_KEY=abcd1234abcd",
    "JWT_SECRET: abcd", "client_secret：abcd", "Client Secret: abcd", "クライアントシークレット：abcd", "secret key: abcd", "private key: abcd", "Cookie: session=abcd", "Wi-Fi のパスワードは abcd1234 です",
    "Wi-Fiキー：abcd1234", "ネットワークキー: abcd1234", "ログインパスワードを『abcd1234』にしました", "パスワードを abcd1234 へ変えました", "パスワード：（非表示）", "パスワードは、abcd1234 です", "パスワードが abcd1234 になりました", "新しいパスワードは以下です。\nabcd1234",
    "新しいパスワード：\n\n    abcd1234", "新しいパスワードは次のとおりです：abcd1234", "パスワードは以下のとおりです。\n\n```\nabcd1234\n```", "鍵：abcd1234", "キー：abcd1234efgh",
    "| 役割 | メール | パスワード |\n|---|---|---|\n| 管理者 | admin@example.com | てすと |", "| サービス | 初期パスワード（仮） |\n|:---|---:|\n| 店 | てすと |", "db_pass=abcd", "DB_PASS を abcd1234 にしました",
    "SENDGRID_KEY=abcd", "export FIREBASE_KEY = 'abcd'", "set the password to hunter2", "the API key is abcd1234", "__パスワード__：例示だけ", "_パスワード_ は abcd1234", "パスワードは admin と pass1234 です",
    "NEXTAUTH_SECRET=abcd", "パスワード（管理者用）は abcd1234",
  ].filter(tellable)).toEqual([]);
});

it("鍵の話をしているだけの文、使った量、ふつうの報告は隠さない", () => {
  expect([
    "パスワードの入力欄を直しました。", "パスワードを忘れたときの画面を足しました。", "パスワードは画面に出さないようにしました。", "パスワードは8文字以上にしてください。", "パスワードは 8文字以上です。", "ログイン画面とパスワード再設定の画面を直し、試験を 24 件足しました。", "APIキーの保存先を変えました。試験は 12 件とも通りました。",
    "APIキーは OS の保管庫に置きます。", "トークンの使用量は 12,345 です。", "使ったトークン数：12345", "消費トークン数は 12345 でした", "トークン数: 12345", "Total tokens: 12345", "Used 12345 tokens.", "max_tokens=4096 にしました",
    "max_tokens: 4096", "Tokens used: 12,345", "1 回に使うトークンを 4096 に減らしました", "キーの設定を直しました。", "ショートカットキー：Ctrl+Shift+P", "ショートカットキーは Ctrl+K です", "キーボード：日本語", "主キー：id", "外部キー: user_id",
    "キャッシュのキー：user:1", "S3 のキーは images/2027/01.png です", "localStorage のキーは unicrew.office.v1 です", "並べ替えのキー：日付", "design token v2.1.3 に上げました", "トークンの色を #1a2b3c に変えました",
    "The password field now shows an error.", "Fixed the token refresh bug in auth.ts (line 120).", "The secret scanning check passed with 0 findings.", "Updated cookie banner text.",
    "authorization code flow を直しました", "Cookie の同意の文を直しました。", "secrets は GitHub の設定で管理します。", "認証コードの入力欄を6けたにしました。", "確認コードのメールを直しました。", "暗証番号の入力を4けたに直しました。", "lib/secret-scan.ts を直しました",
    "src/password-reset.tsx と tests/password-reset.test.tsx を足しました。", "試験 1234 件が通りました。", "README.md を直して、リンクを 3 本足しました。", "料金の表：月 980 円", "見出し：新しい使い方", "次の版は 0.15.1 です。",
    "https://github.com/company/sample/pull/123 を作りました。", "commit 1a2b3c4d5e6f を積みました。", "ID: 12345 の会員を直しました", "電話番号の欄を足しました。", "パスワード管理ソフトの説明を足しました（3か所）。",
    "「パスワードを忘れた方」のリンクを https://example.com/reset に直しました。", "パスワードを変えるリンクは /settings/security2 です", "シークレットモードで開いて、確かめました。", "鍵のアイコンを直しました。", "ライセンスの一覧を直しました。", "コードの確認：問題なし",
    "確認したコード：lib/a.ts", "PINの並びを直しました", "pin-drop.svg を足しました", "Pinned the version to 1.2.3.", "合計：12,345 円", "売上の表を直しました。1月：120,000 円", "**結果**：試験は 24 件とも通りました。",
    "| 試験 | 結果 |\n|---|---|\n| ログイン | 24 件 |", "| 画面 | 直した所 |\n|---|---|\n| パスワード再設定 | 3か所 |\n| 一覧 | 2か所 |", "トークンの期限を 3600 秒にしました", "Cookie の期限を 30 日にしました",
    "| モデル | トークン | 費用 |\n|---|---|---|\n| A | 12,345 | 3 円 |", "パスワードは 1Password に入れました", "パスワードは次の画面で変えます。", "パスワードは以下の条件にしました。8文字以上です。", "APIキーは次の3つを使います。", "確認は次のとおりです。試験 24 件。",
    "pin: true にして固定しました", "PIN の入力欄を4けたにしました", "トークンは 1 時間で切れます", "トークンを 4096 に減らしました。", "GSAP の pin を直しました", "the token is refreshed every 3600 seconds", "secret scanning を有効にしました",
    "access control を直しました", "product code の列を足しました", "シークレットの一覧の画面を直しました。", "キーは item_id です", "key: id", "sort_key: created_at", "セキュリティの監査を2回しました。", "パスワード強度の表示を3段にしました。",
    "Recovery の手順を docs/recovery2.md に書きました",
  ].filter((said) => !tellable(said))).toEqual([]);
});

it("名前のすぐ後（表の隣の欄・次の行・「は … です」など）に値だけが書いてあれば、数字の無い値でも見分ける", () => {
  const names = ["パスワード", "**初期パスワード**（仮）", "APIキー", "`OPENAI_API_KEY`", "Password", "アクセストークン"];
  const ways: ((name: string, value: string) => string)[] = [
    (n, v) => `| 項目 | 値 |\n|---|---|\n| ${n} | ${v} |`, (n, v) => `| ${n} | \`${v}\`（初回だけ） |`, (n, v) => `|${n}|${v}|`, (n, v) => `項目 | 値\n--- | ---\n${n} | ${v}`, (n, v) => `| ${n} | admin / ${v} |`,
    (n, v) => `| 項目 | 説明 | 値 |\n|---|---|---|\n| ${n} | 管理画面用 | ${v} |`, (n, v) => `ID | ${n}\n---|---\nadmin | ${v}`,
    (n, v) => `${n}\n${v}`, (n, v) => `### ${n}\n\n\`\`\`text\n${v}\n\`\`\``, (n, v) => `${n}\n- ${v}`, (n, v) => `- ${n} — ${v}`, (n, v) => `${n} → ${v}`,
    (n, v) => `${n}は ${v} です。`, (n, v) => `${n}は「${v}」です`, (n, v) => `${n}を \`${v}\` に変更しました。`, (n, v) => `${n}を${v}にリセットしました`, (n, v) => `${n}「${v}」で入れます。`, (n, v) => `${n}はこちらです。\n${v}`,
  ];
  const missed = names.flatMap((name) => ways.flatMap((write) => ["BlueMoon!", "abcdefghijklmnop", "xKjdhFJskdLqPzmW"].map((value) => write(name, value)))).filter(tellable);
  expect(missed).toEqual([]);
  // 値が名前より前にあるときと、名前の無い組（利用者名 / 値）
  expect(["`hoge1234` を初期パスワードに設定しました。", "admin / BlueMoon!（ID / パスワード）で入れます。", "テスト用は test@example.com / hoge1234 です。", "Basic認証は admin / hoge1234 です。", "APIキー abc12345 を入れました。"].filter(tellable)).toEqual([]);
});

it("名前の後が、型・状態・置き場所・部品やファイルの名前なら隠さない", () => {
  const names = ["パスワード", "APIキー", "Password", "client_secret", "認証情報"];
  expect(names.flatMap((n) => [
    ...["string", "required", "passed", "Vercel", "1Password", "src/login2.ts", "LoginForm", "OPENAI_API_KEY", "直した"].map((word) => `| 項目 | 内容 |\n|---|---|\n| ${n} | ${word} |`),
    `${n}は Vercel に設定しました。`, `${n}は LoginForm で確かめます。`, `${n}を hidden にしました。`, `- ${n}\n- Email\n- Name`, `${n}\n\n入力欄を直しました。`, `### ${n}\n\nDone`, `${n}は process.env から読みます。`, `The ${n} is never logged`, `PasswordStrengthMeter を${n}の欄に足しました。`,
  ]).filter((said) => !tellable(said))).toEqual([]);
  expect(["test / build / lint が通りました。", "user / admin の2つの役割で試しました。", "サインインの方法（メール＋パスワード／GitHub／Google）"].filter((said) => !tellable(said))).toEqual([]);
});

it("20万字の報告でも待たせない", () => {
  const from = performance.now();
  for (const part of ["パスワードの画面を直しました。", "| パスワード | a | ", "| a ", "token ", "パスワード\n", "a1", "admin / ", "a@b.c / "]) tellable(part.repeat(Math.floor(199_000 / part.length)));
  expect(performance.now() - from).toBeLessThan(5_000);
});
