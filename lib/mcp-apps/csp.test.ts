import { expect, it } from "vitest";
import { allowedDomains, appPolicy } from "./csp";
import { appDocument, frameDocument } from "./frame-doc";

const directive = (policy: string, name: string) => policy.split("; ").find((d) => d.startsWith(name + " "))?.slice(name.length + 1);

it("外の場所は https と wss のふつうの名前だけを認める", () => {
  expect(allowedDomains(["https://cdn.example.com", "wss://live.example.com:8443", "https://*.example.com"])).toHaveLength(3);
  for (const bad of ["http://example.com", "https://localhost", "https://a.localhost", "https://127.0.0.1", "https://192.168.1.1:80", "https://[::1]",
    "https://*", "https://*.com", "https://*.co.jp", "https://*.com.br", "https://nas.local", "https://example.com/path", "https://example.com; script-src *", "https://a.com 'unsafe-eval'",
    "'self'", "*", "data:", "https:", "ws://example.com", "https://a..com", ""]) expect(allowedDomains([bad]), bad).toEqual([]);
  expect(allowedDomains(["https://A.com", "https://a.com"])).toEqual(["https://a.com"]);
});

it("初めは外との通信を全部止め、認めたときだけ、申し出た場所を開く", () => {
  const shut = appPolicy(null);
  expect(shut).not.toMatch(/https?:|wss:|\*/);
  for (const [name, value] of [["default-src", "'none'"], ["connect-src", "'none'"], ["frame-src", "'none'"], ["object-src", "'none'"], ["base-uri", "'none'"], ["form-action", "'none'"]]) {
    expect(directive(shut, name), name).toBe(value);
  }
  expect(shut).not.toContain("unsafe-eval");
  const open = appPolicy({ connect: ["https://api.example.com", "wss://live.example.com"], resource: ["https://cdn.example.com", "wss://x.example.com"] });
  expect(directive(open, "connect-src")).toBe("https://api.example.com wss://live.example.com");
  expect(directive(open, "script-src")).toBe("'unsafe-inline' https://cdn.example.com");
  // 認めても、枠・フォーム・移動は開かない。
  for (const name of ["frame-src", "form-action", "base-uri", "object-src", "default-src"]) expect(directive(open, name), name).toBe("'none'");
});

it("決まりは画面のどの台本よりも先に入り、外側の紙から抜け出せない", () => {
  const html = `<!DOCTYPE html><html><head><script>one()</script></head><body>"></iframe><script>two()</script></body></html>`;
  const inner = appDocument(html, appPolicy(null), true);
  expect(inner.startsWith("<!DOCTYPE html><meta http-equiv")).toBe(true);
  expect(inner.indexOf("Content-Security-Policy")).toBeLessThan(inner.indexOf("one()"));
  const doc = new DOMParser().parseFromString(frameDocument(html, null, false), "text/html");
  const frames = doc.querySelectorAll("iframe");
  expect(frames).toHaveLength(1);
  expect(frames[0].getAttribute("sandbox")).toBe("allow-scripts");
  expect(frames[0].hasAttribute("allow")).toBe(false);
  expect(frames[0].getAttribute("srcdoc")).toBe(appDocument(html, appPolicy(null), false));
  expect(doc.querySelectorAll("script")).toHaveLength(1);
  expect(doc.querySelector("meta")?.getAttribute("content")).toBe(appPolicy(null));
});
