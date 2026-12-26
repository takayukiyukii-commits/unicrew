// 公開ページの点検専用。本文・引数・通信先は保持せず、最上位文書の件数だけ数える。
(() => {
  if (window !== top) return;
  const counters = { errors: 0, warnings: 0 };
  for (const [method, key] of [["warn", "warnings"], ["error", "errors"]]) {
    const original = console[method];
    console[method] = function (...args) {
      counters[key]++;
      return Reflect.apply(original, this, args);
    };
  }
  addEventListener("error", (event) => { if (event instanceof ErrorEvent) counters.errors++; });
  addEventListener("unhandledrejection", () => { counters.errors++; });
  Object.defineProperty(window, "__ucInspectionCounts", { value() {
    const navigation = performance.getEntriesByType("navigation");
    const resources = performance.getEntriesByType("resource");
    const entries = [...navigation, ...resources];
    const status = navigation[0]?.responseStatus;
    // 応答の有無を判別できない通信は失敗扱いにしない。測定できた通信の集計だけを付ける。
    const result = { console: { ...counters } };
    if (status >= 200) result.status = status;
    if (entries.length && entries.every((entry) => entry.responseStatus >= 200)) {
      result.network = {
        requests: entries.length, failed: 0,
        clientErrors: entries.filter((e) => e.responseStatus >= 400 && e.responseStatus < 500).length,
        serverErrors: entries.filter((e) => e.responseStatus >= 500 && e.responseStatus < 600).length,
      };
    }
    return result;
  } });
})();
