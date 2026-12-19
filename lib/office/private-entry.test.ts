import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addPrivateEntry } from "../tauri";
import { registerLockedPdf, currentLockedPdf } from "../private-document";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { saveOffices, __resetStoreForTest } from "./store";
import { newScope, type WorkspaceTool } from "./workspace-scope";
import { requestPrivateEntry, type PrivateEntry } from "./private-entry";

vi.mock("../tauri", async (original) => ({ ...await original<typeof import("../tauri")>(), addPrivateEntry: vi.fn() }));
beforeEach(() => { localStorage.clear(); __resetStoreForTest(); vi.clearAllMocks(); });
afterEach(() => { document.body.innerHTML = ""; });
const dummy = "test-only-confidential-input";
function fixture(purpose: string) {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "test", workspace: "D:/qa", now: 1 });
  expect(saveOffices([office])).toBe(true);
  const state = { enabled: true, current: true, authMode: "cli", handle: async (entry: PrivateEntry) => entry.deliver(dummy) };
  const tool = {
    office, locale: "en", call: { action: "request_secret", arguments: { purpose } },
    current: () => state.current, scope: newScope(), settings: () => ({ privateTools: state.enabled, authMode: state.authMode }),
    review: vi.fn(async (action, _title, detail, options) => {
      expect(action).toBe("private");
      expect(detail).not.toContain(dummy);
      return state.handle(options.entry);
    }),
  } as unknown as WorkspaceTool;
  return { tool, state, act: () => requestPrivateEntry(tool, [office]) };
}

it("鍵は本人が許可した用途へ直接一度だけ。AIの返事や記録には含まれない", async () => {
  const { act, state, tool } = fixture("openai_api");
  vi.mocked(addPrivateEntry).mockResolvedValue(true);
  state.handle = async (entry) => {
    const accepted = await entry.deliver(dummy);
    expect(await entry.deliver(dummy)).toBe(false);
    return accepted;
  };
  const answer = await act();
  expect(answer[0]).toBe(true);
  expect((await act())[0]).toBe(false);
  expect(addPrivateEntry).toHaveBeenCalledTimes(1);
  expect(addPrivateEntry).toHaveBeenCalledWith("openai_api", dummy);
  expect(JSON.stringify([answer, localStorage, tool.scope])).not.toContain(dummy);
});

it("指定外の用途、値の持ち込み、無効時、課金接続中や拒否では保存しない", async () => {
  for (const purpose of ["other","oauth","command","file","pdf"]) {
    expect((await fixture(purpose).act())[0]).toBe(false);
  }
  const { act, state, tool } = fixture("anthropic_api");
  state.enabled = false;
  expect((await act())[0]).toBe(false);
  state.enabled = true;
  state.authMode = "apikey";
  expect((await act())[0]).toBe(false);
  state.authMode = "cli";
  tool.call.arguments.value = dummy;
  expect((await act())[0]).toBe(false);
  delete tool.call.arguments.value;
  expect(tool.review).not.toHaveBeenCalled();
  let late: PrivateEntry | undefined;
  state.handle = async (entry) => { late = entry; return false; };
  expect((await act())[0]).toBe(false);
  expect(await late!.deliver(dummy)).toBe(false);
  expect(addPrivateEntry).not.toHaveBeenCalled();
});

it("一つの資料が表示されているときだけ同じ資料にパスワードを渡す", async () => {
  const pdf = document.createElement("form");
  pdf.getClientRects = vi.fn().mockReturnValue([{}]);
  document.body.appendChild(pdf);
  const unlock = vi.fn();
  const remove = registerLockedPdf(pdf, unlock);
  expect(currentLockedPdf()).toBe(unlock);
  const result = await fixture("pdf").act();
  expect(result[0]).toBe(true);
  expect(unlock).toHaveBeenCalledWith(dummy);
  expect(result[1]).not.toContain(dummy);
  expect(addPrivateEntry).not.toHaveBeenCalled();
  const { state, act } = fixture("pdf");
  state.handle = async (entry) => { remove(); return entry.deliver(dummy); };
  expect((await act())[0]).toBe(false);
  expect(unlock).toHaveBeenCalledTimes(1);
});

it("保存できなかったときも値を返さない", async () => {
  vi.mocked(addPrivateEntry).mockResolvedValue(false);
  const { act } = fixture("openai_api");
  const result = await act();
  expect(result[0]).toBe(false);
  expect(JSON.stringify(result)).not.toContain(dummy);
});
