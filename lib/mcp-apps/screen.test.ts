// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { appsOn, cardText, label, readCard, screenError, shown, visible } from "./screen";

afterEach(() => vi.unstubAllGlobals());

it("会話の札は、決まった形の番号と名前だけを読む", () => {
  const ok = { id: "0123456789abcdef0123456789abcdef", server: "graph", tool: "show" };
  expect(readCard({ ...ok, form: "app", html: "x", other: "yes" })).toEqual(ok);
  expect(readCard({ ...ok, other: true })).toEqual({ ...ok, other: true });
  expect(readCard({ ...ok, workspace: "D:/work" })).toEqual({ ...ok, workspace: "D:/work" });
  expect(readCard({ ...ok, workspace: 3 })).toEqual(ok);
  for (const bad of [null, {}, { ...ok, id: "../x" }, { ...ok, id: ok.id.toUpperCase() }, { ...ok, server: " " }, { ...ok, tool: 3 }, { ...ok, server: "a".repeat(257) }]) expect(readCard(bad)).toBeNull();
});

it("並びを変える字と見えない字を、そうと分かる形で見せる", () => {
  expect(visible("rm\u202Etxt\u200B\u0000")).toBe("rm\\u{202E}txt\\u{200B}\\u{0000}");
  expect(visible("日本語 👩‍👩‍👧\n\t{\"a\": 1}")).toContain("日本語");
  expect(visible("a\n\tb　c")).toBe("a\n\tb　c");
  // 異体字の印・ハングルの空白・点字の空白・幅の違う空白は、並べて文を隠せる。絵文字の形を選ぶ印だけ残す。
  for (const c of ["\uFE00", "\uFE0F", "\u{E0100}", "\u{E01EF}", "\u034F", "\u180B", "\u17B4", "\u2800", "\u00A0", "\u2003", "\u2028", "\u3164"])
    expect(visible("a" + c), c.codePointAt(0)!.toString(16)).toBe("a\\u{" + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0") + "}");
  expect(visible("❤\uFE0F")).toBe("❤\uFE0F");
  expect(visible("❤\uFE0F\uFE0F")).toBe("❤\uFE0F\\u{FE0F}");
});

it("長い空白や空行で後ろを隠せない。札の文は1行", () => {
  expect(shown("a" + " ".repeat(500) + "b", "ja")).toBe("a［空白 500個］b");
  expect(shown("a\n\n\n\n\nb\tc", "en")).toBe("a\n[4 blank lines]\nb\tc");
  expect(shown("a" + "\t".repeat(50) + "b", "ja")).toBe("a［空白 50個］b");
  expect(cardText({ id: "x", server: "a\nb", tool: "c\u202Ed" })).toBe("a b · c\\u{202E}d");
});

it("Windows の Claude（SDK）だけで使い、設定で止められる", () => {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
  expect(appsOn({}, "claude")).toBe(true);
  expect(appsOn({ mcpApps: false }, "claude")).toBe(false);
  expect(appsOn({ claudeConnection: "cli" }, "claude")).toBe(false);
  expect(appsOn({ mcpApps: true }, "codex")).toBe(false);
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });
  expect(appsOn({ mcpApps: true }, "claude")).toBe(false);
});

it("知らない失敗の文は、決まった1つにまとめる", () => {
  expect(screenError("unknown")).toBe("unknown");
  expect(screenError(new Error("owner"))).toBe("owner");
  expect(screenError("C:/secret")).toBe("failed");
  expect(screenError({})).toBe("failed");
});

it("相手の名前で、確認の文の続きを作れない", () => {
  expect(label("mcp-server.v2_日本語 x")).toBe("mcp-server.v2_日本語 x");
  expect(label('a」を読みます。「b" it is \'safe\'\nOK！')).toBe("a_を読みます__b_ it is _safe_ OK_");
  expect(label("あ".repeat(80))).toBe("あ".repeat(80));
  expect(label("あ".repeat(300) + "wipe")).toBe("あ".repeat(60) + "…" + "あ".repeat(11) + "wipe");
});
