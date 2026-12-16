import type { Message, Thread } from "./types";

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
): string {
  if (messages.length === 0) return "";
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
    const text = m.content.length > 2000 ? m.content.slice(0, 2000) + "…（省略）" : m.content;
    lines.push(text);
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
): string {
  const otherThreads = paneThreadIds
    .filter((id) => id !== currentThreadId)
    .map((id) => threads.find((t) => t.id === id))
    .filter((t): t is Thread => !!t && t.messages.length > 0);
  if (otherThreads.length === 0) return "";
  const blocks = otherThreads.map((t) => {
    const recent = t.messages.slice(-maxExchangesPerPane * 2);
    const messageBlock = recent
      .map((m) => {
        const speaker =
          m.role === "user"
            ? "[ユーザー]"
            : `[${m.provider ?? "AI"}]`;
        const text =
          m.content.length > 1500 ? m.content.slice(0, 1500) + "…（省略）" : m.content;
        return `${speaker}\n${text}`;
      })
      .join("\n\n");
    return `### ペイン「${t.title || "（無題）"}」\n\n${messageBlock}`;
  });
  return [
    "## 他ペインの直近の会話（参考情報）",
    "",
    "ユーザーは今このペインで質問していますが、他のペインで進行中の会話も渡されています。回答時にコンテキストとして使ってよい。引用する場合はどのペインの誰の発言か明示してください。",
    "",
    blocks.join("\n\n"),
  ].join("\n");
}
