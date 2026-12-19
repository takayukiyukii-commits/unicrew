import type { Message, Provider, Thread } from "./types";
import { loadUserCharacters } from "./characters";
import { containsManual, shareable } from "./office/shareable";
import { makeThreadTitleFromPrompt } from "./storage";
import { SIDE_TITLE, sideTitle } from "./side";

/**
 * 引き継ぎ・参照に入れない発言の番号。
 * - 外へ送るのを断った依頼（withheld）は、どの AI にも入れない。
 * - OpenCode に渡した依頼（openCode）と、それに対する OpenCode の返事は、OpenCode 以外の AI には入れない。
 *   OpenCode は PC の中で動くことがあり、外へ送る前には毎回確かめる。その確認は OpenCode に送ることへの答えで、ほかの AI に渡すことへの答えではない。
 *   印を外す時機に頼らないよう、利用者が許したあとも入れない（ほかの AI に見せたい文は、利用者が自分で書いて送る）。
 * - 印の無い古い依頼でも、OpenCode が参加者として答えていれば同じに扱う（この印ができる前に保存した会話）。
 *   お知らせ（notice）は返事ではないので、OpenCode が依頼を受け取った印には数えない。
 * - まだどの AI にも渡していない依頼（unsent）は、どの AI にも入れない。
 * toOpenCode は、渡す相手が OpenCode か。
 */
export function heldBack(messages: readonly Message[], toOpenCode: boolean): Set<string> {
  const held = new Set<string>();
  for (let start = 0; start < messages.length;) {
    // 1つの依頼と、次の依頼までの返事
    let end = start + 1;
    while (end < messages.length && messages[end].role !== "user") end++;
    const request = messages[start].role === "user" ? messages[start] : null;
    // 審判の OpenCode は、依頼そのものではなく参加者の発言を受け取る。審判の発言だけでは、依頼を OpenCode に渡したとは見ない
    const replies = messages.slice(request ? start + 1 : start, end)
      .filter((m) => m.provider === "opencode" && m.participantRole !== "moderator" && !m.notice);
    const kept = !toOpenCode && !!request && (!!request.openCode || replies.length > 0);
    if (request && (request.withheld || request.unsent || kept)) {
      held.add(request.id);
      if (!toOpenCode) for (const reply of replies) held.add(reply.id);
    }
    start = end;
  }
  return held;
}

/**
 * 自作のキャラクターに書いた個別の指示。返事にそのまま出た行を、ほかの AI に渡さないために比べる
 * （はじめから入っているキャラクターの指示は公開されているので比べない）。
 */
const manualsNow = () => ({ staff: loadUserCharacters().map((c) => ({ manual: c.systemPrompt ?? "" })) });

/** 担当への個別の指示と同じ行を含む返事か。保存する時に付けた印と、いまの自作のキャラクターの指示の両方で調べる。 */
export function quotesManual(m: Pick<Message, "role" | "content" | "privateQuote">, manuals = manualsNow()): boolean {
  return m.role === "assistant" && (!!m.privateQuote || containsManual(manuals, m.content));
}

/**
 * 前の版（0.10.0 まで）が保存した返事を、渡さずに伏せるか。to＝渡す相手の AI（その文を受け取る全員）。
 * この版は、返事を保存する時に、書いたキャラクターを控え（participantCharacterId）、個別の指示と比べて印を付ける。
 * 控えの無い返事は、保存した時に比べていない。その時の指示は、あとで書き換えていれば、もう比べられない。
 * そこで、控えの無い返事は、書いた AI と同じ AI にだけ渡す（相手が1人でも違う・相手が分からない・書いた AI が分からない、は渡さない）。
 * いま自作のキャラクターが1つも無くても同じ（消したキャラクターの指示は、もう比べられない。消したことは、返事をほかの AI に渡してよいという答えではない）。
 * OpenCode の返事は、相手が OpenCode でも渡さない。OpenCode は、利用者の設定で PC の中のモデルにも外のモデルにもつながり、
 * 名前が同じでも、返事を書いた時と同じ送り先だとは確かめられない。
 */
export function legacyHeld(m: Pick<Message, "role" | "provider" | "notice" | "participantCharacterId">, to: readonly Provider[]): boolean {
  if (m.role !== "assistant" || m.notice || m.participantCharacterId !== undefined) return false;
  // 書いた AI が分からない返事（provider が無い）は、どの相手とも一致しないので、相手が1人でもいればここで真になる
  return to.length === 0 || m.provider === "opencode" || to.some((provider) => provider !== m.provider);
}

/** 依頼に自動で添えた引用（ほかのペインの会話・控えた結論）と、利用者が書いた文の間に入る区切り（0.10.0 から同じ形）。 */
const OWN_MARK = "\n\n---\n\n[ユーザーからのメッセージ]\n";

/**
 * 利用者の依頼のうち、相手 to に引き継いでよい文。引用を除いた時は quoted が真。
 * 依頼に自動で添えた引用は、送った時の相手（quotedFor）に渡してよいかを調べて作ったもの。保存した依頼の本文には引用ごと残るので、
 * あとで別の AI に引き継ぐ時は、引用を除いて、利用者が自分で書いた文（own）だけにする（相手が1人でも違う・相手が分からない、は除く）。
 * 控えの無い依頼（前の版が保存したもの）は、本文に区切りがあれば、最後の区切りのあとだけにする（誰に宛てた引用かを確かめられない）。
 * この版は、引用を添えていない依頼にも空の控えを付ける（own は無い）。利用者が自分で区切りと同じ文を書いていても、本文の全部が利用者の文だと分かる。
 */
export function ownWords(m: Pick<Message, "content" | "quotedFor" | "own">, to: readonly Provider[]): { text: string; quoted: boolean } {
  if (m.quotedFor) {
    if (m.own === undefined) return { text: m.content, quoted: false };
    const same = to.length > 0 && to.every((provider) => m.quotedFor!.includes(provider));
    return same ? { text: m.content, quoted: false } : { text: m.own ?? "", quoted: true };
  }
  const at = m.content.lastIndexOf(OWN_MARK);
  return at < 0 ? { text: m.content, quoted: false } : { text: m.content.slice(at + OWN_MARK.length), quoted: true };
}

/** 担当への個別の指示と同じ行を含む発言の代わりに、会議のほかの人に渡す1行（AI に渡す文なので、画面の言語では変えない）。 */
export const PRIVATE_STATEMENT = "（担当への個別の指示と同じ行を含む発言のため、渡していません）";

/**
 * 会議で、ほかの人や審判に渡す発言の本文。
 * 伏せるのは本文だけ。冒頭の [合意] は会議の決まりの印（アプリが AI に頼んだ書き方）なので残す。消すと、全員が合意していても次の巡へ進んでしまう。
 */
export const relayed = (m: Pick<Message, "role" | "content" | "privateQuote">) => !quotesManual(m) ? m.content
  : m.content.trim().startsWith("[合意]") ? `[合意] ${PRIVATE_STATEMENT}` : PRIVATE_STATEMENT;

/**
 * 引き継ぎに入れる本文。別の AI へ自動で渡るので、外へ送ってよいと答えていない依頼（とその OpenCode の返事）、
 * まだ渡していない依頼、担当への個別の指示と同じ行を含む返事、鍵などを含むかもしれない発言は入れない
 * （発言の全体で調べてから切る）。held は heldBack の結果。
 */
function carried(m: Message, max: number, held: ReadonlySet<string>, manuals = manualsNow(), to: readonly Provider[] = []): string {
  if (m.withheld) return "（外へ送ってよいと答えていない依頼のため、引き継いでいません）";
  if (m.unsent) return "（AI に渡していない依頼のため、引き継いでいません）";
  if (held.has(m.id)) return m.role === "user" ? "（OpenCode に渡した依頼のため、ほかの AI には引き継いでいません）"
    : "（OpenCode の返事のため、ほかの AI には引き継いでいません）";
  if (m.content.trim() && !shareable(m.content, Number.MAX_SAFE_INTEGER)) return "（鍵などを含む可能性がある発言のため、引き継いでいません）";
  if (quotesManual(m, manuals)) return "（担当への個別の指示と同じ行を含む返事のため、引き継いでいません）";
  if (legacyHeld(m, to)) return "（前の版で保存した返事のため、引き継いでいません）";
  // 依頼に自動で添えた引用は、引用した時の相手にだけ渡す
  const { text, quoted } = m.role === "user" ? ownWords(m, to) : { text: m.content, quoted: false };
  // 文字の途中で切らない
  const body = text.length > max ? text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "") + "…（省略）" : text;
  return quoted ? `（この依頼に自動で添えた、ほかの会話からの引用は、引き継いでいません）\n${body}` : body;
}

/** OpenCode が依頼を受け取る会話と、その脇の相談を、ほかの AI への参照に入れないときに書く1行。 */
export const GUARDED_NOTE = "（OpenCode が関わる会話か、元の会話を確かめられないサイドチャットのため、ほかの AI への参照には入れていません）";

/**
 * ほかの AI への参照に入れない会話の番号。direct（OpenCode が依頼を受け取る会話か）に当たる会話と、その脇の相談（孫も）。
 * 脇の相談には、元の会話の発言を引用した返事が残る。元の会話がもう無い脇の相談も、確かめられないので入れない。
 */
export function guardedIds(threads: readonly Thread[], direct: (thread: Thread) => boolean): Set<string> {
  const byId = new Map(threads.map((t) => [t.id, t]));
  const guarded = (start: Thread) => {
    const seen = new Set<string>();
    for (let t = start; ;) {
      if (seen.has(t.id) || direct(t)) return true;
      seen.add(t.id);
      if (!t.parentId) return false;
      const parent = byId.get(t.parentId);
      if (!parent) return true;
      t = parent;
    }
  };
  return new Set(threads.filter(guarded).map((t) => t.id));
}

const NONE: ReadonlySet<string> = new Set();

/**
 * いま保存されている会話の「断った印」を、送り始めた時の発言一覧に重ねる。
 * 会議の続きなどは送り始めた時の一覧を持ち回るので、印が付く前の一覧のまま引き継ぎを作らない。
 */
export function withLatestMarks(messages: Message[], latest: readonly Message[] | undefined): Message[] {
  const refused = new Set(latest?.filter((m) => m.withheld).map((m) => m.id));
  // OpenCode に渡した印も、付いているほうに合わせる
  const kept = new Set(latest?.filter((m) => m.openCode).map((m) => m.id));
  if (refused.size === 0 && kept.size === 0) return messages;
  return messages.map((m): Message => {
    const withheld = refused.has(m.id) && !m.withheld;
    const openCode = kept.has(m.id) && !m.openCode;
    return withheld || openCode ? { ...m, ...(withheld ? { withheld: true as const } : {}), ...(openCode ? { openCode: true as const } : {}) } : m;
  });
}

/**
 * 外へ送るのを断った依頼に印を付ける。id は、その依頼を渡したときの発言の番号
 * （同じ会話にあとから別の記録が入っても、断った依頼そのものに付ける）。
 * その番号の利用者の発言が無ければ、何も変えない（別の発言には付けない）。
 */
export function withholdRequest<T extends { messages: Message[] }>(thread: T, id: string): T {
  const index = thread.messages.findIndex((message) => message.id === id && message.role === "user");
  const message = thread.messages[index];
  if (!message || message.withheld) return thread;
  const messages = thread.messages.slice();
  messages[index] = { ...message, withheld: true };
  return { ...thread, messages };
}

/**
 * 依頼に、OpenCode のどちらの AI に渡したかを控える（here＝この PC の中の AI）。
 * PC の中の AI に渡した控えは、同じ依頼をあとで外の AI にも渡した時にも消さない。
 */
export function placed<T extends { messages: Message[] }>(thread: T, id: string, here: boolean): T {
  const index = thread.messages.findIndex((message) => message.id === id && message.role === "user");
  const message = thread.messages[index];
  if (!message || message.onThisPc === true || message.onThisPc === here) return thread;
  const messages = thread.messages.slice();
  messages[index] = { ...message, onThisPc: here };
  return { ...thread, messages };
}

/**
 * 会話に、この PC の中の AI（OpenCode）と交わしたやり取りがあるか（確かめられないものも、あるとみなす）。
 * あるとみなすもの：PC の中の AI に渡した依頼・PC の中の AI が書いた返事（onThisPc が true）と、どちらの AI が書いたかを控えていない OpenCode の返事。
 * 控えの無い返事は、前の版が保存したもの（participantCharacterId が無い）なら失敗の行も数える（前の版の依頼には控えが無く、返事の行だけが手がかり）。
 * この版の失敗の行（起動できなかった・会話を開けなかった）は、AI と何も交わしていないので数えない。
 * OpenCode は、利用者の設定しだいで PC の外の AI にもつながる。あるとみなした会話は、OpenCode を新しく始める時に、
 * 答えるのが PC の中の AI だと確かめられなければ依頼を渡さない（引き継ぎの文は最初の依頼に入る。確認なしに外へ出さない）。
 */
export function keptOnThisPc(messages: readonly Pick<Message, "role" | "provider" | "notice" | "failed" | "participantCharacterId" | "onThisPc">[]): boolean {
  return messages.some((m) => m.onThisPc === true || (m.onThisPc === undefined && m.role === "assistant" && m.provider === "opencode" && !m.notice
    && (m.participantCharacterId === undefined || !m.failed)));
}

/** 依頼を最初の1人に渡せた。「まだ渡していない」の印を外す。 */
export function delivered<T extends { messages: Message[] }>(thread: T, id: string): T {
  const index = thread.messages.findIndex((message) => message.id === id && message.role === "user");
  const message = thread.messages[index];
  if (!message?.unsent) return thread;
  const messages = thread.messages.slice();
  messages[index] = { ...message, unsent: undefined };
  return { ...thread, messages };
}

/** 利用者が「外へ送ってよい」と許した依頼の印を外す。 */
export function releaseRequest<T extends { messages: Message[] }>(thread: T, id: string): T {
  const index = thread.messages.findIndex((message) => message.id === id && message.role === "user");
  const message = thread.messages[index];
  if (!message?.withheld) return thread;
  const messages = thread.messages.slice();
  messages[index] = { ...message, withheld: undefined };
  return { ...thread, messages };
}

/**
 * 「前のチャット」が AI に渡す文（会議・中立審判・会話の引き継ぎ・他ペインの参照）。
 * AI への指示なので、画面の言語では変えない。
 */

/**
 * N-way対応の議論ラウンドプロンプト。
 *
 * 自分以外の参加者の発言を全部見せて、各員の良い点・改善点・統合案を求める。
 */
export function buildConferencePromptNway(
  others: { name: string; text: string }[],
): string {
  const blocks = others
    .map((o, i) => `## ${i + 1}. ${o.name}\n${o.text}`)
    .join("\n\n");
  return `# 会議モード（議論ラウンド）
他の参加者は次のように回答しました：

${blocks}

---
これを踏まえて、あなたの立場で：
1. 各参加者の良い点を1〜2行で評価
2. 改善・補足できる点があれば具体的に提示
3. 統合的な改善案を簡潔に提示

完全に同意してそれ以上改善する必要がないと判断した場合は、回答の冒頭に「[合意]」と書いてください。`;
}

/**
 * 中立審判（moderator）への入力プロンプト。
 *
 * 各ラウンド終了時に、参加者の発言を全部見せて合意度・残論点・推奨アクションを
 * JSONで返してもらう。Phase 2機能。
 */
export function buildModeratorPrompt(
  round: number,
  participantTexts: { name: string; text: string }[],
): string {
  const blocks = participantTexts
    .map((p, i) => `## ${i + 1}. ${p.name}\n${p.text}`)
    .join("\n\n");
  return `# 中立審判ラウンド ${round + 1}
あなたはこの議論の中立審判です。各参加者に肩入れせず、第三者として議論を評価してください。

各参加者の最新発言:

${blocks}

---
以下のJSONフォーマット**のみ**で返答してください（前置き・説明・コードフェンス禁止）：

\`\`\`
{
  "agreementScore": <0-100の整数。100=完全合意>,
  "openIssues": [<まだ解決していない論点の配列。string[]>],
  "recommendedActions": [<次のラウンドで議論すべき推奨アクション。string[]>],
  "summary": "<2-3行でこのラウンドの総括>"
}
\`\`\``;
}

/**
 * 議論終了時の議事録生成プロンプト（中立審判向け）。
 * タスク・決定・保留事項に分離させる。
 */
export function buildModeratorMinutesPrompt(
  participantTexts: { name: string; text: string }[],
): string {
  const blocks = participantTexts
    .map((p, i) => `## ${i + 1}. ${p.name}\n${p.text}`)
    .join("\n\n");
  return `# 議論クロージング：議事録
議論が終了しました。以下を踏まえて議事録を作成してください。

最終ラウンドの各参加者発言:

${blocks}

---
以下のJSONフォーマット**のみ**で返答してください（前置き・説明・コードフェンス禁止）：

\`\`\`
{
  "agreementScore": 100,
  "openIssues": [],
  "recommendedActions": [],
  "summary": "<議論全体の総括3-5行>",
  "minutes": {
    "decisions": [<合意事項の配列>],
    "tasks": [<具体的タスクの配列。担当者が明確ならカッコで>],
    "parking": [<保留事項の配列>]
  }
}
\`\`\``;
}

/**
 * AI 切替時に「これまでの会話履歴」として systemPrompt に注入する文脈ブロックを組み立てる。
 * 直近 maxExchanges 往復を [ユーザー] / [アシスタント] でラベル付け、各メッセージは長さで切る。
 *
 * @param maxExchanges 何往復ぶん拾うか（user+assistant を1往復として概算）
 */
export function buildConversationHistoryContext(
  messages: Message[],
  maxExchanges = 5,
  /** 渡す相手が OpenCode か。OpenCode 以外には、OpenCode に渡した依頼とその返事を入れない。 */
  toOpenCode = false,
  /** 渡す相手の AI。前の版が保存した返事は、書いた AI と同じ相手にだけ渡す（legacyHeld）。 */
  to: readonly Provider[] = [],
): string {
  if (messages.length === 0) return "";
  const held = heldBack(messages, toOpenCode);
  const manuals = manualsNow();
  // 最後の N 往復ぶん（user + assistant ペア × N = 2N メッセージ）。
  // 単独に偏っても上限内に収まれば全部拾うため slice 末尾参照。
  const recent = messages.slice(-maxExchanges * 2);
  const lines: string[] = [
    "## このスレッドの直近の会話",
    "",
    "別の AI（または別キャラ）が応答した分も含まれます。前回までの文脈を踏まえて続きを対応してください。",
    "",
  ];
  for (const m of recent) {
    if (m.role === "user") {
      lines.push("[ユーザー]");
    } else {
      const provider = m.provider ?? "claude";
      lines.push(`[アシスタント・${provider}]`);
    }
    // 各メッセージは 2000 文字でカット（context bloat 抑制）
    lines.push(carried(m, 2000, held, manuals, to));
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * 「他ペインの直近の会話」を参考情報として組み立てる。
 * 自分のペイン以外の thread を、最大 maxExchangesPerPane 往復ぶん含める。
 */
export function buildPeekOtherPanesContext(
  currentThreadId: string,
  paneThreadIds: readonly string[],
  threads: Thread[],
  maxExchangesPerPane = 3,
  /**
   * OpenCode が依頼を受け取る会話の番号。その会話は、動いているかどうかによらず、名前も発言も入れない
   * （OpenCode は外へ送る前に毎回確かめる。その確認を通らない道で、ほかの AI へ中身を渡さない）。
   */
  guarded: ReadonlySet<string> = NONE,
  /** この参照を受け取る AI（いまの会話の全員）。前の版が保存した返事は、全員が書いた AI と同じ時だけ入れる（legacyHeld）。 */
  to: readonly Provider[] = [],
): string {
  const otherThreads = paneThreadIds
    .filter((id) => id !== currentThreadId)
    .map((id) => threads.find((t) => t.id === id))
    .filter((t): t is Thread => !!t && t.messages.length > 0);
  if (otherThreads.length === 0) return "";
  const manuals = manualsNow();
  // 名前を出してよい会話：OpenCode の会話でなく、断った依頼が無く、名前に鍵などの形が無い。
  // 自動で付いた名前は、最初の依頼から付く。前の版は、自動で添えた引用（ほかのペインの会話・控えた結論）ごとの本文から付けていたので、引用の中身が名前になっていることがある。
  // 最初の依頼に引用があり、名前が「利用者が自分で書いた文から付く名前」と違う時は、名前を出さない（名前は、引用を受け取っていない AI にも渡る）
  // 前の版は、名前が既定（新しい会話）のままの間、依頼のたびに付け直していた。最初の依頼から付いた名前が既定と同じだと、次の依頼から付く。
  // 名前が既定から変わった依頼までのどれかに引用があり、名前が、その依頼の自分で書いた文から付く名前と違う時は出さない（第21回 監査）
  const fromQuote = (t: Thread) => {
    if (t.titleEdited) return false;
    let quotedSoFar = false;
    for (const m of t.messages) {
      if (m.role !== "user") continue;
      const { text, quoted } = ownWords(m, []);
      quotedSoFar ||= quoted;
      // 名前を付けた文で見る：この版の依頼（控え quotedFor がある）は自分で書いた文から、前の版の依頼は本文から名前が付いた（第22回 監査 LOW）
      const fixed = makeThreadTitleFromPrompt(m.quotedFor ? text : m.content) !== "新しい会話";
      if (fixed) return quotedSoFar && t.title !== makeThreadTitleFromPrompt(text);
    }
    return false;
  };
  // サイドチャットは、名前を自分で直せない（作った時から titleEdited）。前の版は、質問の無いサイドに親の名前を写していた。
  // 自分の最初の依頼から付いた名前と、質問の無い時の決まった名前だけを出す（親の名前を写した物・利用者が直した物は見分けられないので出さない）
  const ownSideTitle = (t: Thread) => {
    if (t.kind !== "side") return true;
    const first = t.messages.find((m) => m.role === "user");
    return t.title === SIDE_TITLE || (!!first && t.title === sideTitle(ownWords(first, []).text));
  };
  const named = (t: Thread) => !!t.title && !guarded.has(t.id) && heldBack(t.messages, false).size === 0
    && shareable(t.title, Number.MAX_SAFE_INTEGER) && !fromQuote(t) && ownSideTitle(t);
  const blocks = otherThreads.map((t) => {
    if (guarded.has(t.id)) return `### ペイン「（無題）」\n\n${GUARDED_NOTE}`;
    // 参照は、いまの会話のどの AI にも渡る。OpenCode に渡した依頼とその返事は入れない
    const held = heldBack(t.messages, false);
    const recent = t.messages.slice(-maxExchangesPerPane * 2);
    const messageBlock = recent
      .map((m) => {
        const speaker =
          m.role === "user"
            ? "[ユーザー]"
            : `[${m.provider ?? "AI"}]`;
        return `${speaker}\n${carried(m, 1500, held, manuals, to)}`;
      })
      .join("\n\n");
    // 会話の名前は最初の依頼から付く。脇の相談の名前は、元の会話の名前を写していることがある。元の会話の名前を出せないとき（元の会話がもう無いときも）は、脇の相談の名前も出さない。
    const parent = t.parentId ? threads.find((x) => x.id === t.parentId) : undefined;
    const title = named(t) && (!t.parentId || (!!parent && named(parent))) ? t.title : "（無題）";
    return `### ペイン「${title}」\n\n${messageBlock}`;
  });
  return [
    "## 他ペインの直近の会話（参考情報）",
    "",
    "ユーザーは今このペインで質問していますが、他のペインで進行中の会話も渡されています。回答時にコンテキストとして使ってよい。引用する場合はどのペインの誰の発言か明示してください。",
    "",
    blocks.join("\n\n"),
  ].join("\n");
}
