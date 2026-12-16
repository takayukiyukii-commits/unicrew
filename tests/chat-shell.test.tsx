import { ExplorerPanel, useExplorerOverlay } from "@/components/ExplorerPanel";
import { UserAvatar } from "@/components/UserAvatar";
import React, { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ChatTimeline } from "@/components/office/ChatTimeline";
import { ChatComposer } from "@/components/office/ChatComposer";
import { ChatButton } from "@/components/office/ChatHint";
import { CrewList } from "@/components/office/CrewChat";
import { MessageCopyButton } from "@/components/office/MessageCopyButton";
import { emptyRun } from "@/lib/office/engine";
import { emptyTrail } from "@/lib/office/navigation";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { tryWriteClipboard } from "@/lib/tauri";
import { showToast } from "@/lib/toast";

vi.mock("@/lib/tauri", () => ({ isTauri: () => false, tryWriteClipboard: vi.fn() }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  return {
    host,
    draw: async (element: React.ReactNode) => { await act(async () => root.render(element)); },
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("使用前の3行は詳細内に収め、予算と停止は常に示す。使用後の集計は閉じても読める", async () => {
  const { host, draw, close } = fixture();
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/test", now: 1 });
  const run = emptyRun(office);
  const other = { ...office, id: "second", name: "地図" };
  const switchOffice = vi.fn();
  const choose = vi.fn();
  const noop = () => {};
  const render = (usage: typeof run.usage) => draw(<CrewList visible inactive={false} onCollapse={noop}
    office={office} offices={[office, other]} run={{ ...run, usage }} selected={null}
    runGoals={0} activities={[]} onSelect={choose} onSwitchOffice={switchOffice} trail={emptyTrail}
    onEditCompany={noop} onEditStaff={noop} onAddStaff={noop} onOpenRun={noop} />);
  try {
    const idle = { ...run.usage, tokenBudget: 10000 };
    await render(idle);
    const read = () => host.querySelector<HTMLElement>("[data-current-usage]")!;
    const details = read().closest("details")!;
    expect(details.open).toBe(false);
    expect(details.parentElement?.textContent).toContain("10,000");
    expect(details.textContent).not.toContain("10,000");
    await render({ ...idle, budgetStopped: true });
    expect(read().closest("details")).toBe(details);
    expect(details.nextElementSibling?.textContent).toMatch(/停止|stop/i);
    expect(host.querySelectorAll(".crew-project")).toHaveLength(2);
    await act(async () => host.querySelectorAll<HTMLButtonElement>(".crew-project")[0].click());
    expect(choose).toHaveBeenCalledWith(null);
    expect(switchOffice).not.toHaveBeenCalled();
    await act(async () => host.querySelectorAll<HTMLButtonElement>(".crew-project")[1].click());
    expect(switchOffice).toHaveBeenCalledWith("second");
    for (const change of [{ inputTokens: 1 }, { outputTokens: 1 }, { staffTurns: 1 }, { leadTurns: 1 }, { activeMs: 1000 }]) {
      await render({ ...idle, ...change });
      expect(host.querySelectorAll("[data-current-usage]")).toHaveLength(1);
      expect(read().closest("details")).toBeNull();
    }
  } finally { await close(); }
});

it("入力・追加操作・モデル・音声・送信を一つの欄内にまとめ、停止中も入力と許可の条件を保つ", async () => {
  const { host, draw, close } = fixture();
  const input = createRef<HTMLTextAreaElement>();
  const send = vi.fn();
  const stop = vi.fn();
  const render = (blocked: boolean, busy = false) => draw(<ChatComposer input={input}
    voice={{ identity: "fixture", name: "Codex", setDraft: vi.fn() }}
    files={<ChatButton label="添付" data-attach="" />} actions={<ChatButton label="記録" data-record="" />}
    model={<button data-model-trigger="">GPT-6.3 Astra</button>} send={send} sendBlocked={blocked}
    stop={busy ? stop : undefined}>
    <textarea ref={input} defaultValue="原稿" />
  </ChatComposer>);
  try {
    await render(true);
    const composer = host.querySelector("[data-chat-composer]")!;
    expect(composer.querySelector("textarea")).toBe(input.current);
    for (const selector of ["[data-record]", "[data-attach]", "[data-testid=voice-input]", ".crew-send"]) {
      const button = composer.querySelector<HTMLButtonElement>(selector)!;
      expect(button.getAttribute("aria-label")).toBeTruthy();
      expect(button.textContent).toBe("");
    }
    expect(composer.querySelector("[data-model-trigger]")?.textContent).toBe("GPT-6.3 Astra");
    const mic = composer.querySelector("[data-testid=voice-input]")!;
    // jsdom は大きさを持たないので、説明を出す条件（画面に見えている）だけ置き換える
    const rects = vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    await act(async () => {
      mic.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(document.querySelector("[role=tooltip]")?.textContent).toMatch(/右Alt|Right Alt/);
    await act(async () => { mic.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })); });
    rects.mockRestore();
    const action = () => composer.querySelector<HTMLButtonElement>(".crew-send")!;
    expect(action().disabled).toBe(true);
    const hint = composer.querySelector<HTMLButtonElement>("[aria-controls]")!;
    await act(async () => hint.click());
    expect(composer.querySelector<HTMLElement>("[data-input-tips]")?.hidden).toBe(false);
    await act(async () => { input.current!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(hint.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(hint);
    await render(true, true);
    await act(async () => action().click());
    expect(stop).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    await render(false);
    await act(async () => action().click());
    expect(send).toHaveBeenCalledTimes(1);
    expect(input.current!.value).toBe("原稿");
  } finally { await close(); }
});

it("コピーは表示中の原文だけ。失敗時に成功と見せず、再操作で成功した後も連打を防ぐ", async () => {
  const { host, draw, close } = fixture();
  vi.useFakeTimers();
  const write = vi.mocked(tryWriteClipboard).mockResolvedValueOnce(false).mockResolvedValue(true);
  try {
    await draw(<MessageCopyButton text={"本文\n  text"} />);
    const button = host.querySelector("button")!;
    const original = button.getAttribute("aria-label");
    await act(async () => button.click());
    expect(showToast).toHaveBeenCalledWith(expect.any(String), "error");
    expect(button.getAttribute("aria-label")).toBe(original);
    await act(async () => button.click());
    expect(button.getAttribute("aria-label")).not.toBe(original);
    await act(async () => button.click());
    expect(write.mock.calls).toEqual([["本文\n  text"], ["本文\n  text"]]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(button.getAttribute("aria-label")).toBe(original);
    await draw(<MessageCopyButton text="  " />);
    expect(host.querySelector("button")).toBeNull();
  } finally { await close(); }
});

it("履歴の PageUp・Home 直後でも End で末尾を追い、選択中や本文の入力欄には干渉しない", async () => {
  const { host, draw, close } = fixture();
  const log = createRef<HTMLDivElement>();
  try {
    await draw(<ChatTimeline threadKey="rapid-keys" log={log}><textarea /></ChatTimeline>);
    const node = log.current!;
    let top = 1650;
    Object.defineProperties(node, {
      scrollHeight: { value: 2000 }, clientHeight: { value: 350 },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, 1650)); } },
    });
    const press = async (key: string, options: KeyboardEventInit = {}, target: HTMLElement = node) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
      await act(async () => { target.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    for (const key of ["PageUp", "Home", "ArrowUp"]) {
      expect(await press(key)).toBe(true);
      expect(top).toBe(key === "Home" ? 0 : key === "PageUp" ? 1332 : 1610);
      expect(host.querySelector("[data-latest]")).not.toBeNull();
      expect(await press("End")).toBe(true);
      expect(top).toBe(1650);
      expect(host.querySelector("[data-latest]")).toBeNull();
    }
    await press("PageUp");
    await press("PageDown");
    expect(host.querySelector("[data-latest]")).toBeNull();
    for (const key of ["PageUp", "Home", "End", "ArrowUp"]) {
      expect(await press(key, { shiftKey: true })).toBe(false);
      expect(await press(key, { ctrlKey: true })).toBe(false);
      expect(await press(key, { isComposing: true })).toBe(false);
      expect(await press(key, {}, host.querySelector("textarea")!)).toBe(false);
    }
    expect(top).toBe(1650);
    expect(host.querySelector("[data-latest]")).toBeNull();
  } finally { await close(); }
});

it("本人の色を変えずに、淡い背景には黒、暗い背景には白の文字を使う", async () => {
  const { host, draw, close } = fixture();
  try {
    for (const [bg, expected] of [["#fffdd0", "rgb(0, 0, 0)"], ["#08725c", "rgb(255, 255, 255)"]]) {
      await draw(<UserAvatar accentColor={bg} emoji="結" />);
      const badge = host.querySelector("div")!;
      expect(badge.textContent).toBe("結");
      expect(badge.style.color).toBe(expected);
      expect(badge.style.backgroundColor).toBe(bg === "#fffdd0" ? "rgb(255, 253, 208)" : "rgb(8, 114, 92)");
    }
  } finally { await close(); }
});

it("「止める · Esc」の説明が出ていても、Esc は1回で届く。ほかの説明は、Esc で説明だけを閉じる", async () => {
  const { host, draw, close } = fixture();
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  const reached = vi.fn();
  const onKey = (e: KeyboardEvent) => { if (!e.defaultPrevented) reached(); };
  window.addEventListener("keydown", onKey);
  const press = async (label: string) => {
    const button = host.querySelector(`[aria-label="${label}"]`)!;
    await act(async () => {
      button.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(document.querySelector("[role=tooltip]")?.textContent).toContain(label);
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(document.querySelector("[role=tooltip]")).toBeNull();
  };
  try {
    await draw(<><ChatButton label="止める" hint="Esc" aria-keyshortcuts="Escape" /><ChatButton label="添付" /></>);
    await press("止める");
    expect(reached).toHaveBeenCalledTimes(1);
    await press("添付");
    expect(reached).toHaveBeenCalledTimes(1);
  } finally { window.removeEventListener("keydown", onKey); await close(); }
});

it("幅が狭い時だけファイル欄を重ねる。変換中、ファイルの入力やメニューの Esc では欄を閉じない", async () => {
  const { host, draw, close } = fixture();
  const exit = vi.fn();
  const query = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", vi.fn(() => query));
  const panel = () => host.querySelector("aside")!;
  function Example() {
    const overlay = useExplorerOverlay(true);
    return <ExplorerPanel overlay={overlay} workspace={null} onClose={exit} onSelectFile={() => {}} onPickWorkspace={() => {}} />;
  }
  const escape = async (isComposing = false) => act(async () => {
    panel().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing }));
  });
  try {
    await draw(<Example />);
    expect(panel().dataset.filesOverlay).toBe("false");
    await escape();
    await act(async () => { query.matches = true; query.dispatchEvent(new Event("change")); });
    expect(panel().dataset.filesOverlay).toBe("true");
    expect(panel().contains(document.activeElement)).toBe(true);
    await escape(true);
    for (const [attribute, value] of [["role", "dialog"], ["data-file-actions", ""]]) {
      const layer = panel().appendChild(document.createElement("div"));
      layer.setAttribute(attribute, value);
      await escape();
      layer.remove();
    }
    expect(exit).not.toHaveBeenCalled();
    await escape();
    expect(exit).toHaveBeenCalledTimes(1);
    await act(async () => { query.matches = false; query.dispatchEvent(new Event("change")); });
    expect(panel().dataset.filesOverlay).toBe("false");
  } finally { await close(); }
});

it("新しい会話のボタンは、押した出来事をフォルダとして渡さない", async () => {
  const { host, draw, close } = fixture();
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/test", now: 1 });
  const create = vi.fn();
  const noop = () => {};
  try {
    await draw(<CrewList visible inactive={false} onCollapse={noop} onNew={create} office={office} offices={[office]}
      run={emptyRun(office)} selected={null} runGoals={0} activities={[]} onSelect={noop} onSwitchOffice={noop}
      trail={emptyTrail} onEditCompany={noop} onEditStaff={noop} onAddStaff={noop} onOpenRun={noop} />);
    const button = [...host.querySelectorAll("button")].find((b) => /^(新しい会話|New conversation)$/.test(b.getAttribute("aria-label") ?? ""))!;
    await act(async () => button.click());
    expect(create.mock.calls).toEqual([[]]);
  } finally { await close(); }
});
