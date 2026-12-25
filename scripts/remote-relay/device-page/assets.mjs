// 開発用の端末ページ。Node と手元の Workers で同じ名前・種類・接続先だけを許す。
const types = new Map([["html", "text/html; charset=utf-8"], ["js", "text/javascript; charset=utf-8"], ["wasm", "application/wasm"]]);

export function pageAsset(method, path, port) {
  if (method !== "GET" || !path.startsWith("/device/")) return null;
  const name = path === "/device/" ? "index.html" : path.slice("/device/".length);
  const type = types.get(name.split(".").pop());
  if (!type || !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/.test(name)) return null;
  return {
    name,
    headers: {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:${port}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  };
}
