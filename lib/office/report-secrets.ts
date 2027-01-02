// RUNner へ自動で送る文（報告と題）に、鍵やパスワードが書いてないかを見る。人の確認を通らずに PC の外へ出るので、
// shareable（画面やスマホで読む文の見分け）より広く見る。鍵の話をしているだけの文も、隠れることがある。
import { shareable } from "./shareable";

const PASS = "pass(?:word|phrase|code|wd)|\\bpwd?\\b|_(?:pass|pwd)\\b|パス(?:ワード|フレーズ|コード)|暗証番号|合い?言葉";
// 長い名前を先に並べる（「シークレットキー」を「シークレット」で切らない）
const KEYS = "(?:api|access|secret|private|license|encryption|signing|master|product|serial|recovery|backup|service[ _-]?role)[ _-]?(?:key|code)(?:[ _-]?id)?|" +
  "(?:access|refresh|auth|bearer|session|bot)[ _-]?token|(?:アクセス|リフレッシュ|認証|セッション|ボット|個人用) ?トークン|" +
  "(?:api|アクセス|シークレット|ライセンス|認証|秘密|署名|暗号化?|共有|プライベート|プロダクト|シリアル|ネットワーク|セキュリティ|wi-?fi) ?(?:キー|鍵)(?: ?id)?|" +
  "(?:認証|確認|復旧|復元|リカバリー?|バックアップ|ワンタイム|セキュリティ|pin) ?コード|\\bpin\\b(?=\\s{0,9}[:=は]\\s{0,9}\\d{4})|(?:リカバリー?|シード)フレーズ|" +
  "credential|authorization|secret|シークレット|(?:認証|資格|ログイン)情報|接続文字列|(?:basic|ベーシック) ?認証|basic auth";
const USED = "token|トークン|cookie"; // 数（使った量・期限）の話も多い
const NAME = new RegExp(`(${PASS})|(${KEYS})|${USED}`, "gi");

/** 名前に続く「（仮）」と閉じ括弧 */
const NOTE = "(?:\\s{0,9}\\([^)\\n]{0,20}\\))?[\"'」』\\])]{0,3}";
/** 名前：、名前は以下のとおりです */
const COLON = new RegExp(`^${NOTE}(?:\\s{0,9}[:=]|は?(?:以下|次|下記|こちら)(?:の(?:とおり|通り))?(?:です|になります|となります|[:。]))`);
/** 名前の後の1語。1＝つなぎ（は・を・表の線・矢印・次の行…） 2＝開く括弧 3＝語 */
const NEXT = new RegExp(`^${NOTE}(\\s{0,9}(?:(?:[はがをにへ]|として)[、,]?|(?:の?(?:値|例|中身|本体|文字列))?\\s{0,9}\\||→|(?:[-=]>|[-–—])(?=\\s)|is\\b|to\\b)?\\s{0,9}(?:[-+>・●]\\s+)?)` +
  "(?:(?![/,])[!-'*-{}~]{2,40}\\s{0,3}[/、,と]\\s{0,3})?([\"'「『(]?)([!-'*-{}~]{4,})", "i");
/** 語の後：文の終わり・「です」「に変えました」／「に設定」「を使う」（置き場所の名前も来る）／行の終わり */
const SAID = /^\s{0,3}(?:です|でした|。|$|\n|で(?:入|ログイン|サインイン)|[にへ](?:変|し|戻|直|書|置き換|更新|な|リセット|セット))/;
const USE = /^\s{0,3}(?:[にと](?:設定|指定)|と入力|を(?:使|入|貼|設定|指定)|[、,])/;
const LINE = /^[ \t]*(?:\n|$)/;
const COUNTED = /^\s?(?:年|月|日|時|分|秒|回|件|個|本|字|文字|行|桁|人|円|枚|倍|か|つ|%)/;
/** 名前の欄に続く、同じ行の残り */
const ROW = new RegExp(`^${NOTE}(?:の?(?:値|例|中身|本体|文字列))?${NOTE}\\s{0,9}\\|([^\\n]*)`);
/** 1語だけの欄（前に利用者名、後ろに「（初回だけ）」が付いていてもよい） */
const CELL = /^\s*(?:\S{2,40}\s{0,3}[/、,]\s{0,3})?["'「『]?([!-'*-{}~]{4,})["'」』]?\s*(?:\([^)]*\)\s*)?$/;
/** 名前の前に書いた値：「… を初期パスワードに」「…（パスワード）」 */
const BEFORE = /([!-'*-{}~]{4,})["'」』]?\s{0,3}(?:(?:を|という)\s{0,3}[^\s、。はがをにでて]{0,12}|\([^()\n]{0,12}|\bas (?:the |an? |your |new |initial )*)$/;
const AFTER_IT = new RegExp(`^${NOTE}(?:に|と|で|。|\\)|$|\\n)`);
/** 名前の無い組：admin / 値、メール / 値 */
const PAIR = /(?:[\w.+-]{1,40}@[\w.-]{3,40}\s{0,3}\/|\b(?:admin|root|user|test|demo|guest)\d{0,4}\s\/)\s{0,3}["'「『]?([!-'*-{}~]{4,})(?![!-'*-{}~]|\s{0,3}\/)/gi;

/** 場所・ファイル・版・環境変数の名前と、伏せ字・記号だけの語 */
const PLACE = /^(?:https?:|\.{0,2}[/\\]|[a-z]:[/\\]|v?\d+(?:\.\d+)+$|[x\W_]+$)|\.(?:[cm]?[jt]sx?|json|md|rs|py|toml|ya?ml|env|html?|css|sql|sh|ps1|txt|csv|png|svg|jpe?g|webp|pdf|log|lock)(?::\d+)*$|^[a-z_$]+(?:\.[a-z_$]+)+$|^[a-z][a-z\d]*(?:_[a-z\d]+)*_(?:key|token|secret|password|pass|pwd|id|url|host|user|name)$/i;
/** 値ではない、よく使う言葉（型・状態・画面の部品・方式・置き場所） */
const WORDS = new Set(("string text char varchar boolean bool number integer uuid json null none undefined true false object array enum date bytes " +
  "done pass error success valid invalid empty hidden ready default auto manual same plain safe open public private local todo your example sample dummy placeholder " +
  "input output password passphrase passcode passwd token tokens secret secrets key keys cookie cookies credential credentials header bearer basic auth login logout signin signup user users username name email mail url path file env api app web page screen form field modal dialog button view panel list config setup component hook provider service manager store storage helper reset forgot change check test tests update create delete show hide toggle code link icon label title type types client server " +
  "oauth oauth2 oidc saml totp mfa sso jwt webauthn passkey passkeys csrf bcrypt scrypt argon2 argon2id pbkdf2 sha sha1 sha256 sha512 md5 hmac aes aes256 rsa ed25519 base64 hash salt https ssh tls " +
  "vault keychain keyring keystore localstorage sessionstorage indexeddb redis postgres sqlite supabase vercel git github hub gitlab cloudflare railway render netlify firebase google azure openai anthropic claude codex chatgpt gpt gemini openrouter router stripe webhook resend sendgrid slack discord notion 1password bitwarden doppler windows macos linux docker node react next").split(" "));
const SUFFIX = /^[a-z]{2,}(?:ed|ings?|able|ible|ive|tions?|ments?|ity|ness|ance|ence|ory|ary|al|ly)$/;

/** 値に見える語か。よく使う言葉だけの語と、場所・ファイル・版は値ではない */
function valueLike(word: string): boolean {
  const bare = word.replace(/["'」』)\]>,.;:]+$/, "");
  if (bare.length < 4 || PLACE.test(bare)) return false;
  const parts = bare.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z\d]+/).filter((part) => part.length > 2);
  const plain = parts.filter((part) => WORDS.has(part) || SUFFIX.test(part));
  // 英字だけの続き（PasswordStrengthMeter など）は、よく使う言葉が1つでもあれば部品や機能の名前と読む
  return plain.length === 0 || (plain.length < parts.length && !/^[a-z_-]+$/i.test(bare));
}

/** ふつうの言葉には無い字の並びか（大文字と小文字・記号の混ざり） */
const odd = (word: string) => /[a-z][A-Z]|[!@#$%^&+=?]/.test(word);
const mixed = (word: string) => /\d/.test(word) && /[a-z]/i.test(word);
const long = (word: string) => word.length >= 12;

/** 鍵やパスワードの名前を1つずつ探し、そのすぐ前後に値が書いてあるか */
function told(text: string): boolean {
  const strange = (word: string | undefined) => !!word && valueLike(word) && (odd(word) || mixed(word) || long(word));
  for (const found of text.matchAll(NAME)) {
    const [name, isPass, isKey] = found, used = !isPass && !isKey;
    const from = found.index + name.length, after = text.slice(from, from + 200);
    const line = text.slice(Math.max(0, found.index - 80), found.index).split("\n").at(-1)!;
    if (COLON.test(after)) return true;
    if (!used && AFTER_IT.test(after) && strange(BEFORE.exec(line)?.[1])) return true;
    if (isPass && /(?:以下|次|下記|こちら)の(?:新しい|初期|仮の?)?$/.test(line) && /^[をがはで、]/.test(after)) return true;
    // 表：隣の欄は1語だけなら値と数える。その先の欄は、値らしい字の並びのときだけ
    const cells = ROW.exec(text.slice(from, from + 400))?.[1].split("|").map((cell) => CELL.exec(cell)?.[1]) ?? [];
    if (cells.some((word, n) => n || used ? strange(word) && (!used || long(word!)) : !!word && valueLike(word))) return true;

    const [all = "", link = "", quote = "", word = ""] = NEXT.exec(after) ?? [];
    if (!valueLike(word)) continue;
    const rest = after.slice(all.length).replace(/^["'」』]{0,2}\s{0,3}(?:\([^)\n]{0,30}\)|\))?/, "");
    // つなぎ（は・を・次の行…）が無いとき、英語の名前は続きの語（PasswordField）と読まない
    const linked = /\S|\n/.test(link), japanese = /[^ -~]$/.test(name), apart = japanese || /\s/.test(link) || !!quote;
    // 数字の入った語。数だけの語は、数え方（件・回…）が続けば値ではない
    if (/\d/.test(word) && (mixed(word) || !COUNTED.test(rest)) &&
      (linked ? !used || mixed(word) : apart && !used && (isPass && japanese || mixed(word) && (!!isPass || word.length >= 6)))) return true;
    // 数字の無い語は、値だけが入る所にあるときか、値らしい字の並びのとき
    if (used && !long(word)) continue;
    const likely = !!isPass || long(word), ends = /[,.;]$/.test(word);
    if (link.includes("\n") ? LINE.test(rest) && !(/[-+・●]/.test(link) && /^[ \t]*[-+・●]/.test(line)) // 同じ並びの箇条書きは、別の項目
      : /[はがをにへて→]/.test(link) ? SAID.test(rest) || ends || odd(word) || (likely && USE.test(rest))
      : /is|to/i.test(link) ? odd(word) || long(word)
      : linked || /\s{2}/.test(link) ? LINE.test(rest)
      : apart && (quote ? (isPass && quote !== "(") || odd(word) || long(word) : isPass && odd(word) || (japanese && likely && LINE.test(rest)))) return true;
  }
  for (const [, word] of text.matchAll(PAIR)) if (valueLike(word) && (odd(word) || mixed(word))) return true;
  return false;
}

/** 表の見出しに名前があれば、その列の中身は見ずに伏せる */
const HEADING = new RegExp(`^.{0,12}(?:${PASS}|${KEYS}).{0,12}$`, "i");
function tabled(text: string): boolean {
  const lines = text.split("\n");
  return lines.some((line, n) => n > 0 && line.includes("|") && line.includes("-") && /^[\s|:-]+$/.test(line) && lines[n - 1].split("|").some((cell) => HEADING.test(cell.trim())));
}
/** ただの「キー」は、でたらめな英数字が続くときだけ */
const KEY = /(?:キー|鍵|\bkey)\s{0,9}(?:[:=はがをに]|is\b)\s{0,9}["'「『(]?(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{8,}(?![\w./:-])/i;
const SHAPE = /\b(?:[srp]k_|whsec_|xai-|gsk_|hf_|sbp_|npm_|glpat-)(?=[\w-]*[A-Z\d])[\w-]{16,}|[A-Z\d]_KEY["']?\s{0,9}=\s{0,9}\S/;

export function tellable(value: string): boolean {
  if (!shareable(value)) return false;
  // 太字・コードの囲みなどの飾りは外して読む（_ は、名前の一部でない物だけ）
  const text = value.normalize("NFKC").replace(/^[ \t]*(?:```|~~~)[^`\n]*$/gm, "").replace(/[*`~]/g, "").replace(/(^|[^a-z\d])_+/gim, "$1").replace(/_+(?![a-z\d])/gi, "");
  return !SHAPE.test(text) && !KEY.test(text) && !tabled(text) && !told(text);
}
