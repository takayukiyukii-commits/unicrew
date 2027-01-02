/**
 * 「いま出した指示」を画面上部に貼り付けておくための入力の写し取り。
 *
 * ねらい: 文脈が伸びると、自分が何を頼んだのかが上へ流れて見えなくなる。
 * PTY へ送ったキー入力を組み立て直して、Enter で確定した 1 件を覚えておく。
 *
 * 【なぜ画面を読まないか】
 * 画面（xterm のバッファ）から読むと、CLI の描画に依存して壊れる。
 * 送った文字はこちらが持っているので、こちらを正本にする。
 *
 * 【扱う制御文字】
 * - `\r` / `\n` … 確定（1 件として記録し、バッファを空にする）
 * - `\x7f` / `\b` … 1 文字消す
 * - `\x03`(Ctrl+C) / `\x15`(Ctrl+U) / `\x1b`始まり … バッファを捨てる／無視する
 * 矢印キーでの編集や補完はここでは追いかけない（完全な再現は目的ではない）。
 *
 * 【画面を見る1か所】
 * ssh や sudo のパスワードは、打っても画面に出ない。帯に出すと肩越しや画面の共有で見えるので、確定した時点の画面
 * （打っている行まで）で見分けて写さない。シェルのペインでは、聞き方の言葉によらず、打った文が画面に映っていなければ写さない。
 */

export interface EchoState {
  /** 入力中の行 */
  buffer: string;
  /** 直近に Enter で確定した行（無ければ null） */
  last: string | null;
}

export const EMPTY_ECHO: EchoState = { buffer: "", last: null };

/** 1 行として記録する最大長（長すぎる貼り付けは頭だけ残す）。 */
export const MAX_ECHO_LEN = 2000;

/** 頭がシェルの入力待ちの行。「password:」で終わっていても、本人が打った命令。 */
const COMMAND_LINE = /^\s*(?:\([^)]*\)\s*)?(?:[$#%]|PS [^>]*>|[^\s@]+@[^\s:]+:[^$#]*[$#]|[A-Za-z]:\\[^>]*>)/;
/** 頭が入力欄の印の行（AI の入力欄にも、「> Password:」と聞く道具にも使われる） */
const INPUT_LINE = /^\s*[>❯›]/;
/** 何も入っていないか、伏せ字（と、打った最後の1文字）だけの入力欄 */
const HIDDEN_INPUT = /^\s*[>❯›]\s*[*•●▪]*[^\s*•●▪]?$/;
/** 秘密を聞く言葉 */
const SECRET_WORD = String.raw`pass(?:word|code| ?phrase)|(?:\b|_)(?:pin|otp|token|secret|api[ _-]?key|access[ _-]?key|(?:verification|authentication|authorization|confirmation|security|login|mfa|2fa|one-time|\d-digit) code)(?:\b|_)|repeat for confirmation|パスワード|パスフレーズ|暗証番号|認証コード`;
/**
 * パスワードなどを聞いている行。答えは、まだ無いか伏せ字（打った最後の1文字だけを見せる作りもある）。
 * 聞いている文の途中の「:」は、後ろに空きの無い、場所や宛て先の中（ssh-add の「D:\keys\id_ed25519」・aws の「arn:aws:iam::1:mfa/taro」）だけ。
 * 全角の「：」は文の区切りにも使うので、「for」の後ろの場所（「D:\案件：本番\id_ed25519」）だけで許す（「案件： 本番」のように、後ろに空きがあってもよい）。場所は長いことがあるので、Windows の上限（260字）より長くまで見る
 */
const SECRET_QUESTION = new RegExp(`(?:${SECRET_WORD})(?:(?:[^:：\\n]|:(?=\\S)){0,300}|[^:：\\n]{0,40}\\bfor\\b(?:[^:：\\n]|：|:(?=\\S)){0,300})[:：][\\s*•●▪›»>]*(?:[*•●▪]\\S)?$`, "i");
/** 引用符や括弧の中（鍵の名前「案件：本番」・注「（例：abc）」「(default: none)」）。中の「:」は文の区切りではないので、外した形でも見る */
const ASIDE = /'[^'\n]*'|"[^"\n]*"|[（([「][^（([「」）)\]\n]*[」）)\]]/g;
/** 形で見分ける秘密の質問：対話の道具（「?」「◆」で始まる）の「:」の無い物（eas login の「? Password »」）・下の行に貼らせる物（cargo login）・何の値かを上の行に書く物（terraform の token や変数） */
const TOOL_SECRET = new RegExp(`^\\s*[?◆]\\s.*(?:${SECRET_WORD}).{0,60}$|\\bpaste\\b.{0,60}\\b(?:token|key|code|secret)\\b.{0,120}\\bbelow[.:]?$|\\bEnter a value:\\s*$`, "i");
/** 答えを画面に出さないと断っている行（vercel の「[input is masked]」・bw の「[input is hidden]」・vault の「(will be hidden):」） */
const HIDDEN_NOTE = /(?:\[(?:input is )?(?:hidden|masked)\]|\((?:input )?(?:is |will be |will not be )?(?:hidden|echoed)\))\s*[:：]?\s*$/i;
/** 2回目を聞く行（psql の「Enter it again:」など）。上が秘密の質問なら、これも秘密 */
const ONCE_MORE = /(?:\bagain\b|\b(?:confirm|verify|repeat|re-?(?:type|enter))|もう一度|再度|確認)[^:：\n]{0,40}[:：][\s*•●▪]*$/i;
/** まるごと鍵の形の1行（Codex の API キーの欄など、打った鍵が見える欄もある）。hf_hub_download のような名前と間違えないように、大文字か数字が入った、長い物だけ */
const KEY_ONLY = /^(?=.*[A-Z\d])(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|xai-|gsk_|hf_|sbp_|AIza|AQ\.|AKIA|eyJ)[\w.-]{16,}$/;

/** 1行が、パスワードなどを聞いているか */
export const isSecretQuestion = (line: string) => [line, line.replace(ASIDE, "")].some((text) => SECRET_QUESTION.test(text)) || HIDDEN_NOTE.test(line) || TOOL_SECRET.test(line);
/** 伏せ字の並びで終わる行（同じく、最後の1文字だけ見えていることがある） */
const MASKED = /[*•●▪]{2,}[^\s*•●▪]?$/;

/** いちばん下の行が、秘密を聞いているか。道具が問いを途中で折り返していれば、上の行とつないで見る（文が終わった行と命令の行は、別の文） */
export function asksSecret(lines: readonly string[]): boolean {
  if (ONCE_MORE.test(lines.at(-1) ?? "") && asksSecret(lines.slice(0, -1))) return true;
  for (let n = 1; n <= Math.min(lines.length, 4); n++) {
    const part = lines.slice(-n);
    if (n > 1 && (/[.。!！?？:：]\s*$/.test(part[0]) || COMMAND_LINE.test(part[0]))) return false;
    if (["", " "].some((gap) => isSecretQuestion(part.map((line) => line.trim()).join(gap)))) return true;
  }
  return false;
}

/** 打った文が画面の終わりに見えていれば、それより前の行（下から。1つめは、文の始まる行の、文より前の所）。幅で折り返した文は下からたどる */
function beforeTyped(near: readonly string[], text: string): string[] | null {
  let left = text.replace(/\s+/g, "");
  for (const [i, line] of near.entries()) {
    const row = line.replace(/^[\s│┃|]+/, "").replace(/\s+/g, "");
    if (row.endsWith(left)) {
      let cut = line.length;
      for (let k = left.length; k > 0; cut--) if (/\S/.test(line[cut - 1])) k--;
      return [line.slice(0, cut), ...near.slice(i + 1)];
    }
    // 長い文は、終わりのほうの行だけが見えていることもある
    if (!left.endsWith(row)) return text.replace(/\s+/g, "").length - left.length >= 2 ? [] : null;
    left = left.slice(0, -row.length);
  }
  return [];
}

/**
 * 打った文字を写してはいけない入力待ちか。打っている行（下にキーの案内があれば、その上の行）がパスワードなどを聞いているか伏せ字で、
 * 打った文がその通りには見えていない。見えている文でも、その行がパスワードなどを聞いているなら写さない。
 */
function hidesTyping(screen: string, typed: string): boolean {
  const near = screen.split("\n").map((line) => line.replace(/[\s│┃|]+$/, "")).filter((line) => line.trim()).slice(-5).reverse();
  const text = typed.trim();
  const shown = beforeTyped(near, text);
  if (shown) {
    const [line = "", ...above] = shown;
    const up = above.slice(0, 3).reverse();
    if (COMMAND_LINE.test(line)) return false;
    // 入力欄に見えている文は、上の返事が「パスワード：」で終わっていても写す。伏せ字と同じ字の秘密（「> *x」）だけは、上の行も見る
    if (INPUT_LINE.test(line)) return isSecretQuestion(line) || (HIDDEN_INPUT.test(near[0]) && asksSecret(up));
    return asksSecret(line.trim() ? [...up, line] : up);
  }
  for (const [i, line] of near.slice(0, 3).entries()) {
    if (COMMAND_LINE.test(line)) break;
    if (asksSecret(near.slice(i, i + 4).reverse())) return true;
    const mask = i === 0 || INPUT_LINE.test(line) ? MASKED.exec(line)?.[0] : undefined;
    if (mask && !text.includes(mask)) return true;
    // 打った文が見えない入力欄なら、その上の行が聞いていることを見る
    if (INPUT_LINE.test(line) && !HIDDEN_INPUT.test(line)) break;
  }
  return typed.length >= 6 && near.some((line) => line.split(/[^*•●▪]+/).some((run) => run.length === typed.length));
}

/** AI の入力欄が、長い貼り付けを縮めて映した物：「[Pasted text #1 +12 lines]」「[Pasted Content 1767 chars]」「[Pasted ~12 lines]」。貼り付けを頼む文（「[Paste API key here]」）とは、数で見分ける */
const FOLDED = /\[Pasted [^\]\n]{0,60}\d[^\]\n]{0,60}\]/i;
/** 入力待ちの行の終わり：「[taro@web ~]$」「/ #」「taro@mac ~ %」「taro@pc ~/work>」と、飾りの矢印。秘密の質問は、こうは終わらない */
const PROMPT_END = /(?:[$#%❯›\ue0b0-\ue0d7]|[@~\\/][^:：?？]*>)\s*$/;

/**
 * シェルで打った文が、画面に映っていないか。ssh・sudo・ssh-add などは、秘密を打っても映さない。入力待ちの行（PS …>・$・❯ など）では、いつも映る。
 * 映るのは遅れることがある（遠い相手・混んだ PC・日本語を1文字ずつ描く Codex）。打っている行の終わりに頭の2文字が出ているか、入力待ちの行なら、映ると読む。
 * AI の入力欄が縮めて映した貼り付けも、映っている物に数える（その後に命令を打っていれば、前の画面の残りなので数えない）。
 */
function unseen(screen: string, typed: string): boolean {
  const lines = screen.split("\n").map((line) => line.trimEnd());
  // 打っている行。質問文を出さずに秘密を待つ命令（read -s など）では空いている。その上の命令の行を、入力待ちと読まない
  const at = lines.at(-1) ?? "";
  const near = lines.filter(Boolean).slice(-5);
  const since = near.slice(near.map((line) => COMMAND_LINE.test(line)).lastIndexOf(true) + 1);
  if (COMMAND_LINE.test(at) || /^[\s│┃|]*[❯›➜]/.test(at) || FOLDED.test(since.join(""))) return false;
  const flat = (text: string) => text.replace(/[\s│┃|]+/g, "");
  const shown = flat(near.join(""));
  const row = flat(at);
  const text = flat(typed);
  const head = text.slice(0, 12);
  if (shown.includes(head) || shown.includes(text.slice(-12))) return false;
  let drawn = head.length;
  while (drawn > 0 && !row.endsWith(head.slice(0, drawn))) drawn--;
  // とても長い1行（2万字の出力など）でも、見るのは終わりの300字だけにして、Enter を待たせない
  return drawn < 2 && !PROMPT_END.test(at.slice(0, at.length - drawn).slice(-300));
}

/** 打った文ではない列：端末が自分で返す答え（Codex などが起動のときに聞く、背景の色や版）と、矢印キーの別の形（ESC O A） */
const OTHER_ESCAPE = /^\x1b(?:[\]P][^\x07\x1b]*(?:\x07|\x1b\\)?|O[A-Za-z])/;

/**
 * PTY へ送った文字列を食わせて状態を進める。screen は、確定したときの画面（打っている行まで。折り返した行はつなぐ）。
 * shell は、打った字がすぐ画面に映るはずのペイン（シェル）か。純関数（同じ入力なら同じ出力）。
 */
export function feedInput(state: EchoState, data: string, screen = "", shell = false): EchoState {
  if (!data) return state;
  let { buffer, last } = state;

  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    const code = data.charCodeAt(i);

    const reply = ch === "\x1b" && OTHER_ESCAPE.exec(data.slice(i));
    if (reply) {
      i += reply[0].length - 1;
      continue;
    }
    // エスケープ列（矢印・ファンクション・ブラケットペーストのマーカー等）は
    // 読み飛ばす。終端は英字か `~`。
    if (ch === "\x1b") {
      let j = i + 1;
      while (j < data.length && !/[A-Za-z~]/.test(data[j])) j++;
      i = j;
      continue;
    }
    // 確定
    if (ch === "\r" || ch === "\n") {
      const line = buffer.trim();
      if (line && !(shell && unseen(screen, line)) && !KEY_ONLY.test(line) && !hidesTyping(screen, buffer)) last = line.slice(0, MAX_ECHO_LEN);
      buffer = "";
      continue;
    }
    // 1 文字消す
    if (ch === "\x7f" || ch === "\b") {
      buffer = buffer.slice(0, -1);
      continue;
    }
    // 行を捨てる（Ctrl+C / Ctrl+U）
    if (ch === "\x03" || ch === "\x15") {
      buffer = "";
      continue;
    }
    // タブは補完なので入力としては無視（余計な空白を残さない）
    if (ch === "\t") continue;
    // その他の制御文字は無視
    if (code < 0x20) continue;

    buffer += ch;
    if (buffer.length > MAX_ECHO_LEN * 2) {
      buffer = buffer.slice(0, MAX_ECHO_LEN * 2);
    }
  }

  if (buffer === state.buffer && last === state.last) return state;
  return { buffer, last };
}
