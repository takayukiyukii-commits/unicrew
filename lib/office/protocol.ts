import { agentAddress, agentName, taskKind } from "./agents";
/**
 * 依頼を受ける AI（lead）と UNICREW の間の「合図」の決まり。
 *
 * 依頼を受ける AIは返事の中に合図を書いて手を止める。UNICREW がそれを読んで、
 * AIに仕事を渡す／利用者に聞く／利用者に見せる／仕事を終える、を行う。
 * 合図は普通の文字なので、どの会社の AI でも書ける（道具の名前に頼らない）。
 *
 *   [[依頼:宛先ID]] 頼む内容 [[/依頼]]      … AIに仕事を渡す（1回の返事に何人分でも）
 *   [[質問]] 聞きたいこと [[/質問]]        … 利用者に聞く
 *   [[確認:題名]] 説明（ファイル: 場所） [[/確認]] … 利用者に見せて OK をもらう
 *   [[返事]] お客さんへの返事の下書き [[/返事]] … 相談の受け箱に出す（送るのは利用者）
 *   [[完了]]                               … この仕事は終わり
 */
import type { Office, Staff } from "./types";

export interface Delegation {
  /** 合図に書かれた宛先ID（そのまま） */
  to: string;
  text: string;
}

export interface LeadDirectives {
  /** 合図を取り除いた、利用者に見せる文 */
  plain: string;
  delegations: Delegation[];
  question: string | null;
  approval: { title: string; body: string; file: string | null } | null;
  /** お客さんへの返事の下書き（相談の受け箱に出す） */
  reply: string | null;
  done: boolean;
}

// 全角の括弧・コロンで書かれても拾う（日本語入力のまま書く AI がいる）
const OPEN = "(?:\\[\\[|［［)";
const CLOSE = "(?:\\]\\]|］］)";
const COLON = "[:：]";

function block(name: string, withArg: boolean): RegExp {
  const arg = withArg ? `(?:\\s*${COLON}\\s*([^\\]］\\n]*?))?` : "";
  return new RegExp(`${OPEN}\\s*${name}${arg}\\s*${CLOSE}([\\s\\S]*?)${OPEN}\\s*[\\/／]\\s*${name}\\s*${CLOSE}`, "g");
}

const FILE_LINE = /(?:^|\n)\s*(?:見せる)?ファイル\s*[:：]\s*(.+?)\s*(?=\n|$)/;

/** ``` で囲んだ所（説明のために書いた例）を、合図として読まないように隠す。文字数は変えない。 */
function maskFences(text: string): { masked: string; restore: (s: string) => string } {
  const kept: string[] = [];
  const out: string[] = [];
  let open: { mark: string; lines: string[] } | null = null;
  const flush = () => {
    if (!open) return;
    kept.push(open.lines.join("\n"));
    out.push(`\u0000F${kept.length - 1}\u0000`);
    open = null;
  };
  // 1行ずつ見る：字下げした囲み・長い囲み（````）も囲みとして扱う。閉じていない囲みは、最後まで囲みと見る
  for (const line of text.split("\n")) {
    const m = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      open.lines.push(line);
      if (m && m[1][0] === open.mark[0] && m[1].length >= open.mark.length && line.trim() === m[1]) flush();
    } else if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      // 同じ行の中で閉じている物（```x```）は、囲みの始まりではない
      open = { mark: m[1], lines: [line] };
    } else {
      out.push(line);
    }
  }
  flush();
  return { masked: out.join("\n"), restore: (s) => s.replace(/\u0000F(\d+)\u0000/g, (_m, i: string) => kept[Number(i)] ?? "") };
}

export function parseLeadDirectives(text: string): LeadDirectives {
  // 囲みの外の合図だけを読む。合図の中に囲みがあるとき（確認の中身など）は、読んだあとで元に戻す
  const fences = maskFences(text);
  const d = parseMasked(fences.masked);
  const back = fences.restore;
  return {
    plain: back(d.plain),
    delegations: d.delegations.map((g) => ({ to: g.to, text: back(g.text) })),
    question: d.question === null ? null : back(d.question),
    approval: d.approval ? { ...d.approval, body: back(d.approval.body) } : null,
    reply: d.reply === null ? null : back(d.reply),
    done: d.done,
  };
}

const NAMES = ["依頼", "質問", "確認", "返事", "完了"];
const UNCLOSED = new RegExp(`${OPEN}\\s*(?:依頼|質問|確認|返事)\\s*(?:${COLON}[^\\]］\\n]*)?${CLOSE}[\\s\\S]*$`);

/** 書き終わる前に止めた返事から、合図を除いた文。閉じていない合図と、書きかけの合図の頭も、後ろごと除く。 */
export function unfinishedPlain(text: string): string {
  const fences = maskFences(text);
  const rest = parseMasked(fences.masked).plain.replace(UNCLOSED, "");
  const tail = /(\[\[?|［［?)([^[\]［］\n]*)[\]］]?$/.exec(rest);
  const name = tail?.[2].trim() ?? "";
  const cut = tail && (name ? tail[1].length === 2 && NAMES.some((n) => n.startsWith(name) || name.startsWith(n)) : !/[\]］]$/.test(tail[0]));
  return fences.restore(cut ? rest.slice(0, tail.index) : rest).trim();
}

function parseMasked(text: string): LeadDirectives {
  let rest = text;
  const delegations: Delegation[] = [];
  rest = rest.replace(block("依頼", true), (_m, to: string | undefined, body: string) => {
    const name = (to ?? "").trim();
    const t = body.trim();
    // 宛名が空でも捨てない（依頼を受ける AIに「誰に頼むのか」を言い直してもらう）
    if (t) delegations.push({ to: name || "（宛名なし）", text: t });
    return "";
  });

  let question: string | null = null;
  rest = rest.replace(block("質問", false), (_m, body: string) => {
    const t = body.trim();
    if (t && question === null) question = t;
    return "";
  });

  let approval: LeadDirectives["approval"] = null;
  rest = rest.replace(block("確認", true), (_m, title: string | undefined, body: string) => {
    if (approval !== null) return "";
    const fm = body.match(FILE_LINE);
    const file = fm ? fm[1].replace(/^[`"'「]+|[`"'」）)]+$/g, "").trim() || null : null;
    const clean = (fm ? body.replace(fm[0], "\n") : body).trim();
    approval = { title: (title ?? "").trim() || "確認のお願い", body: clean, file };
    return "";
  });

  let reply: string | null = null;
  rest = rest.replace(block("返事", false), (_m, body: string) => {
    const t = body.trim();
    if (t && reply === null) reply = t;
    return "";
  });

  const doneRe = new RegExp(`${OPEN}\\s*完了\\s*${CLOSE}`, "g");
  const done = doneRe.test(rest);
  rest = rest.replace(doneRe, "");

  return { plain: rest.replace(/\n{3,}/g, "\n\n").trim(), delegations, question, approval, reply, done };
}

/** 古い番号、部分一致、読み替えによる別の宛先への配送を許さない。 */
export function findStaffByAddress(office: Office, raw: string): Staff | null {
  const id = raw.trim();
  if (!id) return null;
  const targets = office.staff.filter((s) => agentAddress(s) === id);
  return targets.length === 1 && !targets[0].lead ? targets[0] : null;
}

function destinations(office: Office) {
  return office.staff.filter((s) => !s.lead && agentAddress(s)).map((s) => {
    const dept = taskKind(s);
    return `- ${agentName(office, s)}${dept ? `（${dept}）` : ""} 宛先ID: ${agentAddress(s)}`;
  }).join("\n");
}

function deptName(office: Office, s: Staff): string {
  return office.departments.find((d) => d.id === s.deptId)?.name ?? "";
}

/** その AI だけに足す決まり。画面に出せない動きをさせない。 */
const PROVIDER_RULES: Readonly<Record<string, string>> = {
  kimi: "- 選択肢を出して聞く道具は使わないでください（答えを返せません）。聞きたいことは、返事の文に書いてください。",
  qwen: "- 組み立てや試験など、終わりのあるコマンドは裏で動かさず、終わるまで待ってから返事を終えてください（後から届く結果は、利用者に見えません）。",
};
const providerRules = (staff: Staff) => Object.hasOwn(PROVIDER_RULES, staff.provider) ? [PROVIDER_RULES[staff.provider]] : [];

/** 依頼を受ける AIに渡す決まり（system prompt）。 */
export function leadSystemPrompt(office: Office, lead: Staff): string {
  const roster = destinations(office);
  return [
    `作業対象: ${office.name}${office.tagline ? `（${office.tagline}）` : ""}`,
    "利用者から仕事を受け、必要な作業をほかの AI に依頼し、報告をまとめて利用者に返してください。",
    "",
    "## 依頼できる AI と宛先ID",
    roster || "（依頼できる AI がないため、直接作業してください）",
    "",
    "## 進め方の決まり",
    "あなたの返事の中に、次の合図を書くと、UNICREW が処理します。合図を書いたら、その返事はそこで終えてください。",
    "",
    "1. ほかの AI に仕事を頼む（宛先IDを正確に転記。複数の依頼は同時に進む）",
    "[[依頼:宛先ID]]",
    "頼む内容。依頼先はこの文しか読めないので、目的・材料の場所・作る物・置き場所を省かずに書く。",
    "[[/依頼]]",
    "",
    "2. 利用者に聞く（1回に1つだけ。選びやすいように番号つきの案を出す）",
    "[[質問]]",
    "聞きたいこと",
    "理由: どの判断に必要かを1行で書く",
    "1. 選択肢の内容",
    "2. 選択肢の内容（ほかにもあれば1行に1つずつ番号を付ける）",
    "[[/質問]]",
    "",
    "3. できた物を利用者に見せて、OK をもらう",
    "[[確認:見せる物の名前]]",
    "何ができたかを短く。",
    "ファイル: 見せるファイルの場所（あれば1つ）",
    "[[/確認]]",
    "",
    "4. お客さんからの相談に、返事の下書きを出す（送るのは利用者です。あなたは送りません）",
    "[[返事]]",
    "お客さんにそのまま送れる文",
    "[[/返事]]",
    "",
    "5. 仕事が全部終わった",
    "[[完了]]",
    "",
    "- 依頼のあとは、報告が届くまで待ってください。",
    "- 利用者が決めること（方針・好み・お金・外に出すこと）は、勝手に決めずに質問か確認を出してください。",
    "- 依頼に適した AI に任せてください。小さな仕事で適した AI がなければ直接作業してください。",
    "- 合図の外に書いた文は、そのまま利用者に届きます。短く、何がどうなったかを書いてください。",
    "- 終わっていないこと・確かめていないことは、終わったように書かないでください。",
    ...providerRules(lead),
    "",
    "## あなたの仕事のやり方",
    lead.manual.trim() || "（特に決まりはありません）",
  ].join("\n");
}

/** AIに渡す決まり（system prompt）。 */
export function memberSystemPrompt(office: Office, staff: Staff, lead: Staff | null): string {
  const dept = deptName(office, staff);
  return [
    `作業対象: ${office.name}${office.tagline ? `（${office.tagline}）` : ""}${dept ? ` / ${dept}` : ""}`,
    `${lead ? `報告先: ${agentName(office, lead)}。` : ""}頼まれた仕事を、作業フォルダの中で最後までやってください。`,
    "",
    "## 決まり",
    "- 利用者には直接聞けません。分からないことは、自分で決めて進め、何をどう決めたかを報告に書いてください。",
    "- 最後の返事が、そのまま報告として届きます。次の3つを短く書いてください。①やったこと ②作った・直したファイルの場所 ③気になる点や、確かめていないこと",
    "- 頼まれていないことまで広げないでください。",
    "- 終わっていないこと・確かめていないことは、終わったように書かないでください。",
    ...providerRules(staff),
    "",
    "## あなたの仕事のやり方",
    staff.manual.trim() || "（特に決まりはありません）",
  ].join("\n");
}

/** AIへの依頼文。 */
export function delegationMessage(office: Office, lead: Staff, text: string): string {
  return `【${agentName(office, lead)}からの依頼】\n${text}`;
}

/** AIの報告をまとめて、依頼を受ける AIに渡す文。 */
export function reportsMessage(
  reports: { name: string; text: string; files: string[]; failed: boolean }[],
  note = "",
): string {
  const parts = reports.map((r) => {
    const files = r.files.length > 0 ? `\n作った・直したファイル:\n${r.files.map((f) => `- ${f}`).join("\n")}` : "";
    const head = r.failed ? `【${r.name}は途中で止まりました】` : `【${r.name}からの報告】`;
    return `${head}\n${r.text.trim() || "（報告の文がありませんでした）"}${files}`;
  });
  if (note) parts.push(note);
  return `${parts.join("\n\n")}\n\n次にやることを、進め方の決まりの合図で書いてください。`;
}

export function unknownStaffMessage(office: Office): string {
  return `宛先IDを確認できないため、その依頼は送っていません。別の宛先を推測せず、必要なら利用者に確認してください。現在の依頼先:\n${destinations(office) || "（なし）"}`;
}

/** お客さんからの相談を、依頼を受ける AIに渡す文。 */
export function inquiryMessage(text: string): string {
  return `【お客さんからの相談が届きました】\n${text}\n\n返事の下書きを作ってください（必要ならほかの AI に頼む）。できたら 返事の合図で書いてください。金額・日程・約束は、根拠があるものだけ書き、無ければ【要確認】と書いてください。`;
}
