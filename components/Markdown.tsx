"use client";

import { createContext, memo, useContext, useEffect, useState } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps, type Options, type UrlTransform } from "react-markdown";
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

// 既定の変換は D:/… や file:///… を空にする。空のままだと、押したとき表示の名前だけで探し、同じ名前の別のファイルを開きうる。
const keepDrive: UrlTransform = (url, key, node) => {
  if (key !== "href") return defaultUrlTransform(url);
  if (/^(?:[a-z]:(?:[\\/]|%5c)|file:\/\/\/)/i.test(url)) return url;
  // 開けない種類の住所（vscode://… など）は、空（＝表示の名前で探す）にせず、どこへも行かない印にする。
  return defaultUrlTransform(url) || (/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? "unsupported:" : "");
};

// 返事が1文字ずつ届く間も親は描き直す。渡す物が同じなら、済んだ返事を解析し直さない（会話が長いほど効く）。
// remark-gfm を直接 import しないこと（理由は lib/remark-plugins.ts）。
export const Markdown = memo(function Markdown({ format, copyCode = true, openFiles = false, actions = false, ...props }: Omit<Options, "remarkPlugins"> & {
  format?: MarkdownSettings;
  /** 書きかけの返事では、途中までのコードを写させない。 */
  copyCode?: boolean;
  /** 確定した返事だけ。囲まれたファイル名を押して開けるようにする。 */
  openFiles?: boolean;
  /** 依頼文やファイルの候補は、操作先の入力欄がある確定済みの返事だけ。 */
  actions?: boolean;
}) {
  const defaults = useRemarkPlugins();
  const source = props.children ?? "";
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
  if (!renderMath && !diagrams) return <ReactMarkdown urlTransform={urls} {...props}
    components={format ? { table: MarkdownTable, ...(copyCode ? { pre: CodeFrame } : {}),
      ...(openFiles ? { code: PlainCode } : {}), ...props.components } : props.components}
    remarkPlugins={plugins} />;
  return <Format.Provider value={{ source, math: renderMath, diagrams, copy: copyCode, files: openFiles }}>
    <ReactMarkdown urlTransform={urls} {...props} components={{ ...graphics, table: MarkdownTable, ...props.components }}
      remarkPlugins={renderMath ? [...plugins, mathPlugin] : plugins} />
  </Format.Provider>;
});
