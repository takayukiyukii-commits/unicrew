// 道具の画面が、本人の入力欄から勝手にフォーカスを奪うのを戻す（追補636）。
// 枠の中の操作は外から見えない。画面の台本より先に動く守り（src-tauri/src/mcp_app_guard.js）が、
// 本物の押下だけを専用の線で知らせてくるので、それを「本人がこの画面を選んだ」証拠にする。
const LOOK_MS = 40;
/** Tab で枠に入ったと見る時間。 */
const TAB_MS = 300;
/** 指が枠の上にあるときは、押した知らせが後から着くのを少し待つ。続けて奪われている間は待たない。 */
const GRACE = 4;
const WARY_MS = 5000;

interface Watch { frames: Set<HTMLIFrameElement>; stop(): void }
const watches = new WeakMap<Window, Watch>();

/** 同じ窓の画面は1つの見張りで見る（画面から画面へ奪うと、外には何の出来事も届かないため）。 */
export function guardFocus(view: Window, frame: HTMLIFrameElement): () => void {
  let watch = watches.get(view);
  if (!watch) watches.set(view, watch = start(view));
  const own = watch;
  own.frames.add(frame);
  return () => {
    own.frames.delete(frame);
    if (own.frames.size) return;
    own.stop();
    if (watches.get(view) === own) watches.delete(view);
  };
}

function start(view: Window): Watch {
  const page = view.document;
  const frames = new Set<HTMLIFrameElement>();
  const heard = new WeakSet<object>();
  let last = page.activeElement as HTMLElement | null;
  let owner: HTMLIFrameElement | null = null;
  let tab = -Infinity;
  let failed = -Infinity;
  let returned = -Infinity;
  let misses = 0;
  const framed = (x: EventTarget | null): x is HTMLIFrameElement => frames.has(x as HTMLIFrameElement);
  const look = () => {
    const at = page.activeElement;
    if (!framed(at) || owner === at) { misses = 0; return; }
    const now = performance.now();
    // 1回の Tab で選べる画面は1つだけ。印を使い切り、後から来た別の画面には使わせない。
    if (now - tab < TAB_MS) { owner = at; tab = -Infinity; return; }
    if (at.matches(":hover") && ++misses < (now - failed < WARY_MS ? 2 : GRACE)) return;
    misses = 0;
    const back = owner && framed(owner) && owner.isConnected ? owner : last;
    if (!back || back === page.body || !back.isConnected) return;
    failed = returned = now;
    give(back);
  };
  /**
   * 枠に focus() すると、ブラウザは「いまはこの枠」と覚えたままになり、別の画面に奪われても分からなくなる（実測）。
   * 画面の窓へ直接戻す。打っていた欄にもそのまま続けて入る。
   */
  const give = (to: HTMLElement) => {
    const inner = framed(to) ? to.contentWindow?.[0] : null;
    if (inner) inner.focus(); else to.focus({ preventScroll: true });
  };
  /** 知らせてきた窓が入っている枠。画面そのものか、その中の枠だけを認める。 */
  const place = (source: Window) => [...frames].find((frame) => {
    for (let w = source; w !== w.parent; w = w.parent) if (w.parent === frame.contentWindow) return true;
    return false;
  });
  const line = (event: MessageEvent) => {
    const source = event.source as Window | null;
    const port = event.ports[0];
    // 線は、窓ごとに最初の1本だけ。画面の台本が後から送ってくる偽物は使わない。
    if (event.data !== "unicrew-press" || !port || !source || heard.has(source)) return;
    const frame = place(source);
    if (!frame) return;
    heard.add(source);
    port.onmessage = () => {
      owner = frame;
      tab = -Infinity;
      const late = performance.now() - returned < 1000;
      failed = -Infinity;
      misses = 0;
      // 知らせが遅れて着き、もう戻してしまっていたとき。
      if (late && page.activeElement !== frame) give(frame);
    };
  };
  const focus = (event: FocusEvent) => {
    if (framed(event.target)) return;
    last = event.target as HTMLElement | null;
    // Tab の行き先はこの部品だった。この後で枠へ移ったら、画面の側が奪ったもの。
    owner = null;
    tab = -Infinity;
  };
  const press = () => { owner = null; tab = -Infinity; };
  // 外の部品にキーが届いたら、本人はいま外にいる。押してもフォーカスが移らない画面があり、印だけが残るのを防ぐ。
  const key = () => {
    tab = -Infinity;
    const at = page.activeElement;
    if (at && at !== page.body && !framed(at)) owner = null;
  };
  // 候補の決定やターミナルの補完など、ほかの部品が使った Tab は数えない。
  const tabbed = (event: KeyboardEvent) => { if (event.key === "Tab" && !event.defaultPrevented) tab = performance.now(); };
  // ここですぐ戻すと、この後でもう一度奪われる。一拍おいて戻す（実測）。
  const left = () => { view.setTimeout(look, 0); };
  const drop = (event: DragEvent) => {
    if (!event.defaultPrevented && !(event.target as Element | null)?.closest?.("textarea,input")) event.preventDefault();
  };
  view.addEventListener("message", line);
  page.addEventListener("focusin", focus);
  view.addEventListener("pointerdown", press, true);
  view.addEventListener("keydown", key, true);
  view.addEventListener("keydown", tabbed);
  view.addEventListener("blur", left);
  // リンクを落として窓ごと移動するのも止める。
  view.addEventListener("dragover", drop);
  view.addEventListener("drop", drop);
  const timer = view.setInterval(look, LOOK_MS);
  return { frames, stop() {
    view.clearInterval(timer);
    view.removeEventListener("message", line);
    page.removeEventListener("focusin", focus);
    view.removeEventListener("pointerdown", press, true);
    view.removeEventListener("keydown", key, true);
    view.removeEventListener("keydown", tabbed);
    view.removeEventListener("blur", left);
    view.removeEventListener("dragover", drop);
    view.removeEventListener("drop", drop);
  } };
}
