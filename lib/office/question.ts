/** 旧形式の質問や解釈できない行も必ず本文に残す。 */
export function questionParts(text: string) {
  const lines = text.split(/\r?\n/);
  const why = lines.findIndex((line) => /^(?:理由|Reason|Why)[:：]\s*\S/i.test(line));
  const reason = why === -1 ? "" : lines.splice(why, 1)[0].replace(/^[^:：]+[:：]\s*/, "");
  const options = lines.map((line) => line.trim()).filter((s) => /^[1-9](?:[.]\s+|[．、)]\s*)\S/.test(s));
  const choices = options.length > 1 && options.every((s, i) => s[0] === String(i + 1)) ? options : [];
  return { body: lines.join("\n").trim() || text, reason, choices };
}
