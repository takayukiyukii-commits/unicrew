/**
 * 答えを待つ確認の窓。「はい」のときだけ true を返す。
 *
 * デスクトップ版の window.confirm はダイアログの部品が「答えを待たない関数」に差し替えるため、
 * 窓が出ないまま、いつも「はい」の扱いになる。画面の確認はすべてここを通す。
 * 待っている間に状態が変わることがあるので、答えを受け取った後に今の状態を見直してから実行する。
 */
import { getLocale, t } from "./i18n";
import { isTauri } from "./tauri";

const waiting = new Set<string>();

export async function askUser(body: string, labels?: { ok: string; cancel: string }): Promise<boolean> {
  // 続けて押されても、同じ確認の窓は1つだけにする。
  if (waiting.has(body)) return false;
  waiting.add(body);
  try {
    if (!isTauri()) return window.confirm(body) === true;
    const { confirm } = await import("@tauri-apps/plugin-dialog");
    const locale = getLocale();
    return await confirm(body, {
      title: "UNICREW",
      kind: "warning",
      okLabel: labels?.ok ?? t("common.ok", locale),
      cancelLabel: labels?.cancel ?? t("common.cancel", locale),
    }) === true;
  } catch (error) {
    // 確かめられないときは実行しない。
    console.warn("確認の窓を出せませんでした", error);
    return false;
  } finally {
    waiting.delete(body);
  }
}
