/**
 * OS の題名の行（アイコン・窓の名前・3つのボタンが並ぶ行）を出さない窓のための部品。
 *
 * 本体が Windows のメイン窓だけ題名の行を外し、その窓の画面に印を置く
 * （src-tauri/src/conversation_window.rs）。印のある画面は、
 * - 窓の3つのボタンを右上に自分で出す（components/WindowButtons.tsx）
 * - いちばん上の行（data-window-grab）をつかんで窓を動かせるようにする
 * - 右上のボタンと重なる行（windowRow）に、ボタンの幅だけ余白を足す
 * - 確認の小窓や設定の画面が開いている間も、その外側の地ごしに、窓のボタンと窓の移動を効かせる
 * 印のない窓（macOS・Linux、エディタやプレビューの窓、ブラウザ）では何もしない。
 */

type Flagged = { __UNICREW_WINDOW_BUTTONS__?: unknown };

/** 窓のボタン（最小化・最大化・閉じる）を、画面が出す窓か。 */
export function ownsWindowButtons(): boolean {
  return typeof window !== "undefined" && (window as Flagged).__UNICREW_WINDOW_BUTTONS__ === true;
}

const PRESSABLE = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "LABEL", "SUMMARY"]);
const PRESSABLE_ROLES = new Set(["button", "link", "menuitem", "tab", "checkbox", "radio", "switch", "option"]);
/** 行の中に開く小窓やメニュー。中の余白を押しても窓は動かさない。 */
const POPUPS = "dialog, [role=dialog], [role=menu], [role=listbox], [popover], [data-thread-details-card]";

function pressable(el: HTMLElement) {
  const edit = el.getAttribute("contenteditable");
  const tab = el.getAttribute("tabindex");
  return PRESSABLE.has(el.tagName) || (edit !== null && edit !== "false") || (tab !== null && tab !== "-1") ||
    PRESSABLE_ROLES.has(el.getAttribute("role") ?? "");
}

/**
 * 押した場所が、窓をつかめる行（data-window-grab）の「押せる物でない所」か。
 * 押した要素から上へたどり、行に着く前にボタンや入力欄・小窓があれば、つかまない。
 */
export function grabsWindow(path: readonly EventTarget[]): boolean {
  for (const el of path) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.hasAttribute("data-window-grab")) return true;
    if (pressable(el) || el.matches(POPUPS)) return false;
  }
  return false;
}

/**
 * 確認の小窓や設定の画面が開いている間は、その「外側の地」（暗くなる所）が、窓のボタンと上の行を覆う。
 * 押した物が外側の地そのものか。小窓の中身（ボタン・文・絵）を押したときは false。
 */
export function onCover(target: EventTarget | null, x: number, y: number): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const box = target.getBoundingClientRect();
  // <dialog> を showModal() で開くと、外側（::backdrop）を押した的は dialog 自身で、位置は箱の外になる
  if (target.tagName === "DIALOG" && (x < box.left || x >= box.right || y < box.top || y >= box.bottom)) return true;
  // 窓いっぱいに敷いた地（fixed inset-0）そのもの
  const page = target.ownerDocument.documentElement;
  return page.clientWidth > 0 && box.left <= 0 && box.top <= 0 && box.right >= page.clientWidth && box.bottom >= page.clientHeight &&
    getComputedStyle(target).position === "fixed";
}

export interface WindowFrame {
  startDragging(): Promise<void>;
  toggleMaximize(): Promise<void>;
}

/**
 * いちばん上の行をつかんで窓を動かす。2回続けて押すと、大きくする・元に戻す（OS の題名の行と同じ）。
 * ほかの聞き手（外側を押したら閉じるメニューなど）を止めないよう、伝わりは止めない。
 *
 * buttons（窓のボタンの入れ物）を渡すと、確認の小窓や設定の画面が開いている間も、
 * - 外側の地ごしに窓のボタンを押せる（地の「押したら閉じる」は動かさない）
 * - 外側の地の、いちばん上の帯（窓のボタンと同じ高さ）をつかんで窓を動かせる
 * OS の題名の行は小窓が開いていても使えたので、それと同じにする。小窓の中身が重なっている所は、中身が勝つ。
 */
export function watchWindowGrab(frame: () => Promise<WindowFrame>, buttons?: HTMLElement | null): () => void {
  const inside = (box: DOMRect, event: MouseEvent) =>
    event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom;
  const keys = () => Array.from(buttons?.querySelectorAll<HTMLElement>("button") ?? []);
  /** 外側の地ごしに指している窓のボタン。地でない所・ボタンの外は null */
  const keyUnder = (event: MouseEvent) => {
    if (!buttons || !inside(buttons.getBoundingClientRect(), event) || !onCover(event.target, event.clientX, event.clientY)) return null;
    return keys().find((key) => inside(key.getBoundingClientRect(), event)) ?? null;
  };
  /** 外側の地の、いちばん上の帯か */
  const stripUnder = (event: MouseEvent) => !!buttons && event.clientY >= 0 && event.clientY < buttons.getBoundingClientRect().bottom &&
    onCover(event.target, event.clientX, event.clientY);

  const down = (event: MouseEvent) => {
    if (event.button !== 0 || event.defaultPrevented || event.detail < 1 || event.detail > 2) return;
    // 外側の地ごしの窓のボタンは、下の click で受ける
    if (keyUnder(event)) return;
    if (!grabsWindow(event.composedPath()) && !stripUnder(event)) return;
    // 文字を選び始めない
    event.preventDefault();
    const twice = event.detail === 2;
    void frame().then((w) => twice ? w.toggleMaximize() : w.startDragging())
      .catch((error) => console.warn("[unicrew/window] 窓を動かせませんでした", error instanceof Error ? error.name : "window"));
  };
  document.addEventListener("mousedown", down);
  if (!buttons) return () => document.removeEventListener("mousedown", down);

  // 地の下にあるボタンには :hover が付かないので、指している間だけ印を付けて色を変える
  let lit: HTMLElement | null = null;
  const light = (key: HTMLElement | null) => {
    if (key === lit) return;
    lit?.removeAttribute(HOVER);
    key?.setAttribute(HOVER, "");
    lit = key;
  };
  // 押し始めと離した所が同じボタンのときだけ働かせる（OS のボタンと同じ）
  let pressed: HTMLElement | null = null;
  const press = (event: MouseEvent) => { pressed = event.button === 0 ? keyUnder(event) : null; };
  const click = (event: MouseEvent) => {
    const key = keyUnder(event);
    const same = !!key && key === pressed;
    pressed = null;
    if (!key || !same) return;
    // 外側の地の「押したら閉じる」は動かさず、窓のボタンだけを働かせる
    event.preventDefault();
    event.stopPropagation();
    // 押すと窓の大きさが変わる・窓が隠れるので、指している印は消す（次に指したときに付け直る）
    light(null);
    key.click();
  };
  const move = (event: MouseEvent) => light(keyUnder(event));
  const leave = () => light(null);
  const page = document.documentElement;
  document.addEventListener("mousedown", press, true);
  document.addEventListener("click", click, true);
  document.addEventListener("mousemove", move, { capture: true, passive: true });
  page.addEventListener("mouseleave", leave);
  return () => {
    document.removeEventListener("mousedown", down);
    document.removeEventListener("mousedown", press, true);
    document.removeEventListener("click", click, true);
    document.removeEventListener("mousemove", move, true);
    page.removeEventListener("mouseleave", leave);
    light(null);
  };
}

/** 窓のボタンと重なっている行に付く印。app/globals.css がこの印で右の余白を足す。 */
export const UNDER_BUTTONS = "data-under-window-buttons";
/** 外側の地ごしに指されている窓のボタンに付く印（:hover の代わり） */
const HOVER = "data-hover";
/** ボタンの高さを、いちばん上の行に合わせるときの下限と上限（px） */
const LOW = 28;
const HIGH = 48;
/** 行の上の端がここまで（px）なら、ボタンをその行の上下の中央に合わせる */
const NEAR = 12;

const rows = new Set<HTMLElement>();
let watcher: IntersectionObserver | null = null;

/**
 * 窓の右上に来ることがある行の ref。行が右上のボタンの下に入っている間だけ印が付く。
 * 行が動いた・隠れた・幅が変わったときは、見張りが付け外しする。印のない窓では何もしない。
 */
export function windowRow(el: HTMLElement | null) {
  // 別の窓へ出した会話（別の文書）には、OS の題名の行がある。余白は足さない
  if (!el || el.ownerDocument !== document) return;
  rows.add(el);
  watcher?.observe(el);
  return () => {
    rows.delete(el);
    watcher?.unobserve(el);
    el.removeAttribute(UNDER_BUTTONS);
  };
}

/** 右上のボタンの箱（幅 width・上から LOW の帯）と、行が重なるかを見張る。 */
export function watchWindowRows(buttons: HTMLElement): () => void {
  if (typeof IntersectionObserver === "undefined") return () => {};
  const page = document.documentElement;
  const settle = () => {
    // 右上のボタンの下にある行のうち、いちばん上の行に、ボタンの高さと上下の中央を合わせる。
    // 2段に折り返した行（高い行）や、上から離れた行のときは、もとの高さのままにする
    let top = Infinity;
    let bottom = 0;
    for (const row of rows) {
      if (!row.hasAttribute(UNDER_BUTTONS)) continue;
      const box = row.getBoundingClientRect();
      if (box.bottom <= 0 || box.top > NEAR) continue;
      if (box.top < top || (box.top === top && box.bottom < bottom)) { top = box.top; bottom = box.bottom; }
    }
    if (bottom >= LOW && bottom <= HIGH) {
      buttons.style.setProperty("--window-buttons-height", Math.round(bottom) + "px");
      buttons.style.setProperty("--window-buttons-top", Math.max(0, Math.round(top)) + "px");
    } else {
      buttons.style.removeProperty("--window-buttons-height");
      buttons.style.removeProperty("--window-buttons-top");
    }
  };
  const build = () => {
    watcher?.disconnect();
    const width = buttons.offsetWidth || 138;
    // 端がちょうど接しているだけの行（すぐ下の行・すぐ左の行）を数えないよう、箱を 1px 内側に取る
    const bottom = Math.max(0, page.clientHeight - (LOW - 1));
    const left = Math.max(0, page.clientWidth - (width - 1));
    watcher = new IntersectionObserver((entries) => {
      for (const entry of entries) entry.target.toggleAttribute(UNDER_BUTTONS, entry.isIntersecting);
      settle();
    }, { rootMargin: `0px 0px -${bottom}px -${left}px` });
    rows.forEach((row) => watcher?.observe(row));
  };
  window.addEventListener("resize", build);
  build();
  return () => {
    window.removeEventListener("resize", build);
    watcher?.disconnect();
    watcher = null;
    rows.forEach((row) => row.removeAttribute(UNDER_BUTTONS));
    buttons.style.removeProperty("--window-buttons-height");
    buttons.style.removeProperty("--window-buttons-top");
  };
}
