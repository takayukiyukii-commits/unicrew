/**
 * アプリを止める前の確認。終了キー・通知領域の終了・更新の入れ替えが、同じ判定と同じ窓を使う。
 */
import { pendingEdits, savingEdits } from "./office/file-edits";
import { hasReviewDrafts } from "./office/github-actions";
import { recording } from "./page-recording";
import { nativeRisks, type QuitRisk } from "./quit-shortcut";
import { isTauri, quitRisks } from "./tauri";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** この窓の中だけで分かるもの（書きかけ・保存前の変更・録画・確認待ち）。 */
export function localReview(): { risks: QuitRisk[]; saving: boolean } {
  const risks: QuitRisk[] = [];
  // 右の欄と GitHub の画面の書きかけは、閉じた後も残るので画面の印では分からない。
  if (document.querySelector("[data-quit-draft]") || hasReviewDrafts()) risks.push("draft");
  if (document.querySelector("[data-quit-edits]") || pendingEdits().length) risks.push("edits");
  if (document.querySelector("[data-quit-work]")) risks.push("agent");
  const phase = recording.read().phase;
  if (phase === "ready" || phase === "recording") risks.push("video");
  return {
    risks,
    saving: !!document.querySelector("[data-quit-saving]") || savingEdits() || phase === "starting" || phase === "stopping" || phase === "saving",
  };
}

/**
 * 窓の中と PC 側をまとめて調べる。調べられなかったときは「無い」とは言わず unknown を入れる。
 * editor＝エディターの窓は自分で未保存を確かめずに閉じられる（更新の入れ替え）ので、開いていれば知らせる。
 */
export async function reviewWork({ editor = false } = {}): Promise<{ risks: QuitRisk[]; saving: boolean }> {
  const local = localReview();
  const risks = new Set(local.risks);
  let saving = local.saving;
  try {
    for (const risk of nativeRisks(await quitRisks()) ?? []) risks.add(risk);
  } catch (error) {
    if (String(error).includes("QUIT_WRITING")) saving = true;
    else {
      console.warn("動いている作業を確かめられませんでした", error);
      risks.add("unknown");
    }
  }
  if (editor) {
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      if (await WebviewWindow.getByLabel("editor")) risks.add("editor");
    } catch { risks.add("unknown"); }
  }
  return { risks: [...risks], saving };
}

export function riskLines(risks: QuitRisk[], t: Translate): string {
  return risks.map((risk) => t("quit." + risk)).join("\n");
}
