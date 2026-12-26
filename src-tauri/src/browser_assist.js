([address, p]) => {
  // 任意のコードは受け取らない。式の読み取り先も今見える要素だけに限定する。
  const refuse = () => { throw new Error("inactive"); };
  const compact = (s, n = 100) => String(s || "").replace(/\s+/gu, " ").trim().slice(0, n);
  const hidden = "script,style,noscript,template,[hidden],[inert],[aria-hidden=true]";
  const privateField = [
    "input[type=password i]", "[autocomplete*='cc-' i]", "[autocomplete~='one-time-code' i]",
    "[autocomplete~='username' i]", "[autocomplete*='password' i]", "[autocomplete~='webauthn' i]",
    "input[name*='otp' i]", "input[name*='password' i]", "input[name*='passcode' i]",
    "input[name*='secret' i]", "[data-private]", "[data-sensitive]",
  ].join(",");
  const visible = (el) => el instanceof HTMLElement && !el.closest(hidden) && el.getClientRects().length &&
    getComputedStyle(el).visibility === "visible" && getComputedStyle(el).opacity !== "0";
  const blocked = (el) => el.closest("textarea,input,select,option,iframe,object,embed,[contenteditable]");
  const text = (el, max = 120) => {
    if (!visible(el) || blocked(el)) return "";
    const iter = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let result = "", node, left = 5000;
    while (left-- && result.length < max && (node = iter.nextNode())) {
      const parent = node.parentElement;
      if (!blocked(parent) && visible(parent)) result += " " + node.textContent.slice(0, max);
    }
    return compact(result, max);
  };
  const selector = (el) => {
    if (/^[a-zA-Z][\w-]{0,63}$/.test(el.id) && document.querySelectorAll("#" + el.id).length === 1) return "#" + el.id;
    const parts = [];
    while (el && el !== document.body && parts.length < 12) {
      const n = el.parentElement ? Array.prototype.indexOf.call(el.parentElement.children, el) + 1 : 0;
      if (!n) return "";
      parts.unshift(el.localName + ":nth-child(" + n + ")");
      el = el.parentElement;
    }
    return el === document.body ? ["body", ...parts].join(">") : "";
  };
  const describe = (el) => {
    const tag = el.localName;
    const role = compact(el.getAttribute("role"), 32);
    const label = compact(el.getAttribute("aria-label") || (el.labels?.length && text(el.labels[0])) || el.placeholder || text(el));
    const info = { selector: selector(el), tag, role, label };
    if (el instanceof HTMLInputElement) info.type = el.type;
    if (el instanceof HTMLAnchorElement) {
      const link = new URL(el.href, location.href);
      if (link.origin === location.origin && !link.username && !link.password) info.path = link.pathname.slice(0, 240);
    }
    if (el instanceof HTMLSelectElement) {
      info.choices = Array.from(el.options).slice(0, 10).map((o) => compact(o.text, 40));
    }
    return info;
  };
  const query = (s) => {
    if (s.length > 512 || /[,\u0000-\u001f\\]|\[\s*(?:value|data-|nonce)|:(?!nth-(?:child|of-type)\(\d{1,4}\))/iu.test(s)) refuse();
    return document.querySelectorAll(s);
  };
  const single = (s) => {
    const nodes = query(s);
    if (nodes.length !== 1 || !visible(nodes[0])) refuse();
    return nodes[0];
  };
  const evaluate = (raw) => {
    const expr = raw.trim();
    if (expr === "document.title") return compact(document.title, 256);
    if (expr === "document.readyState") return document.readyState;
    if (expr === "location.pathname") return location.pathname.slice(0, 1024);
    if (expr === "window.innerWidth" || expr === "innerWidth") return innerWidth;
    if (expr === "window.innerHeight" || expr === "innerHeight") return innerHeight;
    if (expr === "window.scrollY") return scrollY;
    const list = expr.match(/^document\.querySelectorAll\((["'])(.+)\1\)\.length$/u);
    if (list) return Array.from(query(list[2])).filter(visible).length;
    const match = expr.match(/^document\.(body|documentElement|querySelector\((["'])(.+)\2\))\.(innerText|textContent|clientWidth|clientHeight|scrollWidth|scrollHeight|getBoundingClientRect\(\))$/u);
    if (!match) refuse();
    const el = match[3] ? single(match[3]) : document[match[1]];
    if (!visible(el)) refuse();
    if (match[4] === "getBoundingClientRect()") {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    }
    if (match[4] === "innerText" || match[4] === "textContent") return text(el, 2400);
    return el[match[4]];
  };
  try {
    if (location.href !== address || window !== top || document.querySelector(privateField) || !document.body) refuse();
    if (p.action === "snapshot") {
      const controls = [];
      let size = 0;
      for (const el of document.querySelectorAll("a[href],button,select,textarea,input,[role=button],[role=tab],[role=link]")) {
        if (!visible(el) || el.matches("input[type=hidden],input[type=file]")) continue;
        const entry = describe(el);
        if (!entry.selector) continue;
        size += JSON.stringify(entry).length;
        if (size > 3200 || controls.length === 25) break;
        controls.push(entry);
      }
      return { ok: true, title: compact(document.title, 160), width: innerWidth, height: innerHeight,
        text: text(document.body, 1600), controls };
    }
    if (p.action === "wait") {
      const node = p.selector ? Array.from(query(p.selector)).find(visible) : document.body;
      return { ok: true, ready: !!node && (!p.text || text(node, 12000).includes(p.text)) };
    }
    if (p.action === "evaluate") return { ok: true, value: evaluate(p.expression) };
    if (p.action !== "act") refuse();
    const nodes = query(p.selector);
    if (nodes.length !== 1 || !visible(nodes[0])) return {ok: false, stale: true};
    const el = nodes[0];
    if (el.matches(":disabled,[aria-disabled=true],input[type=hidden],input[type=file]") ||
        el.closest("[contenteditable],iframe,label:has(input[type=file])")) refuse();
    const target = describe(el);
    if (!target.selector || /password|secret|token|credit.card|パスワード|暗証|認証コード|カード番号/iu.test(target.label + " " + el.id + " " + el.name + " " + el.autocomplete)) refuse();
    if (p.op === "fill" && (!el.matches('input:not([type]),input[type="text"],input[type="search"],textarea') || el.readOnly)) refuse();
    if (p.op === "check" && !el.matches('input[type=checkbox],input[type=radio]')) refuse();
    if (p.op === "click" && el.closest("a") && !describe(el.closest("a")).path) refuse();
    let choice;
    if (p.op === "select" && p.expected) {
      if (!(el instanceof HTMLSelectElement) || el.multiple) refuse();
      const options = Array.from(el.options).filter((o) => !o.disabled && o.text.trim() === p.value);
      if (options.length !== 1) refuse();
      choice = options[0];
    }
    const identity = JSON.stringify(target);
    if (!p.expected) return { ok: true, expected: identity, target };
    if (identity !== p.expected) return {ok: false, stale: true};
    el.scrollIntoView({ block: "center", behavior: "instant" });
    if (p.op === "scroll") return { ok: true, done: true };
    const rect = el.getBoundingClientRect();
    if (!el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) refuse();
    if (p.op === "click" || p.op === "check") {
      if (p.op === "click" || !el.checked) el.click();
    } else if (p.op === "hover") {
      for (const type of ["mouseover","mouseenter","mousemove"]) el.dispatchEvent(new MouseEvent(type, { bubbles: type !== "mouseenter" }));
    } else if (p.op === "fill" || p.op === "select") {
      if (choice) el.selectedIndex = choice.index;
      else {
        const type = el instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
        Object.getOwnPropertyDescriptor(type.prototype, "value").set.call(el, p.value);
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else refuse();
    return { ok: true, done: true };
  } catch {
    return { ok: false };
  }
}
