import { expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PermissionPromptModal } from "@/components/PermissionPromptModal";
import { t } from "@/lib/i18n";

it.each(["file_path", "path"])("書き込み先が %s で届いても、場所を見せる", (key) => {
  for (const toolName of ["Write", "Edit", "Read"]) {
    const pending = { sessionId: "s", requestId: "r", toolName, input: { [key]: "D:/work/大事.txt" } };
    expect(renderToStaticMarkup(<PermissionPromptModal pending={pending} onDecide={() => {}} />)).toContain("D:/work/大事.txt");
  }
});

const shown = (toolName: string, input: Record<string, unknown>) =>
  renderToStaticMarkup(<PermissionPromptModal pending={{ sessionId: "s", requestId: "r", toolName, input }} onDecide={() => {}} />);

it("項目に分けられない中身しか無いときは、それをそのまま見せる", () => {
  for (const toolName of ["Write", "Bash", "deploy"]) expect(shown(toolName, { text: "(Only the first 5 of 9) 中身" })).toContain("(Only the first 5 of 9) 中身");
});

it("ほかの拡張が置き換えた read は、低リスクの「ファイルを読む」と見せない", () => {
  const safe = [t("permission.riskLow"), t("permission.summaryRead", { path: "a.txt" })];
  for (const words of safe) expect(shown("Read", { file_path: "a.txt" })).toContain(words);
  const html = shown("read", { path: "a.txt" });
  for (const words of safe) expect(html).not.toContain(words);
  expect(html).toContain("a.txt");
});
