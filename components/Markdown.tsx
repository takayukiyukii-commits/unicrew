"use client";

import { createContext, memo, useContext, useEffect, useState } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps, type Options, type UrlTransform } from "react-markdown";
import { useTranslation } from "@/lib/i18n";
import { replyDirectives } from "@/lib/office/reply-actions";
import { useRemarkPlugins } from "@/lib/remark-plugins";
import { closedFence, mathDisplay, mayContainMath, type MarkdownSettings } from "@/lib/markdown-formats";
import { MarkdownTable } from "./DocumentTable";
import { Formula, Mermaid } from "./MarkdownGraphics";
import { MessageCopyButton } from "./office/MessageCopyButton";
import { FileCode } from "./office/WebLinks";

type MathPlugin = typeof import("remark-math").default;
const Format = createContext({ source: "", math: false, diagrams: false, copy: false, files: false });

function original(source: string, node: ExtraProps["node"]) {
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  return start == null || end == null ? "" : source.slice(start, end);
}

type Nodes = NonNullable<ExtraProps["node"]>["children"];
function codeText(nodes: Nodes): string {
  return nodes.map((n) => n.type === "text" ? n.value : n.type === "element" ? codeText(n.children) : "").join("");
}

// 画面の文字は拾わず、解析結果からコードだけを写す。末尾の改行は記法が足した1つだけ外す。
const CodeFrame: NonNullable<Components["pre"]> = ({ node, children, ...props }) => {
  const text = codeText(node?.children ?? []).replace(/\r?\n$/, "");
  if (!text.trim()) return <pre {...props}>{children}</pre>;
  return <div className="code-frame">
    <pre {...props}>{children}</pre>
    <div className="code-frame-copy"><MessageCopyButton text={text} code /></div>
  </div>;
};

const PlainCode: NonNullable<Components["code"]> = ({ node: _node, children, className, ...props }) =>
  className ? <code {...props} className={className}>{children}</code> : <FileCode>{children}</FileCode>;

// 本文が伸びても描画済みの図と開いた原文を作り直さない。記法の区切りは解析結果から拾う。
const graphics: Components = {
  pre: function Block({ node, children, ...props }) {
    const { source, math, diagrams, copy } = useContext(Format);
    const code = node?.children[0];
    if (code?.type === "element" && code.tagName === "code" && code.children[0]?.type === "text") {
      const classes = code.properties.className;
      const tags = Array.isArray(classes) ? classes : [];
      const raw = original(source, node);
      const value = code.children[0].value;
      if (math && tags.includes("math-display") && tags.includes("language-math")) {
        return <Formula key={value} tex={value} block source={raw} />;
      }
      const graph = diagrams && (tags.includes("language-mermaid") || tags.includes("language-mmd"));
      const formula = math && tags.includes("language-math");
      if ((graph || formula) && raw) {
        const body = value.replace(/\r?\n$/, "");
        if (closedFence(raw, body ? body.split(/\r\n|\r|\n/).length : 0)) {
          if (graph) return <Mermaid key={body} source={body} />;
          return <Formula key={body} tex={body} block source={raw} />;
        }
      }
    }
    return copy ? <CodeFrame {...props} node={node}>{children}</CodeFrame> : <pre {...props}>{children}</pre>;
  },
  code: function Inline({ node, children, className, ...props }) {
    const { source, math, files } = useContext(Format);
    if (math && typeof children === "string" && className?.includes("math-inline")) {
      const raw = original(source, node);
      const block = mathDisplay(className, raw);
      if (block !== null) return <Formula key={children} tex={children} source={raw} block={block} />;
    }
    if (files && !className) return <FileCode>{children}</FileCode>;
    return <code {...props} className={className}>{children}</code>;
  },
};

/** ほかのサーバーへ取りに行く画像の住所。読み方はブラウザに合わせる（「//相手/…」も外）。 */
function outsidePicture(src: unknown): string | null {
  try {
    const url = new URL(String(src), globalThis.location?.href ?? "http://localhost/");
    return /^https?:$/.test(url.protocol) && url.host !== globalThis.location?.host ? url.href : null;
  } catch { return null; }
}

type Part = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Part[] };

/**
 * 外の画像は、表示しただけでは取りに行かない。住所に混ぜた文や、開いた時刻が相手に届くため。
 * 代わりに、押したら開くリンクにする。リンクの中の画像（README の印など）は、そのリンクの文字にする。
 */
const keepPicturesInside = (name: (alt: string, linked: boolean) => string) => () => (root: Part) => {
  const visit = (node: Part, linked: boolean) => {
    node.children = node.children?.map((child) => {
      const url = child.tagName === "img" ? outsidePicture(child.properties?.src) : null;
      if (!url) {
        visit(child, linked || child.tagName === "a");
        return child;
      }
      const text: Part = { type: "text", value: name(String(child.properties?.alt ?? "").trim(), linked) };
      return linked ? text : { type: "element", tagName: "a", properties: { href: url, title: url }, children: [text] };
    });
  };
  visit(root, false);
};

// 既定の変換は D:/… や file:///… を空にする。空のままだと、押したとき表示の名前だけで探し、同じ名前の別のファイルを開きうる。
const keepDrive: UrlTransform = (url, key, node) => {
  if (key !== "href") return defaultUrlTransform(url);
  if (/^(?:[a-z]:(?:[\\/]|%5c)|file:\/\/\/)/i.test(url)) return url;
  // 開けない種類の住所（vscode://… など）は、空（＝表示の名前で探す）にせず、どこへも行かない印にする。
  return defaultUrlTransform(url) || (/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? "unsupported:" : "");
};

// 返事が1文字ずつ届く間も親は描き直す。渡す物が同じなら、済んだ返事を解析し直さない（会話が長いほど効く）。
// remark-gfm を直接 import しないこと（理由は lib/remark-plugins.ts）。
export const Markdown = memo(function Markdown({ format, copyCode = true, openFiles = false, actions = false, ...props }: Omit<Options, "remarkPlugins" | "rehypePlugins"> & {
  format?: MarkdownSettings;
  /** 書きかけの返事では、途中までのコードを写させない。 */
  copyCode?: boolean;
  /** 確定した返事だけ。囲まれたファイル名を押して開けるようにする。 */
  openFiles?: boolean;
  /** 依頼文やファイルの候補は、操作先の入力欄がある確定済みの返事だけ。 */
  actions?: boolean;
}) {
  const { t } = useTranslation();
  const defaults = useRemarkPlugins();
  const source = props.children ?? "";
  // 画像の出し方を呼ぶ側が決めている所（書きかけの返事など）は、そちらに任せる。
  const pictures = source.includes("![") && !props.components?.img
    ? [keepPicturesInside((alt, linked) => linked ? alt || t("format.picture")
      : alt ? t("format.openPictureNamed", { name: alt }) : t("format.openPicture"))] : undefined;
  const plugins = actions && /:(?:artifact-template|codex-followup|codex-file-citation)/.test(source)
    ? [...defaults, replyDirectives] : defaults;
  const math = format?.mathRendering === true && mayContainMath(source);
  const diagrams = !!format && format.renderDiagrams !== false && /(?:`{3,}|~{3,})[ \t]*(?:mermaid|mmd)\b/.test(source);
  const [mathPlugin, setMathPlugin] = useState<MathPlugin>();
  useEffect(() => {
    if (!math || mathPlugin) return;
    let live = true;
    void import("remark-math").then((m) => {
      if (live) setMathPlugin(() => m.default);
    }).catch((error) => { console.warn("数式を読み込めないため元の文章を表示します", error); });
    return () => { live = false; };
  }, [math, mathPlugin]);
  const renderMath = math && !!mathPlugin;
  const urls = openFiles ? keepDrive : undefined;
  if (!renderMath && !diagrams) return <ReactMarkdown urlTransform={urls} rehypePlugins={pictures} {...props}
    components={format ? { table: MarkdownTable, ...(copyCode ? { pre: CodeFrame } : {}),
      ...(openFiles ? { code: PlainCode } : {}), ...props.components } : props.components}
    remarkPlugins={plugins} />;
  return <Format.Provider value={{ source, math: renderMath, diagrams, copy: copyCode, files: openFiles }}>
    <ReactMarkdown urlTransform={urls} rehypePlugins={pictures} {...props} components={{ ...graphics, table: MarkdownTable, ...props.components }}
      remarkPlugins={renderMath ? [...plugins, mathPlugin] : plugins} />
  </Format.Provider>;
});
