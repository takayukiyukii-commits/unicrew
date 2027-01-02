/**
 * ターミナルの「モデル一括切替」（2026-10-07 追加）。
 *
 * 並べた Claude Code のペインへ、同じ `/model <別名>` を一度に流す。
 * 起動し直さない（会話を残したまま切り替える）ので、途中変更の手段はスラッシュコマンドだけ。
 *
 * 【対象は Claude Code だけ】
 * - Codex / Gemini などの `/model` は引数を取らず選択画面を開く作り。
 *   文字を流しても切り替わらず、画面が開いたまま止まるので送らない（件数として知らせる）
 * - シェルのペインに `/model ...` を流すとコマンドとして実行されてしまうので送らない
 */

import { asksSecret, isSecretQuestion } from "./terminal-input-echo";

/** 選べるモデル。チャット側（lib/types.ts の ModelId）と同じく版数を書かない別名だけ。 */
export const TERMINAL_MODEL_CHOICES = ["opus", "sonnet", "haiku"] as const;
export type TerminalModelChoice = (typeof TERMINAL_MODEL_CHOICES)[number];

export interface PaneLike {
  kind: "claude" | "shell";
  cliId?: string;
}

/** Claude Code が動いているペインか（cliId 未指定は従来の Claude 既定ペイン）。 */
export function isClaudePane(p: PaneLike): boolean {
  return p.kind === "claude" && (p.cliId === undefined || p.cliId === "claude");
}

/** 切替の対象と、対象外（Claude 以外の AI・シェル）の数。 */
export function splitModelTargets<T extends PaneLike>(
  panes: readonly T[],
): { targets: T[]; skipped: number } {
  const targets = panes.filter(isClaudePane);
  return { targets, skipped: panes.length - targets.length };
}

/**
 * 画面の最後のあたりが「選んでください」の確認画面（許可ダイアログ）か。
 * 🚨 ここに `/model ...` と Enter を流すと、Enter が選択中の「はい」を押してしまう
 *    （AI がやろうとしていた操作を勝手に許可する）。だからそのペインには送らない。
 * tail は最近の出力（制御文字を含んでよい）。
 */
export function isAwaitingChoice(tail: string): boolean {
  const plain = stripAnsi(tail).slice(-1500);
  return (
    /Do you want to (proceed|make this edit|create|run|allow|use)/i.test(plain) ||
    /❯\s*1\.\s*Yes/.test(plain) ||
    /\b1\.\s*Yes\b[\s\S]{0,200}\b2\.\s*(Yes|No)/.test(plain) ||
    /Allow (once|always)|Approve|許可しますか/.test(plain)
  );
}

/**
 * 出力の末尾に、番号つきの選択肢の並び（確認の画面）が出ているか。isAwaitingChoice より厳しい（あちらは返事の本文の「Approved」等にも当たる）。
 * いま見えている画面があれば、awaitsAnswer で見る。
 */
export function showsChoiceMenu(tail: string): boolean {
  const plain = stripAnsi(tail).slice(-800);
  // 選択のカーソル（❯）が番号の行にある、または確認の問いかけのあとに番号の並びがある。
  // 番号の並びだけでは決めない（返事の本文の「1. Yes / 2. ...」で作業中が残った＝2026-12-13 監査）
  if (/❯\s*\d+\.\s*\S/.test(plain)) return true;
  const ask = plain.search(/Do you want|Would you like|Allow (once|always)|許可しますか|Approve\?/i);
  if (ask < 0) return false;
  return /\n\s*1\.\s*\S[\s\S]{0,300}\n\s*2\.\s*\S/.test(plain.slice(ask));
}

/**
 * 番号で答える確認が、いま画面に出ているか。話した文字を入れてよいかの判断に使う（「1」と話すだけで答えになる）。
 * 返事の本文に「Approve」などがあるだけでは止めない。声では画面を流せず、手で何か送るまで話せなくなる。
 */
export function showsNumberedAsk(tail: string): boolean {
  if (showsChoiceMenu(tail)) return true;
  // 選択中の印は CLI ごとに違う（❯・›・●）。印つきの番号の行と、もう1つの番号の行がある物だけを見る。
  const plain = stripAnsi(tail).slice(-800);
  return /[❯›●]\s*\d+\.\s*\S/.test(plain) && (plain.match(/(?:^|\n)[\s│|❯›●]*\d+\.\s*\S/g)?.length ?? 0) > 1;
}

/** 確認を出している間は入力欄を画面から消す、と確かめた AI（claude・codex は実物の画面、qwen は配布物）。shell は AI ではないペイン */
const HIDES_INPUT = new Set(["claude", "codex", "qwen", "shell"]);
/** 「>」を入力欄だけに使い、選択中の行には別の印（❯・›・●）を付ける AI */
const INPUT_ONLY_MARK = new Set(["claude", "qwen", "gemini"]);
/** Codex の状態の行に出る、許可のしかたの名前。確認のボタンと間違えない */
const MODE_NAME = /\bApprove for me\b/g;
/** 問いかけの行 */
const QUESTION = /[?？]|か[。)）]?$/;
/** 選択中の行か、入力欄の頭に付く印。● は返事の頭にも付くので、選択肢を見るときだけ足す */
const POINTER = /^[❯›»▶▸→>]\s*/;
const MARK = /^[❯›»▶▸→>●◉○◯]\s*/;
const NUMBER = /^(?:\d+[.)]|[[(]\d+[\])])\s*(?=\S)/;
const YES_WORD = /^(?:(?:yes|allow|always allow|approve|accept|run|proceed|continue|trust|confirm|ok)\b|はい|許可(?!し?ない)|承認|実行|続け)/i;
const NO_WORD = /^(?:(?:no|deny|reject|decline|cancel|skip|don'?t|never|abort|quit|exit)\b|いいえ|拒否|許可し?ない|キャンセル|やめ|中止)/i;
/** それだけで確認の画面だと言える言い回しと、選ぶ画面の足元に出るキーの案内 */
const SURE_WORDS = /\bAllow (?:once|always|for this session)\b|\bApprove (?:once|for this session)\b|Do you want to proceed\?|許可しますか|\b1[.)]\s*(?:Yes|Allow|Approve)\b/i;
const KEY_HINT = /\benter (?:to )?(?:confirm|select|choose|continue|approve|accept|trust|submit)\b|\besc(?:ape)?(?: or [\w-]+)? to (?:cancel|reject|deny|go back)\b/i;
/** 入力欄を出したまま選ばせる AI の、キーの案内（OpenCode の複数選ぶ質問は enter toggle、Kimi は ↵ submit）。Codex は「esc to dismiss」を出していても文を打てるので、この形は見ない */
const OTHER_KEY_HINT = /\benter (?:to )?toggle\b|↵ (?:to )?(?:confirm|select|choose|submit|toggle)\b|\besc(?:ape)?(?: or [\w-]+)? (?:to )?dismiss\b/i;
/** 作業中の「(12s · esc to cancel)」。確認のキーの案内と間違えない */
const WORKING = /\([^()]*\b\d+\s*[smh]\b[^()]*\)/g;
/** 「はい／いいえ」の並び：[Y/n]・(yes/no/[fingerprint])・([y]/n)・[y,n,q,?]・[Yn]・(Y)es/(N)o・(y)・No / Yes・● Yes ○ No・はい/いいえ */
const YES_NO_PAIR = String.raw`[[(]\s*\[?y(?:es)?\]?\s*[/|,](?:[^\n]{0,12}[/|,])?\s*\[?no?\b[^\n]{0,30}[\])]|\[yn[a-z]{0,8}\]|\(y\)es\/\(n\)o[^\n]{0,50}|\((?:y|yes)\)|\b(?:y(?:es)?\s*\/\s*no?|no?\s*\/\s*y(?:es)?)|[●◉○◯]\s*(?:yes|no)\s*\/?\s*[●◉○◯]\s*(?:yes|no)|はい\s*[/／・]\s*いいえ`;
/** 文字で答える「はい／いいえ」の終わり。並びの後ろに、注（deno の「(y = yes, allow; …)」など）と区切りが付くことがある。答えを打ちかけていてもよい */
const YES_OR_NO = new RegExp(`(?:${YES_NO_PAIR})[\\])）］]*(?:\\s*[[(][^\\])\\n]{0,80}[\\])]){0,4}(?:[^\\n]{0,24}[?？:：›»>])?\\s*(?:y(?:es)?|no?|はい|いいえ)?$`, "i");
/** 「yes」と打たせる（django の「Type 'yes' to continue, or 'no' to cancel:」など） */
const TYPE_YES = /\b(?:type ['"]?yes|press y)\b[^\n]{0,60}[:：?？]$/i;
/** PowerShell の確認（[Y] はい [N] いいえ・[D] 実行しない [R] 一度だけ実行する）。細いペインでは何行にも折り返すので、空きを詰めて1行にしてから見る */
const PS_CONFIRM = /(?:\[Y\].*\[N\].{0,120}|\[\?\].{0,60})[:：]\w?$/i;
/** 何かキーか Enter を押すと先へ進む（cmd と PowerShell の pause・gh auth login・stripe login など） */
const ANY_KEY = /\b(?:press|hit) (?:any key|enter|return)\b[^\n]{0,160}$|(?:何かキー|任意のキー|Enter ?キー)を押[^\n]{0,20}$/i;
/** 対話の道具（gh・npm create など）の、選ぶ質問の行 */
const TOOL_ASKS = /^[?◆]\s+(?!for shortcuts)\S/;
/** 入力待ちの行：PowerShell・cmd（仮想環境の名前が前に付くことがある）と、Claude の「!」 */
const PROMPT = /^(?:\([^)]*\)\s*)?(?:PS\s[^>]*>|[A-Za-z]:\\[^>]*>)|^!$/;
/** ほかのシェルの入力待ちの行（bash・zsh・fish と、よく使う飾り）。AI の返事の見出し（# …）と紛れるので、シェルのペインだけで見る */
const SHELL_PROMPT = /^(?:\([^)]*\)\s*)?(?:\S+@\S+.*?[$#%>]|(?:[A-Za-z][\w.-]*)?[$#%]|[➜λ])(?:\s|$)/;
/** 横線だけの行（入力欄の上下の境目） */
const RULE = "─";

/** 画面を1行ずつにして、枠の線と前後の空きを外す */
function screenLines(screen: string): string[] {
  return stripAnsi(screen).split(/\r\n|\r|\n/).map((line) => {
    const text = line.replace(/^[\s│┃║|▌]+|[\s│┃║|▐]+$/g, "");
    if (/^[─━═╌]{10,}$/.test(text)) return RULE;
    return /^[─━═╌╭╮╰╯┌┐└┘├┤\s]+$/.test(text) ? "" : text;
  });
}

const isNumbered = (line: string) => NUMBER.test(line.replace(MARK, ""));

/** 空きの行か横線で区切られた、ひとかたまりの行の範囲 */
function blockAround(lines: readonly string[], at: number): [from: number, end: number] {
  const filled = (i: number) => !!lines[i] && lines[i] !== RULE;
  let from = at;
  let end = at + 1;
  while (filled(from - 1)) from--;
  while (filled(end)) end++;
  return [from, end];
}

/** はい／いいえの選択肢の行か（番号の無い「❯ Yes／  No」も） */
function isYesNoChoice(lines: readonly string[], at: number): boolean {
  const words = (line: string) => line.replace(MARK, "").replace(NUMBER, "");
  const yes = YES_WORD.test(words(lines[at]));
  if (!yes && !NO_WORD.test(words(lines[at]))) return false;
  const other = (line: string) => (yes ? NO_WORD : YES_WORD).test(words(line));
  if (lines.slice(...blockAround(lines, at)).some(other)) return true;
  // 選択肢の間を空ける道具では、問いかけの行の下に並ぶ、番号の無い物を見る（返事の「No other problems found.」や「1. はい」と、入力欄の「Run tests」を組にしない）
  const below = lines.indexOf(RULE, at);
  const near = [
    lines.slice(lines.lastIndexOf(RULE, at) + 1, at).filter(Boolean).slice(-8),
    lines.slice(at + 1, below < 0 ? undefined : below).filter(Boolean).slice(0, 8),
  ];
  const question = near[0].findLastIndex((line) => QUESTION.test(line));
  return question >= 0 && [...near[0].slice(question + 1), ...near[1]].some((line) => !isNumbered(line) && other(line));
}

/** 番号の行が、空きの行をはさんだ並びの1つか（次の番号が下にあるか、前の番号が上にある。横線は越えない） */
function inSequence(lines: readonly string[], at: number): boolean {
  const number = (i: number) => Number(/\d+/.exec(lines[i].replace(MARK, ""))?.[0]);
  return [1, -1].some((step) => {
    let i = at + step;
    while (lines[i] !== undefined && lines[i] !== RULE && !isNumbered(lines[i])) i += step;
    return !!lines[i] && lines[i] !== RULE && number(i) === number(at) + step;
  });
}

/** 上に番号の行があるか（説明の行は間に入ってよい。横線と、番号の無い印の行は越えない） */
function numberedAbove(lines: readonly string[], at: number): boolean {
  let i = at - 1;
  while (i >= 0 && lines[i] !== RULE && !isNumbered(lines[i]) && !POINTER.test(lines[i])) i--;
  return i >= 0 && isNumbered(lines[i]);
}

/** 印の付いた行が、シェルで動かした道具の選択肢か（AI の画面の「? for shortcuts」や返事と紛れるので、シェルのペインだけで見る） */
function isToolChoice(block: readonly string[], at: number): boolean {
  if (block.slice(0, at).some((line) => TOOL_ASKS.test(line))) return true;
  // 頭に印の無い質問のすぐ下に、❯ で選ぶ行が並ぶ（drizzle-kit など）
  const question = block.slice(0, at).findLastIndex((line) => /[?？]$/.test(line));
  if (question >= 0 && block[at].startsWith("❯") && block.length - question > 2) return true;
  // 選んでいる行が ●、ほかが ○（create-astro・laravel など）
  return /^(?:›\s*)?[●◉]/.test(block[at]) && block.some((line) => /^(?:›\s*)?[○◯]/.test(line));
}

/** Claude の入力欄（横線にはさまれた枠）の中の行か */
function inRules(lines: readonly string[], at: number): boolean {
  const [from, end] = blockAround(lines, at);
  return lines[from - 1] === RULE && lines[end] === RULE;
}

/** 印の付いた行が、入力欄ではなく選択肢か */
function isChoice(lines: readonly string[], at: number, cliId: string): boolean {
  if (lines[at].replace(MARK, "") === "") return false; // 印だけの行は、空の入力欄
  const [from, end] = blockAround(lines, at);
  // 入力欄なら、打ちかけの「1. …」や「はい」も選択肢とは読まない
  if (from === at && inRules(lines, at)) return false;
  if (INPUT_ONLY_MARK.has(cliId) && lines[at].startsWith(">")) return false;
  const numbers = lines.slice(from, end).filter(isNumbered).length;
  if (cliId === "codex") {
    // 入力欄も選択肢も › 。選択肢は必ず番号つきで間を空けず、下にキーの案内が出る（入力欄の下に出るのは状態の行）
    const below = lines.slice(end).filter(Boolean).join(" ");
    return isNumbered(lines[at]) && numbers > 1 && (!below || /\b(?:enter|esc)\b/i.test(below));
  }
  // ● は、シェルで開いた物も含めて Claude の返事の頭に付くので、ほかの AI だけで選択中の印と読む
  const marked = POINTER.test(lines[at]) || (cliId !== "claude" && cliId !== "shell");
  if (isNumbered(lines[at])) return numbers > 1 || (marked && inSequence(lines, at));
  // 複数選ぶ質問の、番号の並びの下にある「❯ Submit」も選択肢
  return lines.slice(from, at).filter(isNumbered).length > 1 || (cliId !== "qwen" && isYesNoChoice(lines, at)) ||
    (/^❯\s*Submit$/.test(lines[at]) && numberedAbove(lines, at)) ||
    (cliId === "shell" && isToolChoice(lines.slice(from, end), at - from));
}

/** いちばん下の入力欄（シェルなら入力待ちの行）。無ければ -1 */
function lastInputLine(lines: readonly string[], cliId: string): number {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (PROMPT.test(lines[i]) || (cliId === "shell" && SHELL_PROMPT.test(lines[i]))) return i;
    if (POINTER.test(lines[i]) && !isChoice(lines, i, cliId)) return i;
  }
  return -1;
}

/** 印の付いた入力欄が、パスワードなどを聞いているか（「Password:」のすぐ下の、空か伏せ字の「>」と、道具が聞く「> Password:」） */
function inputAsksSecret(lines: readonly string[], at: number, shell: boolean): boolean {
  if (!POINTER.test(lines[at] ?? "")) return false;
  const [from, end] = blockAround(lines, at);
  const typed = lines[at].replace(POINTER, "");
  if (/^[*•●▪]*\S?$/.test(typed) && asksSecret(lines.slice(from, at))) return true;
  // AI の画面では、印の行は本人が打っている文（「invalid token: の訳を教えて」など）
  return shell && !inRules(lines, at) && lines.slice(at, end).some((_, n, rows) => asksSecret([typed, ...rows.slice(1, n + 1)]));
}

/** 終わりまで書かれた質問の行：「…[Y/n]」・「Password:」（折り返しで切れた「D:」は除く）・「Press any key to continue . . .」 */
const isAsked = (line: string): boolean =>
  YES_OR_NO.test(line) || /(?:^|[^a-z]|[a-z]{2})[:：]$/i.test(line) || (/[.。…]$/.test(line) && ANY_KEY.test(line));
/** 質問の行の続き：閉じる括弧・区切り・伏せ字と、打ちかけの1字まで */
const ASK_REST = /^[\s)\]）］.。…:：?？›»>*•●▪]*\S?$/;

/** 下の1〜4行を、それぞれつないだ形（道具が、言葉の途中で折り返すことがある）。答え終えた質問（下に別の文がある）より上はつながない */
function tails(lines: readonly string[]): string[] {
  const forms: string[] = [];
  for (let n = 1; n <= Math.min(lines.length, 4); n++) {
    const part = lines.slice(-n);
    if (n > 1 && isAsked(part[0]) && !ASK_REST.test(part.slice(1).join(" "))) break;
    forms.push(part.join(""), part.join(" "));
  }
  return forms;
}

/**
 * 端末が、確認（許可・番号つきの質問・フォルダを信じるか・パスワード など）の答えを待っているか。
 * ここへ文と Enter を送ると、読まないまま選択中の答え（たいてい「はい」）に決まるので、送る前に必ず見る。
 *
 * screen は画面に出ている行（出力の記録ではない）。確認の間は入力欄が消えるので、入力欄が出ていればその下だけを見る。
 * 返事の本文の「Approve」や、自分で送った「1. …」を確認と読まないため。
 * 入力欄が消えると確かめていない AI では、画面の全部から、確認だと言い切れる物だけを見る。
 */
export function awaitsAnswer(screen: string, cliId = "claude"): boolean {
  const all = screenLines(screen);
  const shell = cliId === "shell";
  const hides = HIDES_INPUT.has(cliId);
  const input = lastInputLine(all, cliId);
  if (inputAsksSecret(all, input, shell)) return true;
  // 「…(yes/no) [no]:」の下の行の「>」で答えさせる（artisan・symfony）
  if (shell && all[input]?.startsWith(">") && YES_OR_NO.test(all[input - 1] ?? "")) return true;
  const lines = hides ? all.slice(input + 1) : all;
  if (lines.some((line, i) => MARK.test(line) && isChoice(lines, i, cliId))) return true;
  // 言い回しは、本人が打った文を除いて見る。AI の入力欄では、幅で折り返した続きの行もそう（シェルは、命令の次の行から答えを聞く文が続く）
  const own = hides && input >= 0 && (!shell || inRules(all, input)) ? blockAround(all, input)[1] - input - 1 : 0;
  const words = lines.slice(own).map((line) => line.replace(MODE_NAME, "")).filter((line) => line && line !== RULE);
  // 細いペインで折り返した言い回しも読めるように、1行につなげても見る
  const flat = words.join(" ").replace(/\s+/g, " ").replace(WORKING, "");
  return (
    SURE_WORDS.test(flat) ||
    KEY_HINT.test(flat) ||
    (!hides && OTHER_KEY_HINT.test(flat)) ||
    tails(words).some((ask) => YES_OR_NO.test(ask) || TYPE_YES.test(ask) || ANY_KEY.test(ask) || isSecretQuestion(ask)) || asksSecret(words) ||
    PS_CONFIRM.test(flat.replace(/\s+/g, "")) ||
    (hides && (isAwaitingChoice(words.join("\n")) || isAwaitingChoice(flat)))
  );
}

/**
 * 話した「送信」を Enter に変えてよいか。確認の間の画面を確かめていない AI では、返事の本文の「Approve」などがあるだけでも変えない
 * （そこの確認は言い切れる形しか見分けないので、知らない形の確認に Enter を押さないため）。
 */
export function mayPressEnter(screen: string, cliId = "claude"): boolean {
  return !awaitsAnswer(screen, cliId) && (HIDES_INPUT.has(cliId) || !isAwaitingChoice(screen));
}

/** ESC 始まりの制御列（色・カーソル移動・OSC）を取り除く。 */
export function stripAnsi(s: string): string {
  return s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "");
}

/** 最近の出力の末尾を保つ（確認画面の見張り用）。長さは固定で、古いものから捨てる。 */
export function appendTail(prev: string, text: string, max = 4000): string {
  const next = prev + text;
  return next.length > max ? next.slice(next.length - max) : next;
}

/** Claude Code に打つ、モデル切替の1行（Enter は含まない） */
export function modelCommand(model: TerminalModelChoice): string {
  if (!(TERMINAL_MODEL_CHOICES as readonly string[]).includes(model)) {
    throw new Error(`unknown model: ${model}`);
  }
  return `/model ${model}`;
}
