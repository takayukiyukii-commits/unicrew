/**
 * ターミナルから届いた作業フォルダ（シェル統合の OSC）は、Git Bash なら `/d/work/a`、WSL なら `/mnt/d/work/a` の形で来る。
 * Windows で PTY を開くときは、これを `D:/work/a` に直してから使う（そのままだと実在の確認に落ちて、別の作業フォルダで開いていた・監査 第5回）。
 * 直せない形（WSL の中の /home など）はそのまま返す（呼び出し側の実在の確認で、いつもの作業フォルダに戻る）。
 */
export function hostCwd(path: string, isWindows: boolean): string {
  if (!isWindows) return path;
  const m = /^\/(?:mnt\/)?([a-zA-Z])(?:\/(.*))?$/.exec(path.trim());
  if (!m) return path;
  return `${m[1].toUpperCase()}:/${m[2] ?? ""}`;
}
