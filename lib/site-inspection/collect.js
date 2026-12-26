// WebView に組み込む固定の式。文字の照合はこの中で完結させ、外へ出すのは件数と有無だけ。
([address]) => {
  try {
    if (window !== top || location.href !== address || location.protocol !== "https:" ||
        location.search || location.hash || location.username || location.password) return { ok: false, reason: "scope" };
    if (!document.body || document.readyState === "loading") return { ok: false, reason: "unavailable" };
    if (document.querySelector([
      "input[type=password]", "[autocomplete*='password' i]", "[autocomplete*='one-time-code' i]",
      "[autocomplete*='username' i]", "[autocomplete*='cc-' i]", "input[name*='otp' i]",
      "input[name*='password' i]", "[data-private]", "[data-sensitive]",
    ].join(","))) return { ok: false, reason: "auth" };

    // 読んだり開いたりする対象を増やさない。リンクは現在の文書内の構造だけを確かめる。
    const hidden = "script,style,noscript,template,iframe,object,embed,input,textarea,select,[contenteditable],[inert],[hidden],[aria-hidden=true]";
    const visible = (element) => !element.closest(hidden) && element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility === "visible" && getComputedStyle(element).opacity !== "0";
    const meta = (name) => (document.querySelector('meta[name="' + name + '" i],meta[property="' + name + '" i]')?.content || "").trim();
    let truncated = false;
    const limited = (selector) => {
      const nodes = document.querySelectorAll(selector);
      if (nodes.length > 1000) truncated = true;
      return Array.from(nodes).slice(0, 1000);
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let body = "", node, remaining = 6000;
    while ((node = walker.nextNode())) {
      if (--remaining < 0 || body.length >= 48000) { truncated = true; break; }
      if (node.parentElement && visible(node.parentElement)) {
        if (node.length > 2000) truncated = true;
        body += " " + node.data.slice(0, 2000);
      }
    }
    body = body.replace(/\s+/gu, " ").trim();

    let brokenImages = 0, missingAlt = 0, brokenLinks = 0, localLinks = 0, callsToAction = 0;
    let ctaAboveFold = false, privacy = false, terms = false, commerce = false, contact = false;
    for (const image of limited("img")) {
      if (!visible(image)) continue;
      if (image.complete && image.naturalWidth === 0 && image.currentSrc) brokenImages++;
      if (!image.hasAttribute("alt")) missingAlt++;
    }
    for (const control of limited("a,button,[role=button]")) {
      if (!visible(control)) continue;
      const label = (control.getAttribute("aria-label") || control.innerText || "").trim().slice(0, 180);
      if (control.localName === "a") {
        const href = (control.getAttribute("href") || "").trim();
        if (!href && !control.hasAttribute("role")) continue;
        let anchor = href.startsWith("#") ? href.slice(1) : "";
        try { anchor = decodeURIComponent(anchor); } catch { anchor = ""; }
        if (/^javascript:/i.test(href) ||
            (anchor && !/^top$/i.test(anchor) && !document.getElementById(anchor) && !document.getElementsByName(anchor).length)) {
          brokenLinks++;
          continue;
        }
        if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0|.*\.(?:test|local))$/i.test(control.hostname)) localLinks++;
        privacy ||= /個人情報|プライバシー|privacy/i.test(label);
        terms ||= /利用規約|利用条件|terms/i.test(label);
        commerce ||= /特定商取引|特商法|commercial disclosures/i.test(label);
        contact ||= /^(tel|mailto):/i.test(href);
      }
      contact ||= /問[い]?合[わ]?せ|相談|contact|talk to/i.test(label);
      if (!control.matches(":disabled,[aria-disabled=true]") &&
          /始め|はじめ|無料|購入|登録|申[し]?込|ダウンロード|予約|資料|相談|問[い]?合[わ]?せ|デモ|見積|カート|\b(start|try|book|order|buy|download|contact|sign up|demo|subscribe|get started)\b/i.test(label)) {
        callsToAction++;
        const rect = control.getBoundingClientRect();
        ctaAboveFold ||= rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth;
      }
    }
    const facts = {
      titleLength: document.title.trim().length, bodyLength: body.length, width: innerWidth,
      headings: limited("h1").filter(visible).length, brokenImages, missingAlt, brokenLinks, localLinks, callsToAction,
      description: !!meta("description"), viewport: !!meta("viewport"), canonical: !!document.querySelector("link[rel~=canonical][href]"),
      noIndex: /(?:^|[,\s])(noindex|none)(?:[,\s]|$)/i.test(meta("robots")),
      ogTitle: !!meta("og:title"), ogDescription: !!meta("og:description"), ogImage: !!meta("og:image"),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
      mixedContent: !!document.querySelector("img[src^='http:' i],script[src^='http:' i],link[rel~=stylesheet][href^='http:' i],iframe[src^='http:' i]"),
      placeholder: /lorem ipsum|ダミーテキスト|ここに.{0,10}を入力|仮テキスト|サンプル文章|\bTODO\b/i.test(body),
      measurement: !!document.querySelector("script[src*='googletagmanager.com'],script[src*='google-analytics.com'],script[src*='connect.facebook.net'],script[src*='plausible.io'],script[src*='clarity.ms']"),
      privacy, terms, commerce, contact, ctaAboveFold,
      price: /料金|価格|月額|[0-9]\s*円|[¥￥$]\s*\d|\bpricing\b/i.test(body),
      trial: /お試し|無料体験|トライアル|無料で始め|free trial|try for free/i.test(body),
      proof: /導入事例|お客様の声|利用者の声|case stud(?:y|ies)|testimonials/i.test(body),
      faq: /よくある質問|よくあるご質問|frequently asked|\bfaq\b/i.test(body),
      form: limited("form").some(visible), truncated,
    };
    return { ok: true, facts };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
