// 入力欄の実体に結びつける。同じ表示名の別の端末や、再起動した端末には渡さない。
type Paste = (text: string) => boolean;
const targets = new WeakMap<HTMLTextAreaElement, Paste>();

export function registerTerminalVoice(element: HTMLTextAreaElement, paste: Paste) {
  targets.set(element, paste);
  return () => {
    if (targets.get(element) === paste) targets.delete(element);
  };
}

export function terminalVoiceTarget(element: HTMLTextAreaElement) {
  const paste = targets.get(element);
  if (!paste) return;
  return (text: string) => element.isConnected && targets.get(element) === paste && paste(text);
}
