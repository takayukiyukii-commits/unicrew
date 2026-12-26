// 利用者が録画を始めたページにだけ適用。アプリに返すのは続けてよいかどうかだけ。
// T3 Code 64fe9a63 apps/desktop/src/preview/RecordingInput.ts の表示と除外条件を変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
(() => {
  "use strict";
  const key = Symbol.for("unicrew.recording.controls");
  const clicks = __CLICKS__;
  const keys = __KEYS__;
  if (globalThis[key] || window !== window.top || !document.body) return false;
  const protectedField = 'input[type="password" i],[autocomplete*="password" i],[autocomplete~="username" i],'
    + '[autocomplete~="one-time-code" i],[autocomplete*="cc-" i],[autocomplete~="webauthn" i],'
    + 'input[name*="otp" i],input[name*="password" i],input[name*="passcode" i],input[name*="secret" i],'
    + '[data-private],[data-sensitive]';
  const hide = "input,textarea,select,[contenteditable],[role=textbox],iframe,frame,embed,object";
  // パスワード欄と中身を確かめられない要素があれば、画像を取る前に止める。
  function sensitive(node) {
    if (node.nodeType !== 1) return false;
    if (node.matches(protectedField) || node.querySelector(protectedField)) return true;
    if (node.shadowRoot || node.localName.includes("-")) return true;
    for (const child of node.querySelectorAll("*")) {
      if (child.shadowRoot || child.localName.includes("-")) return true;
    }
    return false;
  }
  if (sensitive(document.documentElement)) return false;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(hide + " { visibility: hidden !important; opacity: 0 !important; transition: none !important; animation: none !important; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  let blocked = false;
  let painted = false;
  let timer;
  let label;
  let pointer;
  let observer;
  const stop = () => {
    blocked = true;
    clearTimeout(timer);
    observer?.disconnect();
    window.removeEventListener("pagehide", stop);
    window.removeEventListener("pointerdown", point, true);
    window.removeEventListener("keydown", press, true);
    label?.remove();
    pointer?.remove();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    delete globalThis[key];
    return true;
  };
  function check() {
    if (blocked || !document.adoptedStyleSheets.includes(sheet) || document.querySelector(protectedField)) return false;
    for (const el of document.querySelectorAll(hide)) {
      const style = getComputedStyle(el);
      if (style.display !== "none" && (style.visibility !== "hidden" || style.opacity !== "0")) return false;
    }
    clearTimeout(timer);
    timer = setTimeout(stop, 4000);
    return true;
  }
  function exclude(event) {
    if (!event.isTrusted || blocked || event.isComposing) return true;
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    const skip = (node) => !!node?.closest?.(hide) || node?.localName?.includes("-");
    return skip(active) || event.composedPath().some(skip);
  }
  function mark(css, duration, value = "") {
    const el = document.createElement("span");
    el.setAttribute("aria-hidden", "true");
    el.style.cssText = "all:initial;position:fixed;pointer-events:none;z-index:2147483647;" + css;
    el.textContent = value;
    document.body.append(el);
    setTimeout(() => el.remove(), duration);
    return el;
  }
  function point(event) {
    if (exclude(event)) return;
    pointer?.remove();
    pointer = mark("width:32px;height:32px;border-radius:50%;border:3px solid #fff;background:#196bc384;"
      + "box-shadow:0 0 0 2px #174e83;transform:translate(-50%,-50%);left:" + event.clientX + "px;top:" + event.clientY + "px;", 380);
  }
  // 入力した文字は取得しない。操作の種類だけページ内に短く表示し、送信もしない。
  const actions = new Map([["Enter", "Enter"], ["Escape", "Esc"], ["Tab", "Tab"],
    ["ArrowUp", "↑"], ["ArrowDown", "↓"], ["ArrowLeft", "←"], ["ArrowRight", "→"],
    ["PageUp", "Page Up"], ["PageDown", "Page Down"], ["Home", "Home"], ["End", "End"]]);
  function press(event) {
    if (exclude(event) || event.repeat) return;
    const action = actions.get(event.code);
    if (!action) return;
    const mods = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Win"];
    label?.remove();
    label = mark("bottom:12px;left:50%;transform:translateX(-50%);background:#1b2336;color:white;"
      + "font:600 16px system-ui,sans-serif;border-radius:9px;padding:6px 12px", 740,
      [...mods.filter(Boolean), action].join(" + "));
  }
  try {
    observer = new MutationObserver((changes) => {
      for (const change of changes) {
        if ((change.type === "attributes" && change.target.matches(protectedField)) ||
            [...change.addedNodes].some(sensitive)) {
          blocked = true;
          break;
        }
      }
    });
    observer.observe(document.documentElement, { attributes: true, childList: true, subtree: true,
      attributeFilter: ["type", "autocomplete", "name", "data-private", "data-sensitive"] });
    // 最初の録画には、入力欄を隠した後の描画だけを使う。未描画のままなら中止。
    globalThis[key] = { check: () => painted && check(), stop };
    requestAnimationFrame(() => requestAnimationFrame(() => { painted = true; }));
    window.addEventListener("pagehide", stop, { once: true });
    if (clicks) window.addEventListener("pointerdown", point, true);
    if (keys) window.addEventListener("keydown", press, true);
    if (check()) return true;
  } catch { /* 表示を隠せないときは録画せず元の画面に戻す。 */ }
  stop();
  return false;
})()
