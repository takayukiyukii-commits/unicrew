import { getLocale } from "../../i18n";
import { FILE_NAME, type Why } from "../../remote/desk/contract";
import { phoneFilePut, phoneFilesDrop, phoneFilesFolder, phoneFilesPlace } from "../../tauri";
import { officeT } from "../i18n";

/**
 * スマホの RUNner から届いた資料。この PC の会話ごとのフォルダに置き、会話には名前だけを足す。
 * 会話の記録に名前が残るので、預かっている指示・閉じた会話・開き直したあとでも、AI は同じ資料を読める。
 */

/** 1つの大きさと、1回に付けられる数。src-tauri/src/phone_files.rs の MAX_FILE・MAX_COUNT と同じ。 */
export const PAPER_BYTES = 30 * 1024 * 1024;
export const PAPER_COUNT = 8;

const reasons: readonly string[] = ["bad", "too_big", "files"] satisfies Why[];
const reasonOf = (error: unknown) => reasons.includes(String(error)) ? String(error) as Why : "failed";

/** 書いている途中の一片。同じ資料の片は、届いた順に1つずつ書く。 */
const writing = new Map<string, Promise<void>>();
/** 会話ごとの置き場。資料の無い会話は undefined。 */
const folders = new Map<string, string | undefined>();

export async function putPaper({ id, name, size, at, d }: Record<string, unknown>): Promise<{ data: { got: number } } | { why: Why }> {
  if (typeof id !== "string" || typeof name !== "string" || name.length > FILE_NAME || !Number.isSafeInteger(size) || !Number.isSafeInteger(at) ||
    (at as number) < 0 || typeof d !== "string") return { why: "bad" };
  const put = (writing.get(id) ?? Promise.resolve()).then(() => phoneFilePut(id, name, size as number, at as number, d));
  const end = put.then(() => {}, () => {});
  writing.set(id, end);
  try {
    return { data: { got: await put } };
  } catch (error) {
    return { why: reasonOf(error) };
  } finally {
    if (writing.get(id) === end) writing.delete(id);
  }
}

/** 送り終えた資料を、会話の置き場へ移す。返すのは置き場での名前。同じ会話へもう一度渡しても増えない。 */
export async function placePapers(chat: string, ids: string[]): Promise<string[] | Why> {
  try {
    const { folder, names } = await phoneFilesPlace(chat, ids);
    if (names.length !== ids.length) return "failed";
    folders.set(chat, folder);
    return names;
  } catch (error) {
    return reasonOf(error);
  }
}

/** この会話に届いた資料の置き場。1つも届いていなければ undefined。 */
export async function paperFolder(chat: string): Promise<string | undefined> {
  if (!folders.has(chat)) {
    try {
      const found = await phoneFilesFolder(chat);
      // 確かめている間に届いていれば、そちらを使う
      if (!folders.has(chat)) folders.set(chat, found ?? undefined);
    } catch {
      return; // 次に送るときに確かめ直す
    }
  }
  return folders.get(chat);
}

export async function dropPapers(chat: string) {
  folders.delete(chat);
  try {
    await phoneFilesDrop(chat);
  } catch {
    console.warn("消した会話に届いていた資料を消せませんでした。期限が来たときに消します");
  }
}

/** 依頼の最後に足す、付けた資料の名前。 */
export function paperNote(names: readonly string[]) {
  const locale = getLocale();
  return names.length ? "\n\n" + officeT("attach.names", locale, { names: names.join(locale === "en" ? ", " : "、") }) : "";
}

const around = (["ja", "en"] as const).map((locale) => officeT("attach.names", locale, { names: "\n" }).split("\n"));
/** 資料の名前を外した、本人の文。 */
export function withoutPapers(text: string) {
  const at = text.lastIndexOf("\n\n"), last = text.slice(at + 2);
  return at >= 0 && around.some(([before, after]) => last.startsWith(before) && last.endsWith(after)) ? text.slice(0, at) : text;
}
