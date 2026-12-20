import type { Office, OfficeRun } from "./types";
import { findHiddenChars } from "../hidden-chars";

// 確認画面だけで見抜きにくい文字や、鍵を含む可能性の高い行は候補にも使わない。
// 抜粋する前に発言全体を判定する。検出に頼り切らず、送る内容は必ず本人が確認する。
export function shareable(value: unknown, max = 200_000): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > max ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return false;
  if (/(?:\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AIza|AQ\.|AKIA|eyJ)[\w-]{8,}|\bu(?:reach|core|desk|post|step|hk)_[A-Za-z0-9]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:(?:password|passphrase|passwd|secret|token|api[ _-]?key|credential|authorization|cookie)|パスワード|秘密鍵|認証情報|署名鍵|暗証番号)\s*["']?\s*[:=：]|\bbearer\s+\S+|:\/\/[^/\s]+@|[?&](?:key|code|sig)=|(?:^|[/\\])(?:\.env(?:\.|$)|\.ssh[/\\]|secrets[/\\]))/im.test(value)) return false;
  return !findHiddenChars(value).length;
}

// 役割ごとの手順は、返事にそのまま書かれた場合も別の担当・端末には渡さない。
// 文字数で切る前の原文を使う。表示上の全半角や、行間・引用記号の違いを吸収する。
const generalLabels = new Set([
  "テスト","確認","結果","手順","注意","手順書","使うもの","必ずやること","目的","報告","検証","変更点",
  "html","css","js","ts","javascript","typescript","json","markdown","xml","sql",
  "概要","背景","前提","方針","内容","原因","対応","対策","まとめ","補足","参考","備考","質問","結論","理由","例","流れ","進め方","成果物","完了条件","調査","分析","設計","検討","評価","比較","提案","判断","決定","一覧","詳細","方法","計画","目標","成果","問題","問題点","改善","改善点","所感","感想","見解","根拠","出典","仕様","要件","環境","設定","動作","画面","コード","ファイル","回答","依頼","今回","次回","見積もり","工数","影響","影響範囲","リスク","懸念","懸念点","レビュー","指摘","やったこと","やること","できたこと","使い方","状況","現状","進捗","課題","変更","変更内容","変更したファイル","修正","修正内容","作業","作業内容","実装","残り","残作業","今後","今後の予定","予定","確認事項","注意点","注意事項","次にやること",
  "overview","background","goal","goals","scope","rules","role","context","plan","nextsteps","usage","example","examples","output","input","requirements","changes",
  "findings","analysis","design","review","issues","risks","next","todo","done","status","progress","details","impact","decision","decisions","questions","answer","test","tests","testing","check","checks","steps","result","results","report","notes","summary",
]);
// 「テスト結果」「目的と背景」のように、一般語だけをつないだ見出しも同じに扱う。案件名などを含む見出しは、ほかの行と同じに隠す。
// 英字の語どうしは、空白か区切りを挟んだときだけ一般語の並びと数える（ReviewStatus のような名前は見出しにしない）。
// 起動のときに読まれる所なので、後読み (?<!…) は使わない（古い WebKit では画面全体が動かなくなる）。
const labelsOf = (english: boolean) => [...generalLabels].filter(label=>/^[a-z]+$/.test(label)===english)
  .sort((a,b)=>b.length-a.length).join("|");
const SEP = "(?:\\s*(?:と|の|・|/|&|、|,)\\s*|\\s+and\\s+|\\s+)";
const EN = `(?:${labelsOf(true)})(?:${SEP}(?:${labelsOf(true)}))*`;
const JA = `(?:${labelsOf(false)})(?:${SEP}?(?:${labelsOf(false)}))*`;
const generalLabel = new RegExp(`^(?:${EN}(?:${SEP}?${JA}${SEP}?${EN})*(?:${SEP}?${JA})?|${JA}(?:${SEP}?${EN}${SEP}?${JA})*(?:${SEP}?${EN})?)$`, "u");
export function containsManual(office: { staff: readonly { manual: string }[] }, text: string): boolean {
  // 太字・斜体・打ち消し・コードの記号は、行の途中にあっても見た目は同じ文。指示と報告の両方から外して比べる。
  // _ は飾り（_斜体_）にも名前の一部（cache_key）にもなり、入れ子や並べ方で読み方が変わる。読み分けずに、
  // 指示と報告の両方から全部外して比べる（_ の有無だけが違う文は同じ文と数える。隠しすぎる側へ倒す）。
  const lines = (value: string) => value.normalize("NFKC").replace(/^[\t >]+/gm, "");
  const normalize = (value: string) => lines(value).replace(/[*`~_]/g, "").replace(/\s+/gu, "").toLowerCase();
  const unmark = (line:string) => line.normalize("NFKC").replace(/^[\s>]*(?:[-*+]\s+|[・●▪■]|[0-9]+[.)、]\s*)/u, "");
  const unlist = (line:string) => normalize(unmark(line));
  // 見出しかどうかは、語の区切り（空白）と、名前の中の _ を残した文で調べる（Review_Status は一般語の並びではなく名前）。
  // 日本語の語の間の空白は数えない（「確認 事項」は「確認事項」）。英字どうしの区切りと、語をつなぐ and の前後だけを残す。
  const tight = (value:string) => value.replace(/([^a-z]) /g, "$1").replace(/ (?![a-z])/g, "");
  const words = (line:string) => lines(unmark(line)).replace(/[*`~]/g, "").replace(/(^|[^a-z0-9])_+/gim, "$1").replace(/_+(?![a-z0-9])/gi, "")
    .replace(/\s+/gu, " ").trim().toLowerCase().replace(/^#{1,6} ?/, "").replace(/ ?:$/, "").split(" and ").map(tight).join(" and ");
  // 見出し（#）と太字・末尾のコロンは飾りとして外し、外した文どうしで比べる。一般語だけの行を「見出し」と数える。
  const row = (line:string) => {
    const plain = line.normalize("NFKC"), item = unlist(line);
    const bare = item.replace(/^#{1,6}/,"").replace(/:$/,"");
    const label = generalLabel.test(words(line));
    return { line, item:bare || item, label, quoted:/^\s*>/.test(plain) };
  };
  const items = (value:string) => value.split(/[\r\n\u2028\u2029]/).map(row)
    .filter(({item})=>item && !/^[-=]{3,}$/u.test(item));
  let content: string | undefined;
  let rows: ReturnType<typeof items> | undefined;
  for (const member of office.staff) {
    if (typeof member.manual !== "string" || !member.manual.trim()) continue;
    const manual = normalize(member.manual);
    content ??= normalize(text);
    if (manual && content===manual) return true;
    // 短い一行にも名前や期日が載る。引用符や箇条書きの記号だけを外した場合も隠す。
    const own = items(member.manual);
    for (const [n,{line,item,label}] of own.entries()) {
      const part = normalize(line);
      // 見出しは、報告にも同じ語が1行で出る（報告の形を指示したときは必ずそうなる）。引用の形か、指示と同じ順で続く2行のときだけ隠す。
      // 見出しでない未知の単語、人名や短い指示は引き続き部分一致で保護する。
      if (label) {
        if (!content.includes(item)) continue;
        const found = rows ??= items(text), next = own[n+1]?.item;
        if (found.some((row,i)=>row.item===item && (row.quoted || (!!next && found[i+1]?.item===next)))) return true;
        continue;
      }
      if (content.includes(item) || (part && content.includes(part))) return true;
    }
  }
  return false;
}

export function canQuote(office: Pick<Office, "staff">, value: unknown, max?: number): value is string {
  return shareable(value, max) && !containsManual(office, value);
}

type Line = { text:string; privateQuote?:true };
export function canQuoteLine(office:Office, row:Line, max?:number) {
  return !row.privateQuote && canQuote(office,row.text,max);
}

export function manualChanged(before:Office, next:Office) {
  return before.staff.some(s=>!!s.manual.trim() && next.staff.find(n=>n.id===s.id)?.manual!==s.manual);
}

// 旧版の行も、名簿を置き換える前に確認する。指示の原文や照合用の複製は保存しない。
export function markPrivateQuotes(office:Office, run:OfficeRun) {
  const protect = <T extends Line>(rows:T[]) => {
    let next:T[]|undefined;
    for (const [index,row] of rows.entries()) {
      if (row.privateQuote || !containsManual(office,row.text)) continue;
      next ??= rows.slice();
      next[index] = { ...row, privateQuote:true };
    }
    return next ?? rows;
  };
  function protectHistory<T extends Pick<OfficeRun,"log"|"threads">>(history:T):T {
    const log = protect(history.log);
    let threads = history.threads;
    for (const [id,rows] of Object.entries(history.threads??{})) {
      const updated = protect(rows);
      if (updated !== rows) threads = { ...threads, [id]:updated };
    }
    return log===history.log && threads===history.threads ? history : { ...history,log,threads };
  }
  run = protectHistory(run);
  let rewind = run.rewind;
  if (rewind) {
    const before = protectHistory(rewind.before);
    if (before !== rewind.before) rewind = { ...rewind, before };
  }
  let importedChat = run.importedChat;
  if (importedChat) {
    const messages = protect(importedChat.messages);
    if (messages !== importedChat.messages) importedChat = { ...importedChat, messages };
  }
  return rewind===run.rewind && importedChat===run.importedChat ? run : { ...run, rewind, importedChat };
}

// MCP の確認では表示用に縮める前の引数を調べる。改行などを含む個別指示は
// JSON に変換すると見え方が変わるため、実際の文字列も検査する。
export function canReviewArguments(office: Office, input: Record<string, unknown> | null) {
  if (!input) return false;
  let safe = true;
  try {
    const raw = JSON.stringify(input, (_, value) => {
      if (typeof value === "string" && value.trim() && !canQuote(office, value, 64_000)) safe = false;
      return value;
    });
    return safe && canQuote(office, raw, 64_000);
  } catch {
    // 循環した値など、実際の内容を最後まで表示できないものは許可しない。
    return false;
  }
}
