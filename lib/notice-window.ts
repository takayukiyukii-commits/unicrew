// 知らせを表示する窓は一つ。前の窓を閉じても、残り時間や操作は元の一覧で保つ。
const listeners = new Set<() => void>();
let active: Document | null = null;

function select(next: Document | null) {
  if (next === active) return;
  active = next;
  listeners.forEach((update) => update());
}

// 複数の窓で hasFocus() が同時に真になる環境がある。直近の操作も使う。
function observeInput(view: Window, focus: () => void) {
  view.addEventListener("focus", focus);
  const owner = view.document;
  const events = ["focusin", "pointerdown", "keydown"] as const;
  for (const key of events) owner.addEventListener(key, focus, true);
  return () => {
    view.removeEventListener("focus", focus);
    for (const key of events) owner.removeEventListener(key, focus, true);
  };
}

export function subscribeNoticeWindow(update: () => void) {
  listeners.add(update);
  const stop = observeInput(window, () => select(null));
  return () => { stop(); listeners.delete(update); };
}

export function noticeWindow() {
  return active;
}

export function registerNoticeWindow(view: Window) {
  const owner = view.document;
  const focus = () => select(owner);
  const stop = observeInput(view, focus);
  const blur = () => { if (active === owner) select(null); };
  const close = () => {
    blur();
    stop();
    view.removeEventListener("blur", blur);
    view.removeEventListener("pagehide", close);
  };
  view.addEventListener("blur", blur);
  view.addEventListener("pagehide", close);
  if (owner.hasFocus()) focus();
  return close;
}
