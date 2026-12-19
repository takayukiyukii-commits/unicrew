"use client";

import { createContext, useContext, useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import type { Components, ExtraProps } from "react-markdown";
import { t } from "@/lib/i18n";
import { findChatFile, linkedFile, writtenFile } from "@/lib/office/chat-file";
import { useOfficeT } from "@/lib/office/i18n";
import { showToast } from "@/lib/toast";
import { linkTarget, profileKey, webUrl, type BrowserPrefs, type LinkClick } from "@/lib/web-address";
import { isTauri } from "@/lib/tauri";
import { mailLink, openFloatingPage, openMail, openSystemPage } from "@/lib/web-view";
import type { WebVisit } from "../BrowserPane";

type Destination = "side" | "floating" | "system";
type WebHandler = (url: string, event: LinkClick, pull?: boolean) => Promise<Destination>;

export const WebLinks = createContext<WebHandler>(async (url) => {
  await openSystemPage(url);
  return "system";
});

export async function visitLink(input: string, click: LinkClick, pull: boolean | undefined, settings: BrowserPrefs,
  available: boolean, inside: (visit: WebVisit) => void): Promise<Destination> {
  const url = webUrl(input);
  if (!url) throw new Error("WEB_URL");
  if (linkTarget(url, click, settings, available, pull) === "system") {
    await openSystemPage(url.href);
    return "system";
  }
  const profile = profileKey(settings.browserProfile);
  if (settings.browserFloating === true) {
    await openFloatingPage(url.href, profile);
    return "floating";
  }
  inside({ url: url.href, profile });
  return "side";
}

/** 確定した返事の中のファイル名を開く先。作業フォルダが無い会話では null のまま＝ただの文字。 */
export const FileLinks = createContext<{ workspace: string; open: (file: string) => void } | null>(null);

/** 2回目のクリックを待つ時間。OS の初期値（500ミリ秒）まで待つと、押しても動かないように見える。 */
const DOUBLE_CLICK = 300;

// button にすると会話内検索の文字から外れるので、文字のまま押せるようにする。
export function FileLink({ path, as: Tag, children }: { path: string; as: "code" | "span"; children: ReactNode }) {
  const files = useContext(FileLinks);
  const { t: tr } = useOfficeT();
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      clearTimeout(waiting.current);
    };
  }, []);
  if (!files) return <Tag>{children}</Tag>;
  // 探すのは押したときだけ。表示のたびにフォルダを調べない。
  const open = (page: Document) => {
    const selected = () => page.getSelection()?.toString() ?? "";
    const before = selected();
    // 探している間に会話を離れた・文字を選び始めたときは、開かない。
    void findChatFile(path, files.workspace).then((found) => {
      if (!shown.current || (selected() && selected() !== before)) return;
      if (found) files.open(found);
      else showToast(tr("file.notInFolder", { path }), "error");
    }, (error) => {
      console.warn("返事の中のファイルを探せませんでした", error);
      if (shown.current) showToast(tr("file.openFailed"), "error");
    });
  };
  return <Tag role="link" tabIndex={0} data-file-link="" title={tr("file.openNamed", { path })}
    className="cursor-pointer font-mono underline underline-offset-2"
    onClick={(event) => {
      // ダブルクリックで名前を選ぶ人のために少し待ち、2回目が来たとき・文字を選んだときは開かない。
      clearTimeout(waiting.current);
      const page = event.currentTarget.ownerDocument;
      const selecting = () => !!page.getSelection()?.toString();
      if (event.detail > 1 || selecting()) return;
      // 読み上げソフトなどからの操作には、2回目が無い。
      if (!event.detail) return open(page);
      waiting.current = setTimeout(() => { if (!selecting()) open(page); }, DOUBLE_CLICK);
    }}
    onKeyDown={(event) => {
      if (event.key !== "Enter" || event.repeat || event.nativeEvent.isComposing) return;
      event.preventDefault();
      open(event.currentTarget.ownerDocument);
    }}>{children}</Tag>;
}

/** バッククォートで囲まれた1語が、まるごとファイルの場所のときだけ押せるようにする。 */
export function FileCode({ children }: { children?: ReactNode }) {
  const path = typeof children === "string" ? writtenFile(children) : null;
  return path ? <FileLink path={path} as="code">{children}</FileLink> : <code>{children}</code>;
}

type Nodes = NonNullable<ExtraProps["node"]>["children"];
const words = (nodes: Nodes = []): string =>
  nodes.map((n) => n.type === "text" ? n.value : n.type === "element" ? words(n.children) : "").join("");

// 会話中で本人が選んだリンクに限る。ファイルは作業フォルダの中かを確かめてから開く。
export const chatLinks: Components = {
  a: function ChatLink({ children: content, href, title, node }) {
    const visit = useContext(WebLinks);
    const files = useContext(FileLinks);
    const link = webUrl(href);
    const file = files && !link ? linkedFile(href, words(node?.children)) : null;
    // リンクの中のファイル名を、別の押せる物として重ねない。
    const children = <FileLinks.Provider value={null}>{content}</FileLinks.Provider>;
    if (file) return <FileLink path={file} as="span">{children}</FileLink>;
    if (!link) {
      if (href?.startsWith("#")) return <a href={href} title={title}>{children}</a>;
      if (href && mailLink(href)) return <a href={href} title={title} target="_blank" rel="noopener noreferrer" onClick={(event) => {
        if (!isTauri()) return;
        event.preventDefault();
        event.stopPropagation();
        void openMail(href).catch(() => showToast(t("web.failed"), "error"));
      }}>{children}</a>;
      return <span title={title}>{children}</span>;
    }
    const follow = (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button > 1 || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      void visit(link.href, event).catch(() => showToast(t("web.failed"), "error"));
    };
    return <a className="underline underline-offset-2" href={link.href} title={title ?? link.href}
      target="_blank" rel="noopener noreferrer" onClick={follow} onAuxClick={follow}>{children}</a>;
  },
};
