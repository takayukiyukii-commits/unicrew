import { findPathMatches } from "../file-link";
import { hostCwd } from "../host-path";
import { toOpenFileArg } from "../terminal-links";

/**
 * 返事の文字からファイルの場所を読み、作業フォルダの中の物だけを開く。
 * 場所は AI が書いた文字なので信用しない。探す前と見つけた後の2回、作業フォルダの下かを確かめる。
 */

// 拡張子の付いたファイル名と同じ形の、道具やコードの名前。返事によく出るが、ファイルではない。
const notFile = /^(?:(?:process|import\.meta)\.env|(?:console|math)\.log|(?:node|next|vue|nuxt|react|three|express|chart|d3|alpine|discord|electron|angular|ember|backbone|moment|p5)\.js|(?!.*\.(?:[cm]?js|css)\.map$)[\w$.]+\.map)$/i;

/** 1語がまるごとファイルの場所のときだけ、行番号を外した場所を返す。 */
export function writtenFile(text: string): string | null {
  const [hit, ...rest] = findPathMatches(text);
  return hit && !rest.length && hit.start === 0 && hit.end === text.length && !notFile.test(text) ? hit.openPath : null;
}

/** リンクの行き先から場所を読む。住所として使えず空になった物は、表示の文字から読む。 */
export function linkedFile(href: string | undefined, text: string): string | null {
  if (!href) return writtenFile(text.trim());
  href = href.replace(/^file:\/\/(?=\/)/i, "");
  // ウェブの住所として読めなかった物（https://名前@… など）を、ファイルとして扱わない
  if (/^(?:[a-z][a-z\d+.-]+:|\/\/|[?#])/i.test(href)) return null;
  try {
    const path = decodeURIComponent(href.split("#", 1)[0]).replace(/:\d+(?:[:-]\d+)?$/, "")
      // Codex は Windows の場所を /D:/… とも書く
      .replace(/^\/(?=[a-z]:[\\/])/i, "");
    return path.trim() && !/[\\/]$/.test(path) ? path : null;
  } catch {
    return null;
  }
}

const absolute = (path: string) => /^(?:[a-z]:|[\\/]|~(?:[\\/]|$))/i.test(path.trim());

/** 作業フォルダから見た場所。外を指す・指すかもしれない物は null。 */
export function insideFolder(path: string, workspace: string): string | null {
  const windows = /^(?:[a-z]:|[\\/]{2})/i.test(workspace);
  const root = workspace.replace(/\\/g, "/").replace(/\/+$/, "");
  let rest = hostCwd(path.trim(), windows).replace(/\\/g, "/");
  if (absolute(rest)) {
    const same = (value: string) => windows ? value.toLowerCase() : value;
    // 区切りまで比べる（work と work2 を同じフォルダと読まない）
    if (!same(rest).startsWith(same(root) + "/")) return null;
    rest = rest.slice(root.length + 1);
  }
  const parts = rest.split("/").filter((part) => part && part !== ".");
  // Windows は名前の後ろの点と空白を落とすので、「.. 」も上のフォルダとして扱う。: は別のドライブや隠れた中身を指せる
  if (!parts.length || parts.some((part) => /^\.[.\s]+$/.test(part) || (windows && part.includes(":")))) return null;
  return parts.join("/");
}

/** 実物を探す。作業フォルダの中に無ければ null。 */
export async function findChatFile(path: string, workspace: string): Promise<string | null> {
  const wanted = insideFolder(path, workspace);
  if (!wanted) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  const found = await invoke<string | null>("resolve_file_candidate", { workspace: toOpenFileArg(workspace), rel: wanted });
  const actual = found && insideFolder(found, workspace);
  if (!actual) return null;
  // Rust は場所が合わないと、同じ名前の別のファイルを返す。書いてある場所と違う物は開かない
  const at = "/" + actual.toLowerCase();
  const asked = "/" + wanted.toLowerCase();
  return (absolute(path) ? at === asked : at.endsWith(asked)) ? found : null;
}
