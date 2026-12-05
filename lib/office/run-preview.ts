/**
 * RUNner の仕事で AI が作ったページを、PC の中でそのまま見るための部品（画面に触らない）。2026-12-04 追加（RUNner で Web の仕事をしたら、UNICREW の中でプレビューを見られるように）
 *
 * 記録（<作業の置き場>/.run-runner.log・AI の出力そのもの）から、次の2つを拾う：
 * - 開発中のサイトの URL（localhost・127.0.0.1・0.0.0.0）＝道具の結果・AI の文・Codex のコマンドの出力に出たもの
 * - AI が書いた .html のファイル＝Claude Code の Write／Edit／MultiEdit、Codex の file_change
 * 拾った物は RUNner の仕事の欄に［見る］ボタンで出し、UNICREW のプレビュー窓（lib/preview-window.ts）で開く。
 * 🚨 外の公開 URL は拾わない（AI の文に出た知らないサイトを、押させる形で並べない）。依頼が変わったら前の依頼の物は消す
 */

export type RunPreview = { kind: "url"; url: string } | { kind: "file"; file: string };

/** 並べる数（新しい順） */
export const RUN_PREVIEW_MAX = 5;

const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d{1,5})?(?:\/[^\s"'`<>)\]}、。，]*)?/gi;
const HTML = /\.(html?|xhtml)$/i;
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** 文の中の開発中のサイトの URL（0.0.0.0 は開けないので localhost に寄せる・末尾の句読点は落とす） */
export function localUrlsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(LOCAL_URL)) {
    const u = m[0].replace(/[.,;:!?]+$/, "").replace("://0.0.0.0", "://localhost");
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

/** 作業の置き場からの道（相対なら置き場につなぐ）。Windows の C:\… と / で始まる道はそのまま */
export function absPath(p: string, folder: string): string {
  const x = p.trim();
  if (/^[a-zA-Z]:[\\/]/.test(x) || x.startsWith("/") || x.startsWith("\\\\")) return x;
  return `${folder.replace(/[\\/]+$/, "")}/${x.replace(/^\.[\\/]/, "")}`;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === "string" ? c : str(obj(c)?.text))).join("\n");
  return "";
}

/**
 * 記録の末尾から、見られるページを拾う（新しい順・RUN_PREVIEW_MAX まで）。
 * prev（前の回の結果）は、始まりの行が末尾から押し出されたときに引き継ぐ。末尾に新しい依頼の始まりがあれば、それより前の物は捨てる
 */
export function runPreviews(tail: string, folder: string, prev: RunPreview[] = []): RunPreview[] {
  let list: RunPreview[] = [...prev].reverse(); // 古い順で積む
  const add = (p: RunPreview) => {
    const key = p.kind === "url" ? `u:${p.url}` : `f:${p.file.toLowerCase().replace(/\\/g, "/")}`;
    list = list.filter((x) => (x.kind === "url" ? `u:${x.url}` : `f:${x.file.toLowerCase().replace(/\\/g, "/")}`) !== key);
    list.push(p);
  };
  const urls = (t: string) => { for (const u of localUrlsIn(t)) add({ kind: "url", url: u }); };
  const file = (p: string) => { if (p && HTML.test(p.trim())) add({ kind: "file", file: absPath(p, folder) }); };
  for (const raw of tail.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    let o: Record<string, unknown> | null = null;
    try { o = obj(JSON.parse(line)); } catch { continue; }
    if (!o) continue;
    const type = str(o.type);
    if (type === "run.started") { list = []; continue; }
    if (type === "assistant" || type === "user") {
      // Claude Code：assistant＝文と道具の呼び出し／user＝道具の結果（開発サーバーを起動したときの出力など）
      const content = obj(o.message)?.content;
      if (!Array.isArray(content)) continue;
      for (const b0 of content) {
        const b = obj(b0);
        if (!b) continue;
        if (b.type === "text") urls(str(b.text));
        else if (b.type === "tool_use" && WRITE_TOOLS.has(str(b.name))) file(str(obj(b.input)?.file_path));
        else if (b.type === "tool_result") urls(textOf(b.content));
      }
    } else if (type === "item.completed") {
      // Codex：コマンドの出力・文・ファイルの変更
      const item = obj(o.item);
      const kind = str(item?.type);
      if (kind === "command_execution" || kind === "local_shell_call") urls(str(item?.aggregated_output));
      else if (kind === "agent_message") urls(str(item?.text));
      else if (kind === "file_change" && Array.isArray(item?.changes)) for (const c of item.changes as unknown[]) file(str(obj(c)?.path));
    }
  }
  return list.reverse().slice(0, RUN_PREVIEW_MAX);
}

/** ボタンに出す短い名前（URL はホストと道・ファイルは名前だけ） */
export function previewLabel(p: RunPreview): string {
  if (p.kind === "url") return p.url.replace(/^https?:\/\//, "").slice(0, 60);
  const name = p.file.split(/[\\/]/).pop() ?? p.file;
  return name.slice(0, 60);
}
