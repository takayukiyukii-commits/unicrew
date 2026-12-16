import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ImportedHistory } from "@/components/office/ImportedHistory";

it("AI がこの続きで話していないときは、続きから始まるとは言わない", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const chat = { key: "k", messages: [{ role: "user" as const, text: "直して" }], session: "ses_1" };
  const draw = (node: React.ReactNode) => act(async () => root.render(node));
  await draw(<ImportedHistory chat={chat} connected />);
  expect(host.textContent).toContain("続きから始まります");
  await draw(<ImportedHistory chat={chat} preview />);
  expect(host.textContent).toContain("続きから始まります");
  await draw(<ImportedHistory chat={chat} />);
  expect(host.textContent).not.toContain("続きから始まります");
  expect(host.textContent).toContain("いまの AI はこの内容を知りません");
  await draw(null);
  host.remove();
  vi.unstubAllGlobals();
});
