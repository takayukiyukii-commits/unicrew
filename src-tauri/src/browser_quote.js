// 利用者が引用を選ぶ間だけ、見えているページの上に透明な選択面を重ねる。
// 入力中の値、属性値、リンク先、ページの保存情報は取得しない。
([op, ticket]) => {
  const key = Symbol.for("unicrew.pick." + ticket);
  const stop = { status: "stopped" };
  const active = document[key];
  if (op === "stop") { active?.end?.(); return stop; }
  if (op === "read") {
    if (!active) return stop;
    const result = active.result || { status: "waiting" };
    if (result.status !== "waiting") active.end();
    return result;
  }
  if (op !== "start" || active || !document.body || document.visibilityState !== "visible") return stop;
  const blocked = "input,textarea,select,option,iframe,frame,object,embed,form,[contenteditable],[role=textbox],[role=searchbox],[aria-hidden=true],script,style,template,noscript";
  const point = (el, selected) => {
    if (!(el instanceof HTMLElement) || el === document.body || el === document.documentElement ||
        el.closest(blocked) || el.querySelector(blocked) || el.isContentEditable ||
        el.getRootNode() !== document || !el.checkVisibility({ opacityProperty:true, visibilityProperty:true })) return stop;
    const path = [];
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const name = node.localName;
      if (path.length >= 18 || !/^[a-z][a-z0-9-]{0,39}$/.test(name)) return stop;
      let index = 1;
      for (let prev=node.previousElementSibling; prev; prev=prev.previousElementSibling) {
        if (prev.localName === name) index++;
        if (index > 9999) return stop;
      }
      path.unshift(name + ":nth-of-type(" + index + ")");
    }
    const selector = "body > " + path.join(" > ");
    if (document.querySelector(selector) !== el) return stop;
    const text = (selected ? selected.toString() : el.innerText).trim();
    return { status:"picked", selector, text:text.length > 1200 ? "" : text };
  };
  const selection = window.getSelection();
  if (selection?.rangeCount === 1 && !selection.isCollapsed) {
    const range = selection.getRangeAt(0);
    const root = range.commonAncestorContainer;
    const box = range.getBoundingClientRect();
    if (box.width && box.height && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth) {
      return point(root.nodeType === Node.TEXT_NODE ? root.parentElement : root, selection);
    }
  }
  const pane = document.createElement("div");
  const ring = document.createElement("div");
  pane.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;background:transparent!important;cursor:crosshair!important;pointer-events:auto!important;";
  ring.style.cssText = "position:fixed;box-sizing:border-box;pointer-events:none;outline:2px solid #1677df;background:rgba(22,119,223,.12);";
  pane.append(ring);
  const under = (e) => {
    pane.style.setProperty("pointer-events","none","important");
    const element = document.elementFromPoint(e.clientX,e.clientY);
    pane.style.setProperty("pointer-events","auto","important");
    return element;
  };
  const state = { result:null, end:() => {
    pane.remove(); clearTimeout(timer); window.removeEventListener("keydown", escape, true);
    if (document[key] === state) delete document[key];
  } };
  const escape = e => { if (e.key === "Escape") state.end(); };
  const timer = setTimeout(state.end, 35000);
  document[key] = state;
  window.addEventListener("keydown", escape, true);
  pane.addEventListener("pointermove", e => {
    const box = under(e)?.getBoundingClientRect();
    if (box) Object.assign(ring.style, {left:box.left+"px",top:box.top+"px",width:box.width+"px",height:box.height+"px"});
  });
  for (const kind of ["pointerdown","pointerup","mousedown","mouseup","click","auxclick","contextmenu"]) {
    pane.addEventListener(kind,e => {
      e.preventDefault(); e.stopImmediatePropagation();
      if (kind !== "click" || !e.isTrusted || e.button !== 0) return;
      state.result = point(under(e));
      pane.remove();
    }, true);
  }
  document.documentElement.appendChild(pane);
  return { status:"waiting" };
}
