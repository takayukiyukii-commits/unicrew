import { t } from "./i18n";
import { showToast } from "./toast";
import { webUrl } from "./web-address";
import { openSystemPage } from "./web-view";

/** 外のページを、いつも使っているブラウザで開く。 */
export function openOutside(url: string) {
  return openSystemPage(url).catch(() => showToast(t("web.failed"), "error"));
}

/**
 * 外のページへのリンクを、いつも使っているブラウザに渡す。アプリの窓からは新しい窓を開けず、
 * そのまま進むとアプリの画面が消えるため。先に受け止めたリンクには触らない。
 */
export function followOutsideLinks(view: Window): () => void {
  const go = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button > 1) return;
    const link = (event.composedPath()[0] as Element | undefined)?.closest?.("a[href]");
    if (!link) return;
    let url: URL | null | undefined;
    try { url = webUrl(new URL(link.getAttribute("href")!, link.baseURI).href); } catch { /* 開ける住所ではない */ }
    if (!url || url.origin === view.location.origin || url.origin === window.location.origin) return;
    event.preventDefault();
    void openOutside(url.href);
  };
  view.addEventListener("click", go);
  view.addEventListener("auxclick", go);
  return () => { view.removeEventListener("click", go); view.removeEventListener("auxclick", go); };
}
