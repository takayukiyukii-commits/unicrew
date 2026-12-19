import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BossDesk, useDeskEdits } from "@/components/office/OfficePanels";
import { emptyRun } from "@/lib/office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import { loadSettings } from "@/lib/storage";

vi.mock("@/lib/tauri", () => ({
  isTauri: () => true,
  referenceNames: async () => ({ entries: [{ kind: "file", name: "one.md" }], truncated: false }),
}));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));

it("別の相談でファイル名を選んだときは、次の Enter まで相談の作成にも送信にも進まない", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onSide = vi.fn();
  const send = vi.fn(() => true);
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
  const run = emptyRun(office);
  const noop = () => {};
  function Desk() {
    const [text, setText] = useState("");
    const edits = useDeskEdits(office.id, run.approval);
    return <BossDesk edits={edits} office={office} run={run} theme={officeTheme(office.theme)} text={text}
      setText={setText} settings={loadSettings()} picked={null} setPicked={noop} onSend={send}
      canSteer={false} onSteer={send} onRevise={noop} onApprove={noop} onPermission={noop}
      onStop={noop} onOpenFile={noop} onPickWorkspace={noop} onSide={onSide} />;
  }
  try {
    await act(async () => root.render(<Desk />));
    const field = container.querySelector<HTMLTextAreaElement>("[data-boss-composer]")!;
    const input = (text: string) => act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const enter = (repeat = false, code = "Enter") => act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code, bubbles: true, cancelable: true, repeat }));
    });
    await input("/");
    const commands=Array.from(container.querySelectorAll('[role="option"]'));
    expect(commands.map(el=>el.querySelector("code")?.textContent)).toEqual(["/model","/side","/btw","/clear","/compact","/goal"]);
    expect(commands[4].getAttribute("aria-disabled")).toBe("true");
    await input("/side @on");
    await enter();
    expect(field.value).toBe("/side @on");
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    const names = container.querySelectorAll('[role="option"]');
    expect(names).toHaveLength(1);
    expect(names[0].textContent).toContain("one.md");
    await enter();
    await enter(true);
    expect(field.value).toBe("/side @one.md ");
    expect(onSide).not.toHaveBeenCalled();
    // ソフトキーボードの改行は送信にならない。物理キーには code も付く。
    await enter(false, "");
    expect(onSide).not.toHaveBeenCalled();
    await enter();
    expect(onSide).toHaveBeenCalledTimes(1);
    expect(onSide).toHaveBeenCalledWith("/side @one.md ", "@one.md ");
    expect(send).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
