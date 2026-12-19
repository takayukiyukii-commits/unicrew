/**
 * アプリを起動した秒に毎分確認すると、指定した時刻より最大約1分遅れてしまう。
 * 次の分の先頭に合わせ直す。スリープなどで遅れたときの未実行分は配送側が判定する。
 */
export function startRoutineClock(check: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  let closed = false;
  const schedule = (initial: boolean) => {
    const delay = 60_000 - (Date.now() % 60_000) + 25;
    timer = setTimeout(() => {
      if (closed) return;
      schedule(false);
      check();
    }, initial ? Math.min(5_000, delay) : delay);
  };
  schedule(true);
  return () => {
    closed = true;
    clearTimeout(timer);
  };
}
