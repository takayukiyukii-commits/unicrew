// 本人が初期化を選んだときだけ元の文字列を別の場所に残す。読み戻し後に呼び元で競合を再確認する。
export function preservePreference(key: string, raw: string) {
  try {
    const backup = "unicrew.unreadable-preferences." + Date.now() + "." + key;
    if (localStorage.getItem(backup) !== null) return false;
    localStorage.setItem(backup, raw);
    return localStorage.getItem(backup) === raw;
  } catch { return false; }
}
