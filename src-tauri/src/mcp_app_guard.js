// MCP の道具が返す画面（2枚重ねの内側と、そこから作られる子の画面）で、CSP では止められない外への口を閉じる。
// 画面の台本より先に動く。UNICREW 本体・プレビューしたページ・別窓のウェブページには触らない。
// プレビューした HTML が中に埋め込んだ画面（srcdoc）だけは、外からは見分けが付かないので同じ守りが掛かる。
(() => {
  const up = location.ancestorOrigins;
  if (window === window.top || location.protocol !== "about:" || window.origin !== "null" || !up || up.length < 2 || up[0] !== "null") return;
  if (!/^(https?:\/\/tauri\.localhost|tauri:\/\/localhost|http:\/\/localhost:\d+)$/.test(up[up.length - 1])) return;
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"]) {
    try { delete window[name]; } catch { /* 消せないときは下の確認で分かる */ }
    if (name in window) { try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch { /* */ } }
  }
  // 下の守りは、画面の台本が後から部品を差し替えても動くように、いまの部品を控えて使う。
  const own = (f) => Function.prototype.call.bind(f);
  const key = (name) => own(Object.getOwnPropertyDescriptor(MouseEvent.prototype, name).get);
  const stop = own(Event.prototype.preventDefault);
  const ctrl = key("ctrlKey"), shift = key("shiftKey"), meta = key("metaKey"), alt = key("altKey");
  const script = own(Object.getOwnPropertyDescriptor(Document.prototype, "currentScript").get);
  const insert = own(Element.prototype.insertAdjacentHTML);
  // 紙を作り直すと、下の受け口も消える。作り直さずに、書く文をその場へ足すだけにする。
  const write = (text) => { const at = script(document); if (at) insert(at, "beforebegin", text); };
  const fixed = {
    open() { return document; },
    write(...text) { write(text.join("")); },
    writeln(...text) { write(text.join("") + "\n"); },
  };
  for (const name of ["open", "write", "writeln"]) Object.defineProperty(Document.prototype, name, { value: fixed[name], writable: false, configurable: false });
  // 本人がこの画面を本当に押したことだけを、画面の台本から触れない線で UNICREW に知らせる（lib/mcp-apps/focus.ts）。
  // 線の口も先に取り出しておく。押すたびに読むと、画面の台本が読み出し口を差し替えて線を手に入れられる。
  const tell = own(MessagePort.prototype.postMessage), { port1, port2 } = new MessageChannel();
  window.top.postMessage("unicrew-press", "*", [port2]);
  addEventListener("pointerdown", (e) => { if (e.isTrusted) tell(port1, 1); }, true);
  // Ctrl・Shift を押したクリックや中ボタンは、箱の決まりに関係なくリンク先を新しい窓で開く。右クリックの一覧からも開ける。
  // リンクは隠せる（閉じた shadow DOM）ので、相手を見ずに既定の動きだけを止める。画面の台本には今までどおり届く。
  // リンクを落とした場所で窓ごと移動するのも同じように止める。
  for (const name of ["click", "auxclick", "contextmenu", "dragover", "drop"]) addEventListener(name, (e) => {
    let plain = false;
    try { plain = name === "click" && !(ctrl(e) || shift(e) || meta(e) || alt(e)); } catch { /* 分からないときは止める */ }
    if (!plain) stop(e);
  }, true);
})();
