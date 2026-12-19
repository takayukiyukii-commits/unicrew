export const composerCommands = ["model", "side", "btw", "clear", "compact", "goal"] as const;
export type ComposerCommand = (typeof composerCommands)[number];

// 文頭だけで受け付ける。絶対パスや本文中の例は対象外。部分一致は名前を入力中だけ。
export function commandInput(value: string) {
  const match = /^\/([a-z]*)(\s[\s\S]*)?$/i.exec(value.trimStart());
  if (!match) return;
  const name = match[1].toLowerCase();
  // 待ち列で送信前に末尾の空白を落とした後も、操作かどうかの判定を揃える。
  const body = match[2]?.trimStart() ?? "";
  const choices = composerCommands.filter((command) => body ? command === name : command.startsWith(name));
  if (!choices.length) return;
  return { choices, body, selecting: !body };
}
