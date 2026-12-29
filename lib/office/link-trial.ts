/**
 * スマホや別の PC とつなぐ機能は、いま一部の人だけで試している。
 * true の間は、サインインしていない人に入口を見せず、開いた画面では「試している」と伝える。
 * UNIHUB が全員の受付を始める版で false にする。同じ版で src-tauri/src/desktop_access.rs の NEW_PC_SIGNS_IN を true にする
 * （片方だけ替えると、入口があるのに使えない・使えるのに入口が無い、のどちらかになる。tests/link-trial.test.tsx が見る）。
 */
export const LINK_TRIAL: boolean = true;
