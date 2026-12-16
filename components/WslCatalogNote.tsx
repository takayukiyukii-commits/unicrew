import { useTranslation } from "@/lib/i18n";

/** 設定の画面で、WSL の Codex の一覧がまだ無いときの文。ボタンを押すまで WSL は起こさない。 */
export function WslCatalogNote({ failed, loading, refresh }: { failed: boolean; loading: boolean; refresh: () => void }) {
  const { t } = useTranslation();
  return <span data-wsl-catalog="">{loading ? t("codexPlace.check") : <>{t(failed ? "codexPlace.listFailed" : "codexPlace.listUnread")}{" "}
    <button type="button" className="underline" onClick={refresh}>{t(failed ? "compact.checkAgain" : "codexPlace.checkNow")}</button></>}</span>;
}
