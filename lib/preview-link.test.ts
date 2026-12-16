// マークダウンリンクのクリック先分類（初心者がプレビューリンクを開けなかった修正）の回帰テスト。
import { describe, expect, it } from "vitest";
import { classifyMarkdownLink } from "./preview";

const WS = "D:\\work\\ナレッジ\\アイコン";

describe("classifyMarkdownLink", () => {
  it("相対パスの画像PNG → 別ウィンドウでプレビュー(file)", () => {
    const a = classifyMarkdownLink("phone-soft.png", WS);
    expect(a).toEqual({ kind: "preview-file", file: "D:\\work\\ナレッジ\\アイコン\\phone-soft.png" });
  });

  it("./付き相対の画像 → workspace解決してプレビュー", () => {
    const a = classifyMarkdownLink("./camera-circle.png", WS);
    expect(a).toEqual({ kind: "preview-file", file: "D:\\work\\ナレッジ\\アイコン\\camera-circle.png" });
  });

  it("絶対Windowsパスの画像 → そのままプレビュー(file)", () => {
    const a = classifyMarkdownLink("D:\\out\\preview.png", null);
    expect(a).toEqual({ kind: "preview-file", file: "D:\\out\\preview.png" });
  });

  it("file:///C:/... の画像URL → 実パスへ変換してプレビュー", () => {
    const a = classifyMarkdownLink("file:///C:/Users/x/a.png", null);
    expect(a).toEqual({ kind: "preview-file", file: "C:/Users/x/a.png" });
  });

  it("HTMLファイル → プレビュー(file)", () => {
    const a = classifyMarkdownLink("/tmp/site/index.html", null);
    expect(a).toEqual({ kind: "preview-file", file: "/tmp/site/index.html" });
  });

  it("localhost 開発URL → プレビュー(url)", () => {
    const a = classifyMarkdownLink("http://localhost:3000/preview", null);
    expect(a).toEqual({ kind: "preview-url", url: "http://localhost:3000/preview" });
  });

  it("0.0.0.0 はlocalhostへ寄せてプレビュー(url)", () => {
    const a = classifyMarkdownLink("http://0.0.0.0:8080/", null);
    expect(a).toEqual({ kind: "preview-url", url: "http://localhost:8080/" });
  });

  it("外部URL → 既定アプリ/ブラウザ(external)", () => {
    const a = classifyMarkdownLink("https://example.com/x", null);
    expect(a).toEqual({ kind: "external", target: "https://example.com/x" });
  });

  it("PDFは別窓で表示し、未対応の拡張子は既定のアプリで開く", () => {
    const a = classifyMarkdownLink("report.pdf", WS);
    expect(a).toEqual({ kind: "preview-file", file: "D:\\work\\ナレッジ\\アイコン\\report.pdf" });
    expect(classifyMarkdownLink("note.rtf", WS).kind).toBe("external");
    expect(classifyMarkdownLink("https://example.test/a.pdf", WS).kind).toBe("external");
  });

  it("URLエンコードされたfile:// の日本語パス → デコードしてプレビュー", () => {
    const a = classifyMarkdownLink("file:///D:/%E3%83%86%E3%82%B9%E3%83%88/a.png", null);
    expect(a).toEqual({ kind: "preview-file", file: "D:/テスト/a.png" });
  });

  it("percent-encodedな全角括弧パス → デコードしてプレビュー(file)", () => {
    // react-markdown が （ ） を %EF%BC%88 / %EF%BC%89 にエンコードするケース
    const enc = "/mnt/d/work/%E3%83%97%E3%83%AD%E3%82%B8%E3%82%A7%E3%82%AF%E3%83%88%EF%BC%88%E9%96%8B%E7%99%BA%EF%BC%89/x.png";
    const a = classifyMarkdownLink(enc, null);
    expect(a).toEqual({ kind: "preview-file", file: "/mnt/d/work/プロジェクト（開発）/x.png" });
  });

  it("WSL絶対パスの画像 → preview-file（/mnt のまま返しRust側で変換）", () => {
    const a = classifyMarkdownLink("/mnt/d/work/icons/phone.png", null);
    expect(a).toEqual({ kind: "preview-file", file: "/mnt/d/work/icons/phone.png" });
  });
});

it("文書、表、保存済みノートを別窓へ振り分け、通信先は従来どおりに扱う", () => {
  for (const name of ["書類.IPYNB", "notes.MD", "帳簿.tsv", "記録.csv", "案.mmd", "見本.json"]) {
    expect(classifyMarkdownLink(name, WS)).toEqual({ kind: "preview-file", file: WS + "\\" + name });
    expect(classifyMarkdownLink("https://example.test/" + name, WS).kind).toBe("external");
  }
});
