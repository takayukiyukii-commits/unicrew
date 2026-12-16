// MCP の道具が返す画面を入れる、2枚重ねの箱（追補636）。
// 1枚だけだと、画面の台本が自分の行き先を外のサイトに変えられる。外側に UNICREW の紙を1枚はさむと止まる。
// T3 Code 64fe9a63 packages/shared/src/mcpApp.ts の、保存した画面に決まりを差し込む手順を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { appPolicy, type AppDomains } from "./csp";

export const APP_SANDBOX = "allow-scripts";
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const policyTag = (policy: string) => `<meta http-equiv="Content-Security-Policy" content="${attr(policy)}">`;

// CSP では止められない通信の口（src-tauri/src/mcp_app_guard.js が閉じる）が開いたままなら、画面を動かさずに止めて知らせる。
const GUARD = `<script>if("RTCPeerConnection"in window||"webkitRTCPeerConnection"in window||"WebTransport"in window){`
  + `parent.postMessage({jsonrpc:"2.0",method:"unicrew/unguarded"},"*");window.stop()}document.currentScript&&document.currentScript.remove()</script>`;

// 出どころの無い画面は cookie を読むと止まる。読めるが空、という形にする（集計の部品などが起動時に読むため）。
const COOKIE = `<script>(function(){try{void document.cookie}catch(e){Object.defineProperty(document,"cookie",{configurable:true,get:function(){return""},set:function(){}})}document.currentScript.remove()})()</script>`;

// ふつうのリンクで移ろうとすると、決まりに止められて画面そのものが消える。移る代わりに、UNICREW の「リンクを開く」の確認に回す。
// target="_blank" は、アプリの部品が先に受け止めて何も起きなくなるので、押されたときに外す（この箱では新しい窓を開けない）。
// 「#」はその場所まで動かす。画面の側が自分で受け止めたクリックには触らない。確認の返事は画面の台本に見せない。
// ほかの画面の台本は、この画面に直接言葉を送れる。UNICREW の返事に見せかけられるので、外側の紙と自分が作った枠の言葉だけを届ける。
const LINKS = `<script>(function(){var n=0,own="unicrew-link-",up=parent,me=window;`
  + `addEventListener("message",function(e){var m=e.data,s=e.source,w;if(!(m&&typeof m.id==="string"&&m.id.indexOf(own)===0)){if(!e.isTrusted||s===up||s===me)return;`
  + `for(w=s;w&&w!==w.parent;w=w.parent)if(w.parent===me)return}e.stopImmediatePropagation()});`
  + `addEventListener("click",function(e){var a=e.composedPath().find(function(x){return x.matches&&x.matches("a[target],area[target]")});a&&a.removeAttribute("target")},true);`
  + `addEventListener("click",function(e){if(e.defaultPrevented)return;`
  + `var a=e.composedPath().find(function(x){return x.matches&&x.matches("a[*|href],area[href]")});if(!a)return;`
  + `var h=(a.getAttribute("href")||a.getAttribute("xlink:href")||"").trim();if(/^javascript:/i.test(h))return;e.preventDefault();`
  + `if(h[0]==="#"){var t=document.getElementById(h.slice(1));t?t.scrollIntoView():scrollTo(0,0)}`
  + `else if(e.isTrusted&&/^(https?:)?\\/\\//i.test(h))up.postMessage({jsonrpc:"2.0",id:own+ ++n,method:"ui/open-link",params:{url:h[0]==="/"?"https:"+h:h}},"*")});`
  + `document.currentScript.remove()})()</script>`;

/** 中の画面。決まりは、画面のどの台本よりも先に読ませる。 */
export function appDocument(html: string, policy: string, dark: boolean): string {
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? "<!doctype html>";
  const rest = html.startsWith(doctype) ? html.slice(doctype.length) : html;
  return `${doctype}${policyTag(policy)}<meta name="color-scheme" content="${dark ? "dark" : "light"}">${GUARD}${COOKIE}${LINKS}${rest}`;
}

// 外側の紙は、UNICREW と中の画面の間で言葉を渡すだけ。どちらから来たかを窓で見分け、ほかの窓の言葉は捨てる。
const RELAY = `<script>addEventListener("message",function(e){var f=document.querySelector("iframe");if(!f)return;`
  + `if(e.source===parent)f.contentWindow.postMessage(e.data,"*");`
  + `else if(e.source===f.contentWindow)parent.postMessage(e.data,"*")})</script>`;

export function frameDocument(html: string, open: AppDomains | null, dark: boolean): string {
  const policy = appPolicy(open);
  return `<!doctype html>${policyTag(policy)}<meta charset="utf-8"><meta name="color-scheme" content="${dark ? "dark" : "light"}">`
    + `<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style>${RELAY}`
    + `<iframe title="app" sandbox="${APP_SANDBOX}" referrerpolicy="no-referrer" srcdoc="${attr(appDocument(html, policy, dark))}"></iframe>`;
}
