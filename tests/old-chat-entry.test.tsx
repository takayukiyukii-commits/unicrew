// 前の版からの人が「前のチャット」を字で見つけられるか。初めての人には場所を取らないか。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Sidebar } from "@/components/Sidebar";
import { setLocale } from "@/lib/i18n";
import type { Thread } from "@/lib/types";

const thread = { id: "t", title: "昔の会話", messages: [], createdAt: 1, updatedAt: 1 } as unknown as Thread;

it.each([["会話を開いた一覧", true], ["畳んだ一覧", false]])("%sでは、前の会話がある人にだけ「前のチャット」を字で出す", async (_name, compact) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const open = vi.fn();
  const noop = () => {};
  const draw = (threads: Thread[]) => act(async () => root.render(<Sidebar threads={threads} activeThreadId={null} mainView="office" compactChat={compact} collapsed
    explorerOpen={false} onSelect={noop} onOpenOffice={noop} onDelete={noop} onOpenSettings={noop} onOpenAddons={noop} onOpenTerminal={noop}
    onToggleExplorer={noop} onExpand={noop} onOpenClassic={open} />));
  const entries = () => [...host.querySelectorAll("button")].filter((b) => [b.textContent, b.getAttribute("aria-label")].includes("前のチャット"));
  try {
    await draw([]);
    expect(entries().map((b) => b.textContent)).toEqual([""]);
    await draw([thread]);
    expect(entries().map((b) => b.textContent)).toEqual(["前のチャット"]);
    await act(async () => entries()[0].click());
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
