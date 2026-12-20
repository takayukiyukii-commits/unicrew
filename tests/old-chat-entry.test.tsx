// 前のチャットは撤去した。前の会話がある人にも、一覧に入口を出さない。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Sidebar } from "@/components/Sidebar";
import { setLocale } from "@/lib/i18n";
import type { Thread } from "@/lib/types";

const thread = { id: "t", title: "昔の会話", messages: [], createdAt: 1, updatedAt: 1 } as unknown as Thread;

it.each([["会話を開いた一覧", true], ["畳んだ一覧", false]])("%sでは、前の会話があっても「前のチャット」を出さない", async (_name, compact) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const noop = () => {};
  const draw = (threads: Thread[]) => act(async () => root.render(<Sidebar threads={threads} activeThreadId={null} mainView="office" compactChat={compact} collapsed
    explorerOpen={false} onSelect={noop} onOpenOffice={noop} onDelete={noop} onOpenSettings={noop} onOpenAddons={noop} onOpenTerminal={noop}
    onToggleExplorer={noop} onExpand={noop} />));
  const entries = () => [...host.querySelectorAll("button")].filter((b) =>
    [b.textContent ?? "", b.getAttribute("aria-label") ?? "", b.title].some((text) => text.includes("前のチャット")));
  try {
    await draw([]);
    expect(entries()).toEqual([]);
    await draw([thread]);
    expect(entries()).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
