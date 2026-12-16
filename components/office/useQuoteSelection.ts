import { useSyncExternalStore, type RefObject } from "react";

function passage(node: Node | null) {
  return (node instanceof Element ? node : node?.parentElement)?.closest("[data-quote-text]");
}

// 手前の会話と並べた履歴で、同じ一つの選択を参照する。複数の発言をまたいだ選択は使わない。
export function useQuoteSelection(log: RefObject<HTMLDivElement | null>) {
  const listen = (refresh: () => void) => {
    const owner = log.current?.ownerDocument ?? document;
    owner.addEventListener("selectionchange", refresh);
    return () => owner.removeEventListener("selectionchange", refresh);
  };
  const read = () => {
    const selection = log.current?.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return "";
    const block = passage(selection.anchorNode);
    return block && log.current?.contains(block) && block === passage(selection.focusNode)
      ? selection.toString().trim() : "";
  };
  const value = useSyncExternalStore(listen, read, () => "");
  return { value, current: () => value && value === read() };
}
