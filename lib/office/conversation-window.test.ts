import { afterEach, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { conversationWindowKey, ConversationWindows, mirrorConversationStyles, resolveConversationWindow, type ViewAction } from "./conversation-window";

const sample = buildOffice({ template: OFFICE_TEMPLATES[0], name: "旅", workspace: "D:/trip", now: 1 });
const first = { ...sample.staff[0], id: "s1", lead: false, provider: "codex" as const, assignment: { provider: "codex", number: 1 } };
const other = { ...first, id: "s10", assignment: { provider: "codex", number: 10 } };
const office = { ...sample, staff: [sample.staff[0], first, other] };
const key = conversationWindowKey(office, first)!;

function windowDouble() {
  const target = Object.assign(new EventTarget(), {
    document: document.implementation.createHTMLDocument(), closed: false,
    focus: vi.fn(), close: vi.fn(() => { target.closed = true; }),
  });
  return target;
}
const groups: ConversationWindows[] = [];
function windows(action?: ViewAction) {
  const manager = new ConversationWindows(action ?? null);
  groups.push(manager);
  return manager;
}

afterEach(() => {
  groups.splice(0).forEach((manager) => manager.closeAll());
  vi.restoreAllMocks();
});

it("同名のAIでも割当番号・作業場所・会話の作り直しを区別する", () => {
  expect(key).toBeTruthy();
  expect(resolveConversationWindow(key, [{ ...office, name: "新しい題", staff: [other, first] }])?.member).toBe(first);
  for (const changed of [
    { workspace: "D:/other" }, { folderVisit: "next" }, { createdAt: 100 },
    { localBranch: { original: "main", current: "other" } },
    { staff: [other] }, { staff: [first, first] }, { staff: [{ ...first, lead: true }] },
    { staff: [{ ...first, assignment: { provider: "codex", number: 2 } }] },
    { staff: [{ ...first, provider: "claude" as const }] },
  ]) {
    expect(resolveConversationWindow(key, [{ ...office, ...changed }])).toBeUndefined();
  }
  expect(resolveConversationWindow(key, [office, { ...office, staff: [other] }])).toBeUndefined();
  expect(conversationWindowKey(office, { ...first })).toBeNull();
});

it("同じ宛先なら手前に出し、閉じた古い窓では新しい窓を消せない", async () => {
  const a = windowDouble();
  const b = windowDouble();
  const open = vi.spyOn(window, "open").mockReturnValueOnce(a as unknown as Window).mockReturnValueOnce(b as unknown as Window);
  const manager = windows();
  await expect(manager.open(key)).resolves.toBe(true);
  await manager.open(key);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open.mock.calls[0][0]).toBe("about:blank");
  expect(a.focus).toHaveBeenCalledTimes(1);
  const prior = manager.snapshot()[0];
  expect(prior.chat.ownerDocument).toBe(a.document);
  a.dispatchEvent(new Event("pagehide"));
  expect(manager.snapshot()).toHaveLength(0);
  await manager.open(key);
  manager.close(key, prior.view);
  expect(manager.snapshot()[0].chat.ownerDocument).toBe(b.document);
  expect(b.closed).toBe(false);
  manager.closeAll();
  expect(b.closed).toBe(true);
});

it("会話や入力をコピーせず、スタイルの追加・削除と外観変更を反映し、閉じたら止める", async () => {
  const doc = document.implementation.createHTMLDocument();
  const input = document.body.appendChild(document.createElement("textarea"));
  const style = document.head.appendChild(document.createElement("style"));
  const script = document.head.appendChild(document.createElement("script"));
  input.value = "原稿";
  style.textContent = ".probe{color:green}";
  const done = mirrorConversationStyles(doc);
  try {
    expect(doc.querySelector("textarea,script")).toBeNull();
    expect(doc.head.textContent).toContain("color:green");
    style.textContent = ".probe{color:red}";
    document.documentElement.dataset.wide = "yes";
    await Promise.resolve();
    expect(doc.documentElement.dataset.wide).toBe("yes");
    expect(doc.head.textContent).toContain("color:red");
    style.remove();
    await Promise.resolve();
    expect(doc.head.textContent).not.toContain("color:red");
    done();
    delete document.documentElement.dataset.wide;
    await Promise.resolve();
    expect(doc.documentElement.dataset.wide).toBe("yes");
  } finally {
    done();
    style.remove();
    input.remove();
    script.remove();
    delete document.documentElement.dataset.wide;
  }
});

it("拒否・起動中の取り消し・再表示で窓の番号を使い回さない", async () => {
  const a = windowDouble();
  const open = vi.spyOn(window, "open").mockReturnValueOnce(null).mockReturnValueOnce(a as unknown as Window);
  let id = 0;
  const api = vi.fn<ViewAction>(async (action) => action === "reserve" ? String(++id) : "");
  const manager = windows(api);
  await expect(manager.open(key)).resolves.toBe(false);
  expect(api).toHaveBeenCalledWith("close", "1");
  const later = manager.open(key);
  manager.closeAll();
  await expect(later).resolves.toBe(false);
  expect(api).toHaveBeenCalledWith("close", "2");
  await manager.open(key);
  await manager.open(key);
  expect(open).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenCalledWith("focus", "3");
  await manager.bringBack(manager.snapshot()[0], true);
  expect(api.mock.calls.slice(-2)).toEqual([["return", "3"], ["close", "3"]]);
  expect(manager.snapshot()).toHaveLength(0);
});

it("同梱済みの CSS は別窓の読込完了を待たずに、元の窓が読んだ内容で描く", () => {
  const doc = document.implementation.createHTMLDocument();
  const source = document.createElement("link");
  source.rel = "stylesheet";
  source.href = "/_next/static/css/sample.css";
  source.media = "screen";
  Object.defineProperty(source, "sheet", { value: { cssRules: [{ cssText: ".probe{width:237px}" }] } });
  document.head.appendChild(source);
  const done = mirrorConversationStyles(doc);
  try {
    expect(doc.head.querySelector("link")).toBeNull();
    expect(doc.head.querySelector('style[media="screen"]')?.textContent).toBe(".probe{width:237px}");
  } finally {
    done();
    source.remove();
  }
});

it("閉じた窓をPCが先に片付けても、別の窓への誤配や二重起動を起こさない", async () => {
  const a = windowDouble();
  const b = windowDouble();
  const open = vi.spyOn(window, "open").mockReturnValueOnce(a as unknown as Window).mockReturnValueOnce(b as unknown as Window);
  let id = 0;
  let failure = "CONVERSATION_FOCUS";
  const manager = windows(async (action) => {
    if (action === "focus") throw failure;
    return action === "reserve" ? String(++id) : "";
  });
  await manager.open(key);
  await expect(manager.open(key)).rejects.toBe(failure);
  expect(open).toHaveBeenCalledTimes(1);
  failure = "CONVERSATION_MISSING";
  await expect(manager.open(key)).resolves.toBe(true);
  expect(open).toHaveBeenCalledTimes(2);
  expect(manager.snapshot().map((item) => item.id)).toEqual(["2"]);
  a.dispatchEvent(new Event("pagehide"));
  expect(manager.snapshot()).toHaveLength(1);
});
