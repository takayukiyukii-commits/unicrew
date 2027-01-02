import { anyWaiting, askLive } from "./asks";
import { isActive, pendingStaff } from "./jobs";
import { INQUIRY_HEAD, inquiryMessage } from "./protocol";
import type { Inquiry, LeadTurn, OfficeAsk, OfficeReport, OfficeRun } from "./types";

/**
 * 相談の受け箱と、取りまとめ役の番の結び付き（2027-01-02）。
 *
 * 返事の下書きは、その相談だけを扱った番の返事にだけ付ける。「いちばん古い未回答」・同じ仕事・本文の一致から当てると、
 * 止めた・失敗した・合図が無かった相談の欄に、ほかのお客さんへの返事が入る。言い切れない下書きは、どの欄にも付けず別の1件にする。
 * その相談の番と言い切れるのは、渡した物が次のどれかだけのとき：
 * - 相談の文そのもの（1つの番に1件だけ渡す）
 * - その相談の番で AI が書いた質問への答え
 * - その相談の番で頼んだ担当の報告
 * - その相談の番に続けて、アプリが送る知らせ
 * 利用者が会話に書いた文は、どのお客さんの話かをアプリでは決められないので、その番の下書きは付けない。
 * 結び付きはその場だけの記録で、保存しない。開き直したあとは、下書きの無い相談を「届いていません」と出す。
 */

/** 受け箱に残す数（新しいものから）。下書きを待っている相談は、これを超えても外さない。 */
const MAX_INBOX = 30;

/** 下書きを待っている相談（預かった順）。 */
export type InquiryLink = {
  /** 受け箱（inbox）の番号 */
  id: string;
  /** その相談の番と言い切れた番：いちばん新しい番と、まだ答えを渡し終えていない質問を書いた番。無ければ順番待ち */
  turns?: string[];
  /** その相談の番で依頼を出した担当（担当ごとに、最後の依頼だけを見る。止めた依頼は、あとから続きを頼める） */
  helpers?: string[];
  /** その依頼から届いた報告の番号。渡した番が終わるまで持つ（同じ担当の次の報告とも、止めた番から戻った報告とも、番号で見分ける） */
  reports?: string[];
  /** 取りまとめ役の最後の番が、この相談の番だった */
  last?: true;
  /** この相談の物を、ほかの物と一緒に渡した番（下書きは付けない。「書いています」と出すためだけに持つ） */
  mixed?: string;
};

/** 取りまとめ役へ送る番の中身 */
export type TurnContents = {
  text: string;
  /** 利用者が会話に書いた文（質問への答えではない）が入っているか */
  chat: boolean;
  /** 前の番に続けてアプリが送る知らせが入っているか */
  follows: boolean;
  /** 一緒に渡す担当の報告（宛先の分からない依頼・直接の依頼の控えも含む） */
  reports: OfficeReport[];
};

/** その番を、自分の番として持っている相談 */
function ownerOf(run: OfficeRun, turn: string | undefined): InquiryLink | undefined {
  return turn === undefined ? undefined : run.inquiries?.find((x) => x.turns?.includes(turn));
}

/** その報告が、どの相談のための調べ物か（利用者が担当に直接頼んだ文の控えと、その報告は、どのお客さんの話か分からないので結び付けない）。 */
function reportFor(run: OfficeRun, report: OfficeReport): InquiryLink | undefined {
  return run.inquiries?.find((x) => !!report.id && x.reports?.includes(report.id));
}

/** その相談のための報告が、渡されるのを待っているか（止めた仕事に残した報告は、続きを頼むまで渡らないので数えない） */
function reported(run: OfficeRun, link: InquiryLink): boolean {
  return run.reports.some((r) => !!r.id && !!link.reports?.includes(r.id) && (!r.job || !!run.jobs?.some((j) => j.id === r.job && isActive(j))));
}

/** その相談の番で AI が書いた質問・確認で、まだ答えを渡し終えていないもの（届いたか分からない答えは、利用者が送り直せる） */
function asksOf(run: OfficeRun, link: InquiryLink): OfficeAsk[] {
  return run.asks?.filter((a) => a.turn !== undefined && !!link.turns?.includes(a.turn) && a.state !== "unassigned" && a.state !== "closed") ?? [];
}

/** これから下書きが届く道があるか：順番待ち・いま進めている番・答えを待つ質問（これから渡す答え）・作業中の担当の報告 */
function due(run: OfficeRun, link: InquiryLink): boolean {
  if (!link.turns) return true;
  const now = run.leadTurn?.id;
  // 止めたあとに残った答えは、利用者が次に話しかけるまで渡らない
  const moving = run.busy || anyWaiting(run);
  return (now !== undefined && (link.mixed === now || link.turns.includes(now))) ||
    asksOf(run, link).some((a) => a.state !== "unknown" && askLive(run, a) && (a.state !== "answered" || moving)) ||
    !!link.helpers?.some((id) => pendingStaff(run).includes(id)) || (moving && !run.holdDelivery && reported(run, link));
}

/** 受け箱の先頭に足す。あふれたら古いものから外すが、いま書いた下書きの行（filled）と、まだ下書きが届く相談は残す（外すと、届いた下書きの付け先が無くなる）。 */
function put(run: OfficeRun, rows: Inquiry[], filled?: string): OfficeRun {
  if (!rows.length) return run;
  const waits = new Set(run.inquiries?.filter((x) => due(run, x)).map((x) => x.id));
  const kept = (q: Inquiry) => rows.includes(q) || q.id === filled || waits.has(q.id);
  const inbox = [...rows, ...run.inbox];
  let room = MAX_INBOX - inbox.filter(kept).length;
  return { ...run, inbox: inbox.filter((q) => kept(q) || room-- > 0) };
}

/** 届いた相談を受け箱に入れ、順番待ちにする。 */
export function addInquiry(run: OfficeRun, q: Inquiry): OfficeRun {
  return put({ ...run, inquiries: [...(run.inquiries ?? []), { id: q.id }] }, [q]);
}

/** 1つの番で渡す分。相談は、ほかの指示とも次の相談とも混ぜずに1件だけ渡す（順番は変えない）。 */
export function oneTurn(pending: string[]): string[] {
  const at = pending.findIndex((text) => text.startsWith(INQUIRY_HEAD));
  return at < 0 ? pending : pending.slice(0, at || 1);
}

/** 1つの番で渡す答え。別の相談についての質問への答えは、次の番に回す。 */
export function oneMatter(run: OfficeRun, answers: OfficeAsk[]): OfficeAsk[] {
  return answers.filter((a) => ownerOf(run, a.turn) === ownerOf(run, answers[0].turn));
}

/** その答えと一緒に渡してよい報告か。別の相談のための調べ物の報告は、次の番に回す。 */
export function sameMatter(run: OfficeRun, answers: OfficeAsk[], reports: OfficeReport[]): boolean {
  return !answers.length || reports.every((r) => reportFor(run, r) === ownerOf(run, answers[0].turn));
}

/** 取りまとめ役へ送る番が、どの相談の番かを決めて結び付ける。 */
export function linkInquiry(run: OfficeRun, turn: LeadTurn, sent: TurnContents): OfficeRun {
  const links = run.inquiries;
  if (!links?.length) return run;
  const handed = links.find((x) => !x.turns && run.inbox.some((q) => q.id === x.id && sent.text === inquiryMessage(q.text)));
  // 渡す物のそれぞれが、どの相談の物か（undefined＝相談と関係が無い・言い切れない）
  const about = [
    ...(handed ? [handed] : []),
    ...(sent.chat ? [undefined] : []),
    ...(turn.answers ?? []).map((id) => ownerOf(run, run.asks?.find((a) => a.id === id)?.turn)),
    ...sent.reports.map((r) => reportFor(run, r)),
    ...(sent.follows ? [links.find((x) => x.last)] : []),
  ];
  const mine = about.every((x) => x === about[0]) ? about[0] : undefined;
  return { ...run, inquiries: links.flatMap((x): InquiryLink[] => {
    if (!x.turns && x !== handed) return [x];
    const asked = [...new Set(asksOf(run, x).map((a) => a.turn!))];
    const reports = x.reports?.filter((id) => turn.results.includes(id) || run.reports.some((r) => r.id === id));
    const kept = { id: x.id, turns: asked, ...(x.helpers?.length ? { helpers: x.helpers } : {}), ...(reports?.length ? { reports } : {}) };
    if (x === mine) return [{ ...kept, turns: [...asked.filter((id) => id !== turn.id), turn.id], last: true }];
    if (about.includes(x)) return [{ ...kept, mixed: turn.id }];
    // 答えを待つ質問も、依頼を出した担当も、渡していない報告も無い相談は、もう下書きが届かないので外す
    return asked.length || kept.helpers || kept.reports ? [kept] : [];
  }) };
}

/**
 * 担当に依頼を出した：その報告を読む番が、どの相談の番かをたどれるように覚える。
 * turn＝依頼を書いた取りまとめ役の番（利用者が頼んだときは無い）／again＝その担当の最後の依頼を、続きから頼んだ
 */
export function noteHelper(run: OfficeRun, staffId: string, turn?: string, again = false): OfficeRun {
  if (!run.inquiries?.length) return run;
  const before = run.inquiries.find((x) => x.helpers?.includes(staffId));
  const owner = ownerOf(run, turn);
  // 別の相談の番で続きを頼んだ依頼は、どちらの相談の調べ物か言い切れない
  const mine = !again ? owner : turn === undefined || owner === before ? before : undefined;
  if (mine === before) return run;
  return { ...run, inquiries: run.inquiries.map((x) => {
    if (x === mine) return { ...x, helpers: [...(x.helpers ?? []), staffId] };
    return x === before ? { ...x, helpers: x.helpers!.filter((id) => id !== staffId) } : x;
  }) };
}

/**
 * 報告が届いた（run.reports の最後の1件）：どの相談のための調べ物かを、報告の番号で覚える。
 * turn＝宛先の分からない依頼を書いた番（担当の報告ではなく、アプリがその番に返す知らせ）
 */
export function noteReport(run: OfficeRun, turn?: string): OfficeRun {
  const report = run.reports[run.reports.length - 1];
  const mine = turn === undefined ? run.inquiries?.find((x) => x.helpers?.includes(report.staffId)) : ownerOf(run, turn);
  return mine && report.id ? { ...run, inquiries: run.inquiries!.map((x) => (x === mine ? { ...x, reports: [...(x.reports ?? []), report.id!] } : x)) } : run;
}

/**
 * 返事の下書きを、この番の相談の欄に付ける。言い切れない下書きは、相談の文の無い別の1件にする。捨てる下書きは無い。
 * 欄がもう埋まっているとき（同じ相談への2つ目の下書き）は、同じ相談の文を付けた別の1件にする。
 */
export function attachReplies(run: OfficeRun, replies: string[], at: number, newId: () => string, turn?: LeadTurn): OfficeRun {
  const link = ownerOf(run, turn?.id);
  const row = link && run.inbox.find((q) => q.id === link.id);
  // 1つの返事に下書きが2つ以上あり、下書きの無い相談がほかにもあれば、そのお客さんの分かもしれない
  const mine = row && (replies.length === 1 || !run.inbox.some((q) => q !== row && q.reply === null && !run.inquiries!.some((x) => x.id === q.id && !x.turns))) ? row : undefined;
  const filled = mine?.reply === null ? mine.id : undefined;
  if (filled) run = { ...run, inbox: run.inbox.map((q) => (q.id === filled ? { ...q, reply: replies[0], replyAt: at } : q)) };
  return put(run, replies.slice(filled ? 1 : 0).map((reply) => ({ id: newId(), text: mine?.text ?? "", at: mine?.at ?? at, reply, replyAt: at })), filled);
}

/** 預かった文を渡さないことにした（停止・開き直し・預かりがいっぱい）：順番待ちの相談も外す。 */
export function dropQueued(run: OfficeRun, last = false): OfficeRun {
  const queued = run.inquiries?.filter((x) => !x.turns);
  if (!queued?.length) return run;
  const gone = new Set(last ? queued.slice(-1) : queued);
  return { ...run, inquiries: run.inquiries!.filter((x) => !gone.has(x)) };
}

/** 下書きの無い相談が、いまどうなっているか：順番待ち・書いている・届かないまま終わった。 */
export function inquiryState(run: OfficeRun, q: Inquiry): "queued" | "writing" | "missing" {
  const link = run.inquiries?.find((x) => x.id === q.id);
  return !link || !due(run, link) ? "missing" : link.turns ? "writing" : "queued";
}

/** まだ下書きを待っている相談（順番待ち・書いている）の数。 */
export function openInquiries(run: OfficeRun): number {
  return run.inbox.filter((q) => q.reply === null && inquiryState(run, q) !== "missing").length;
}
