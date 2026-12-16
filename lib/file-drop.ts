/** 文字やリンクではなく、ファイルを運んでいるか。 */
export function hasFiles(data: DataTransfer | null | undefined) {
  return Array.from(data?.types ?? []).includes("Files");
}

/**
 * 受け取る場所の外にファイルを落とすと、画面がそのファイルの表示に切り替わって会話が消える。それだけを止める。
 * 先に受け取った場所（defaultPrevented）と、ファイルを選ぶ欄には触らない。
 */
export function keepDroppedFiles(view: Window): () => void {
  const stop = (event: DragEvent) => {
    if (event.defaultPrevented || !hasFiles(event.dataTransfer) ||
        (event.target as Element | null)?.closest?.("input[type=file]")) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "none";
  };
  view.addEventListener("dragover", stop);
  view.addEventListener("drop", stop);
  return () => { view.removeEventListener("dragover", stop); view.removeEventListener("drop", stop); };
}
