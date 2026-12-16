/**
 * 入力・貼り付けに紛れた「見えない文字」を見つけて消す。
 *
 * 外から写した文には、画面に出ない文字（幅ゼロの文字・文の向きを変える文字・タグ文字）で
 * AI への指示が隠されていることがある。人には見えないが AI には読める。
 * 貼る前に数と場所を見せ、本人が「消して貼る」を選べるようにする（親の計画 4.5 U・段1）。
 *
 * 🚨 正しい文を弾かない：
 * - 絵文字の中の ZWJ（👨‍👩‍👧 など）と異体字セレクタ（❤️ の U+FE0F）は、絵文字の続きなら見逃す
 * - 改行・タブ・日本語の全角空白はふつうの文字として扱う
 * - 文字の形を決めるのに ZWJ・ZWNJ を使う文字体系（デーヴァナーガリーなどのインドの文字・アラビア文字・
 *   ミャンマー文字・クメール文字など）の、文字と文字のあいだの ZWJ・ZWNJ は見逃す
 *   （2026-12-13 Codex の見直し R12：`क्‍ष` を消すと字の形が変わる）。日本語・英語のあいだのものは数える
 * - 「消して貼る」を推すのは、タグ文字と向きを変える文字のときだけ（隠れた指示に使われる型）。
 *   幅ゼロ・書式・異体字は知らせるだけにして、本人が選ぶ（recommendStrip）
 */

export type HiddenKind = "zeroWidth" | "bidi" | "tag" | "format" | "variation";

export interface HiddenHit {
  /** 文字列の中の位置（UTF-16 の位置）。 */
  index: number;
  /** 見つけた文字のコードポイント。 */
  codePoint: number;
  kind: HiddenKind;
}

const ZERO_WIDTH = new Set([0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x180e, 0x00ad]);
const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);

function isTag(cp: number): boolean {
  return cp >= 0xe0000 && cp <= 0xe007f;
}

function isVariationSelector(cp: number): boolean {
  return (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef);
}

/** 書式の制御（Unicode の Cf）のうち、上の分類に入らないもの。 */
const FORMAT_RE = /\p{Cf}/u;

/** 絵文字の一部として使われる文字か（ZWJ・異体字セレクタの前後の判定に使う）。 */
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}/u;

function isEmojiChar(ch: string | undefined): boolean {
  return !!ch && EMOJI_RE.test(ch);
}

/** ZWJ・ZWNJ を字の形の指定に使う文字体系か（前後の文字で判定する）。 */
function isJoiningScript(cp: number | undefined): boolean {
  if (cp === undefined) return false;
  return (
    (cp >= 0x0600 && cp <= 0x06ff) || // アラビア文字（ペルシア語の ZWNJ）
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x0900 && cp <= 0x0dff) || // デーヴァナーガリー〜シンハラ（インドの文字）
    (cp >= 0x1000 && cp <= 0x109f) || // ミャンマー文字
    (cp >= 0x1780 && cp <= 0x18af) || // クメール文字・モンゴル文字
    (cp >= 0xa8e0 && cp <= 0xa8ff)
  );
}

/** 文字列をコードポイントの並びにして、位置も持つ。 */
function codePointsWithIndex(text: string): Array<{ ch: string; cp: number; index: number }> {
  const out: Array<{ ch: string; cp: number; index: number }> = [];
  let index = 0;
  for (const ch of text) {
    out.push({ ch, cp: ch.codePointAt(0)!, index });
    index += ch.length;
  }
  return out;
}

/** 見えない文字を全部探す。絵文字の続きの ZWJ・異体字セレクタ・タグ（国旗の旗）は数えない。 */
export function findHiddenChars(text: string): HiddenHit[] {
  const chars = codePointsWithIndex(text);
  const hits: HiddenHit[] = [];
  for (let i = 0; i < chars.length; i++) {
    const { cp, index } = chars[i];
    const prev = chars[i - 1]?.ch;
    const next = chars[i + 1]?.ch;
    if (cp === 0x200d || cp === 0x200c) {
      // ZWJ・ZWNJ を字の形に使う文字体系の、文字と文字のあいだなら正しい使い方
      if (isJoiningScript(chars[i - 1]?.cp) && isJoiningScript(chars[i + 1]?.cp)) continue;
    }
    if (cp === 0x200d) {
      // 絵文字と絵文字のあいだ（異体字セレクタを挟んでもよい）の ZWJ は絵文字の一部
      const prevBase = isVariationSelector(chars[i - 1]?.cp ?? 0) ? chars[i - 2]?.ch : prev;
      if (isEmojiChar(prevBase) && isEmojiChar(next)) continue;
      hits.push({ index, codePoint: cp, kind: "zeroWidth" });
      continue;
    }
    if (isVariationSelector(cp)) {
      // 直前が絵文字・記号・漢字（異体字）のときは正しい使い方。何も無い所に付いていたら怪しい
      if (prev && !/\s/u.test(prev) && !isVariationSelector(chars[i - 1].cp)) continue;
      hits.push({ index, codePoint: cp, kind: "variation" });
      continue;
    }
    if (isTag(cp)) {
      // 🏴 + タグ文字 + U+E007F は地域の旗（例：イングランドの旗）。旗の中なら見逃す
      if (insideFlagTagSequence(chars, i)) continue;
      hits.push({ index, codePoint: cp, kind: "tag" });
      continue;
    }
    if (ZERO_WIDTH.has(cp)) {
      hits.push({ index, codePoint: cp, kind: "zeroWidth" });
      continue;
    }
    if (BIDI.has(cp)) {
      hits.push({ index, codePoint: cp, kind: "bidi" });
      continue;
    }
    if (FORMAT_RE.test(chars[i].ch)) {
      hits.push({ index, codePoint: cp, kind: "format" });
    }
  }
  return hits;
}

/** i 番目のタグ文字が「🏴 (U+1F3F4) + タグ… + U+E007F」の中にあるか。 */
function insideFlagTagSequence(chars: Array<{ cp: number }>, i: number): boolean {
  let start = i;
  while (start > 0 && isTag(chars[start - 1].cp)) start--;
  if (start === 0 || chars[start - 1].cp !== 0x1f3f4) return false;
  let end = i;
  while (end < chars.length - 1 && isTag(chars[end + 1].cp)) end++;
  return chars[end].cp === 0xe007f;
}

/** 隠れた指示に使われる型（タグ文字・向きを変える文字）。見つけたら「消して貼る」を推す。 */
const HIGH_RISK: ReadonlySet<HiddenKind> = new Set<HiddenKind>(["tag", "bidi"]);

/** 「消して貼る」を主ボタンにするか。それ以外は知らせるだけで、主ボタンは「そのまま貼る」。 */
export function recommendStrip(hits: readonly HiddenHit[]): boolean {
  return hits.some((h) => HIGH_RISK.has(h.kind));
}

/** 見えない文字を消した文を返す（絵文字の一部は残す）。 */
export function stripHiddenChars(text: string): string {
  const hits = findHiddenChars(text);
  if (hits.length === 0) return text;
  const drop = new Set(hits.map((h) => h.index));
  let out = "";
  let index = 0;
  for (const ch of text) {
    if (!drop.has(index)) out += ch;
    index += ch.length;
  }
  return out;
}

/** 画面に出す1行の説明用：「U+200B」の形。 */
export function codePointLabel(cp: number): string {
  return "U+" + cp.toString(16).toUpperCase().padStart(4, "0");
}

/**
 * タグ文字に隠された英数字を読める形にする（見せるだけ。AI には送らない）。
 * タグ文字 U+E0020〜E007E は ASCII の 0x20〜0x7E と1対1で対応する。
 */
export function decodeTagText(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xe0020 && cp <= 0xe007e) out += String.fromCharCode(cp - 0xe0000);
  }
  return out;
}
