import { chatReference, findChatReference } from "@/lib/office/chat-reference";
import { loadOffices } from "@/lib/office/store";
import type { Office, Staff } from "@/lib/office/types";
import type { OfficeKey } from "@/lib/office/i18n";
import { tryWriteClipboard } from "@/lib/tauri";
import { notify } from "@/lib/notices";

export function copyReference(office: Office, member: Staff, t: (key: OfficeKey) => string) {
  const notice = (body: string, kind: "info" | "error" = "error") => notify({ key: "copyReference", body, kind });
  const reference = chatReference(office, member);
  if (!reference || !findChatReference(reference, loadOffices())) {
    notice(t("ref.missing"));
    return;
  }
  void tryWriteClipboard(reference).then((ok) => {
    if (ok) notice(t("ref.done"), "info");
    else notice(t("ref.failed"));
  }, (error) => {
    console.warn("会話の参照をコピーできませんでした", error);
    notice(t("ref.failed"));
  });
}
