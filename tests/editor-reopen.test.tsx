import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorWindow } from "@/components/EditorWindow";
import { EDITOR_OPEN_DIFF_EVENT, EDITOR_OPEN_TAB_EVENT, editorFileKey } from "@/lib/editor-window";

const mock = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  position: vi.fn(), reveal: vi.fn(),
  read: vi.fn(), write: vi.fn(), diff: vi.fn(), invoke: vi.fn(), guard: vi.fn(),
}));
vi.mock("@/lib/tauri", () => ({
  isTauri: () => true, readTextFile: mock.read, saveEditorText: mock.write, workspaceFileDiff: mock.diff,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
// 確認の窓そのものは ask-user.test.tsx で試す。ここでは答えだけを差し替える。
vi.mock("@/lib/ask-user", () => ({ askUser: async (body: string) => window.confirm(body) }));
vi.mock("@tauri-apps/api/event", () => ({
  TauriEvent: { WINDOW_CLOSE_REQUESTED: "tauri://close-requested" },
  listen: async (event: string, fn: (event: { payload: unknown }) => void, options?: unknown) => {
    if (event === "tauri://close-requested" || event === "editor://quit-requested") mock.guard(event, options);
    mock.listeners.set(event, fn);
    return () => mock.listeners.delete(event);
  },
}));
vi.mock("@/components/useWindowTextScale", () => ({ useWindowTextScale: () => {} }));
vi.mock("@/lib/i18n", () => ({
  t: (key: string) => key, useTranslation: () => ({ t: (key: string) => key }),
  getLocale: () => "ja", translateMessage: (_: string, key: string) => key,
}));
vi.mock("next/dynamic", () => ({
  default: () => function TestEditor({ value, modified, onChange, onMount }: {
    value: string; modified: string; onChange: (text: string) => void; onMount?: (editor: unknown) => void;
  }) {
    const mount = React.useRef(onMount);
    React.useLayoutEffect(() => {
      let dispose: (() => void) | undefined;
      mount.current?.({
        getModel: () => ({ validatePosition: (point: unknown) => point }),
        setPosition: mock.position, revealPositionInCenter: mock.reveal,
        onDidDispose: (fn: () => void) => { dispose = fn; },
      });
      return () => dispose?.();
    }, []);
    return React.createElement("button", { id: "mock-editor", onClick: () => onChange(value + "!") }, value ?? modified);
  },
}));

let container: HTMLElement;
let root: Root;
const editor = () => container.querySelector<HTMLButtonElement>("#mock-editor");
function key(key: string, opts: KeyboardEventInit = {}) {
  const e = new KeyboardEvent("keydown", { key, ctrlKey: true, cancelable: true, ...opts });
  act(() => { window.dispatchEvent(e); });
  return e.defaultPrevented;
}
async function open(path: string) {
  await act(async () => { mock.listeners.get(EDITOR_OPEN_TAB_EVENT)!({ payload: { path } }); });
}
async function reopen() {
  await act(async () => { key("T", { shiftKey: true }); });
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  mock.read.mockImplementation(async (file: string) => file);
  // null＝読んだときの中身のままだったので書いた
  mock.write.mockResolvedValue(null);
  mock.diff.mockResolvedValue({ original: "old", modified: "new" });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(React.createElement(EditorWindow)); });
  await vi.waitFor(() => expect(mock.listeners.size).toBe(4));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function closeWindow() {
  await act(async () => { await mock.listeners.get("tauri://close-requested")!({ payload: null }); });
}
function unload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("エディターの窓を閉じる", () => {
  it("通知領域からの終了は窓を閉じる操作と区別し、確認した要求にだけ答える", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const quit = async (id: number) => {
      await act(async () => { await mock.listeners.get("editor://quit-requested")!({ payload: id }); });
    };
    for (const event of ["tauri://close-requested", "editor://quit-requested"]) {
      expect(mock.guard).toHaveBeenCalledWith(event, { target: { kind: "Window", label: "editor" } });
    }
    await open("draft");
    act(() => editor()!.click());
    await quit(0);
    expect(ask).not.toHaveBeenCalled();
    await quit(1);
    expect(ask).toHaveBeenCalledWith("editor.quitAll");
    expect(mock.invoke).toHaveBeenLastCalledWith("answer_editor_quit", { id: 1, confirmed: false });
    expect(editor()?.textContent).toBe("draft!");
    await quit(2);
    expect(mock.invoke).toHaveBeenLastCalledWith("answer_editor_quit", { id: 2, confirmed: true });
    expect(mock.invoke).toHaveBeenCalledTimes(2);
  });

  it("確認を登録できない場合は読み取り専用にして、再試行で編集を戻す", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mock.guard.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error("試験"); });
    await act(async () => { root.render(React.createElement(EditorWindow, { key: "again" })); });
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
    expect(mock.listeners.has("tauri://close-requested")).toBe(false);
    await open("a");
    act(() => editor()!.click());
    expect(editor()?.textContent).toBe("a");
    await act(async () => { container.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(); });
    await vi.waitFor(() => expect(mock.listeners.size).toBe(4));
    act(() => editor()!.click());
    expect(editor()?.textContent).toBe("a!");
  });
  it("入力の直後で再描画前でも、窓・アプリ・再読み込みのどれでも未保存を検知する", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open("a");
    await act(async () => {
      editor()!.click();
      expect(unload()).toBe(true);
      mock.listeners.get("tauri://close-requested")!({ payload: null });
      mock.listeners.get("editor://quit-requested")!({ payload: 17 });
    });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(mock.invoke).toHaveBeenCalledOnce();
    expect(mock.invoke).toHaveBeenCalledWith("answer_editor_quit", { id: 17, confirmed: false });
    expect(editor()?.textContent).toBe("a!");
  });

  it("非表示のタブも確かめ、破棄を取り消すと編集内容はそのまま残る", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    expect(unload()).toBe(false);
    await open("a");
    act(() => editor()!.click());
    await open("b");
    expect(unload()).toBe(true);
    await closeWindow();
    expect(mock.invoke).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledWith("editor.discardAll");
    await open("a");
    expect(editor()?.textContent).toBe("a!");
    await closeWindow();
    await closeWindow();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(mock.invoke).toHaveBeenCalledOnce();
    expect(mock.invoke).toHaveBeenCalledWith("close_editor_window");
    expect(mock.write).not.toHaveBeenCalled();
  });

  it("保存の途中では閉じず、保存が終われば確認なしで閉じる", async () => {
    let finish!: () => void;
    mock.write.mockImplementationOnce(() => new Promise<null>((resolve) => { finish = () => resolve(null); }));
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
    await open("a");
    act(() => editor()!.click());
    await act(async () => { key("s"); });
    await closeWindow();
    expect(alert).toHaveBeenCalledWith("editor.waitSave");
    expect(mock.invoke).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(unload()).toBe(false);
    await closeWindow();
    expect(ask).not.toHaveBeenCalled();
    expect(mock.invoke).toHaveBeenCalledOnce();
  });

  it("閉じる処理に失敗したら再編集でき、再度閉じるときも確認する", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(true).mockReturnValueOnce(false);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mock.invoke.mockRejectedValueOnce(new Error("試験"));
    await open("a");
    act(() => editor()!.click());
    await closeWindow();
    expect(alert).toHaveBeenCalledWith("editor.closeFailed");
    act(() => editor()!.click());
    expect(editor()?.textContent).toBe("a!!");
    await closeWindow();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(mock.invoke).toHaveBeenCalledOnce();
  });
});

describe("閉じたタブを開き直す", () => {
  it("Windows でだけ /mnt/ のドライブとネイティブのドライブを同じとみなす", () => {
    expect(editorFileKey("/mnt/d/docs/A.txt", true)).toBe(editorFileKey("D:\\docs\\a.txt", true));
    expect(editorFileKey("/mnt/d/docs/A.txt", false)).not.toBe(editorFileKey("D:/docs/A.txt", false));
    expect(editorFileKey("/mnt/shared/A.txt", true)).toBe("/mnt/shared/A.txt");
  });
  it("未保存のタブを再度選んでも再読込しない。閉じるのを取り消せて、破棄後はディスクから読む", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await open("a");
    act(() => editor()!.click());
    await open("b");
    await open("a");
    expect(editor()?.textContent).toBe("a!");
    expect(mock.read).toHaveBeenCalledTimes(2);
    await act(async () => { key("w"); });
    expect(editor()?.textContent).toBe("a!");
    await act(async () => { key("w"); });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(editor()?.textContent).toBe("b");
    mock.read.mockResolvedValueOnce("最新版");
    await reopen();
    expect(editor()?.textContent).toBe("最新版");
    expect(mock.write).not.toHaveBeenCalled();
  });
  it("答えを待つ間は閉じず、待つ間に中身が変わったら「捨てる」と答えても閉じない", async () => {
    const answers: ((yes: boolean) => void)[] = [];
    // デスクトップ版と同じく、答えは後から届く
    vi.spyOn(window, "confirm").mockImplementation(() => new Promise<boolean>((resolve) => { answers.push(resolve); }) as never);
    await open("a");
    act(() => editor()!.click());
    await act(async () => { key("w"); });
    expect(editor()?.textContent).toBe("a!");
    act(() => editor()!.click());
    await act(async () => answers[0](true));
    expect(editor()?.textContent).toBe("a!!");
    await act(async () => { key("w"); });
    // 待つ間に別のファイルを開いたら、閉じた後もそちらを見せ続ける
    await open("b");
    await open("c");
    await open("b");
    await act(async () => answers[1](true));
    expect(container.querySelectorAll("[title*='+W)']")).toHaveLength(2);
    expect(editor()?.textContent).toBe("b");

    act(() => editor()!.click());
    await act(async () => { void mock.listeners.get("tauri://close-requested")!({ payload: null }); });
    act(() => editor()!.click());
    await act(async () => answers[2](true));
    expect(mock.invoke).not.toHaveBeenCalled();
    expect(editor()?.textContent).toBe("b!!");
    expect(mock.write).not.toHaveBeenCalled();
  });
  it("古い読み込み結果は、閉じて開き直したタブに届かない", async () => {
    let done!: (text: string) => void;
    mock.read.mockImplementationOnce(() => new Promise<string>((resolve) => { done = resolve; }));
    await open("a");
    key("w");
    await reopen();
    expect(editor()?.textContent).toBe("a");
    await act(async () => done("古い内容"));
    expect(editor()?.textContent).toBe("a");
  });
  it("保存中の連打と閉じる操作を抑え、保存中の新しい入力には未保存の印を残す", async () => {
    let done!: () => void;
    mock.write.mockImplementationOnce(() => new Promise<null>((resolve) => { done = () => resolve(null); }));
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open("a");
    act(() => editor()!.click());
    await act(async () => { key("s"); });
    act(() => editor()!.click());
    key("s");
    key("w");
    expect(mock.write).toHaveBeenCalledTimes(1);
    expect(mock.write).toHaveBeenCalledWith("a", "a", "a!");
    expect(ask).not.toHaveBeenCalled();
    await act(async () => done());
    key("w");
    expect(ask).toHaveBeenCalledOnce();
    expect(editor()?.textContent).toBe("a!!");
  });
  it("差分の比較方法を保ち、通常のタブと逆順に戻せる。変換中や押しっぱなしでは戻さない", async () => {
    const payload = { workspace: "D:/test", file: "a", comparison: "staged", label: "追加済み" };
    await act(async () => { mock.listeners.get(EDITOR_OPEN_DIFF_EVENT)!({ payload }); });
    key("w");
    await open("b");
    key("w");
    expect(key("T", { shiftKey: true, isComposing: true })).toBe(false);
    key("T", { shiftKey: true, repeat: true });
    expect(editor()).toBeNull();
    await reopen();
    expect(editor()?.textContent).toBe("b");
    await reopen();
    expect(mock.diff).toHaveBeenCalledTimes(2);
    expect(mock.diff).toHaveBeenLastCalledWith("D:/test", "a", undefined, "staged");
    expect(editor()?.textContent).toBe("new");
    key("s");
    expect(mock.write).not.toHaveBeenCalled();
  });
  it("保存したファイルと差分は再選択で更新し、未保存ならパス表記が違っても維持する", async () => {
    await open("D:/Work/a.txt");
    mock.read.mockResolvedValueOnce("最新");
    await open("d:\\work\\A.txt");
    expect(editor()?.textContent).toBe("最新");
    act(() => editor()!.click());
    await open("d:/WORK/a.txt");
    expect(editor()?.textContent).toBe("最新!");
    expect(mock.read).toHaveBeenCalledTimes(2);
    const payload = { workspace: "D:/Work", file: "a.txt" };
    for (let n = 0; n < 2; n++) {
      await act(async () => { mock.listeners.get(EDITOR_OPEN_DIFF_EVENT)!({ payload }); });
    }
    expect(mock.diff).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll("[title*='+W)']")).toHaveLength(2);
  });
  it("ファイル名の %20 は読み書きとも空白に変えず、外で変わったファイルの上書きを取り消せる", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const path = "D:/仕事/100%/a%20b.txt";
    mock.read.mockImplementation(async (file: string) => decodeURIComponent(file));
    await open(path);
    expect(editor()?.textContent).toBe(path);
    act(() => editor()!.click());
    let disk = "外から変更";
    mock.write.mockImplementation(async (_: string, before: string, after: string) => {
      if (before !== disk) return disk;
      disk = after;
      return null;
    });
    await act(async () => { key("s"); });
    expect(disk).toBe("外から変更");
    expect(editor()?.textContent).toBe(path + "!");
    await act(async () => { key("s"); });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(decodeURIComponent(mock.write.mock.calls[0][0])).toBe(path);
    expect(disk).toBe(path + "!");
    key("w");
    expect(ask).toHaveBeenCalledTimes(2);
  });
  it("確かめている間にもう一度変わったら、上書きせずにもう一度確かめる", async () => {
    await open("a");
    act(() => editor()!.click());
    let disk = "外の1回目";
    mock.write.mockImplementation(async (_: string, before: string, after: string) => {
      if (before !== disk) return disk;
      disk = after;
      return null;
    });
    const ask = vi.spyOn(window, "confirm").mockImplementationOnce(() => { disk = "外の2回目"; return true; }).mockReturnValueOnce(false);
    await act(async () => { key("s"); });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(disk).toBe("外の2回目");
    expect(editor()?.textContent).toBe("a!");
    expect(container.querySelector("[title='editor.dirty']")).not.toBeNull();
  });
  it("BOM と CRLF は編集欄に出さず、開いただけでは未保存にせず、保存で元に戻す", async () => {
    mock.read.mockResolvedValueOnce("\uFEFFWrite-Host \"あ\"\r\n二行目\r\n終わり");
    await open("a.ps1");
    expect(editor()?.textContent).toBe("Write-Host \"あ\"\n二行目\n終わり");
    expect(container.querySelector("[title='editor.dirty']")).toBeNull();
    expect(unload()).toBe(false);
    act(() => editor()!.click());
    expect(container.querySelector("[title='editor.dirty']")).not.toBeNull();
    await act(async () => { key("s"); });
    expect(mock.write).toHaveBeenCalledWith("a.ps1", "\uFEFFWrite-Host \"あ\"\r\n二行目\r\n終わり",
      "\uFEFFWrite-Host \"あ\"\r\n二行目\r\n終わり!");
    expect(container.querySelector("[title='editor.dirty']")).toBeNull();
  });
  it("保存できない理由を文で知らせ、編集した文は残す", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    await open("a");
    act(() => editor()!.click());
    for (const [code, text] of [["REVIEW_GONE", "editor.goneFile"], ["REVIEW_READONLY", "editor.readOnlyFile"],
      ["REVIEW_BUSY", "review.busyFile"], ["ほか", "editor.saveFailed"]]) {
      mock.write.mockRejectedValueOnce(code);
      await act(async () => { key("s"); });
      expect(alert).toHaveBeenLastCalledWith(text);
    }
    expect(editor()?.textContent).toBe("a!");
    expect(container.querySelector("[title='editor.dirty']")).not.toBeNull();
  });
  it("履歴は20件までで、ほかの操作で開いたファイルを二重に戻さない", async () => {
    for (let i = 0; i < 21; i++) { await open(String(i)); key("w"); }
    await open("20");
    await reopen();
    expect(editor()?.textContent).toBe("19");
    for (let i = 0; i < 19; i++) await reopen();
    expect(editor()?.textContent).toBe("1");
    expect(mock.read).toHaveBeenCalledTimes(41);
  });
});

it("検索から開いた行へ移動し、同じタブをもう一度選んだときも未保存の原稿を残す", async () => {
  const point = (lineNumber: number) => ({ lineNumber, column: 5 });
  const locate = async (line: number) => {
    await act(async () => { mock.listeners.get(EDITOR_OPEN_TAB_EVENT)!({ payload: { path: "a%20.md", ...point(line) } }); });
  };
  await locate(8);
  expect(mock.position).toHaveBeenLastCalledWith(point(8));
  expect(mock.reveal).toHaveBeenLastCalledWith(point(8));
  act(() => editor()!.click());
  await locate(3);
  expect(mock.read).toHaveBeenCalledTimes(1);
  expect(editor()?.textContent).toBe("a%2520.md!");
  expect(mock.reveal).toHaveBeenLastCalledWith(point(3));
  await locate(-1);
  await open("other");
  expect(mock.reveal).toHaveBeenCalledTimes(2);
  expect(mock.write).not.toHaveBeenCalled();
});

it("読み込みが同じ描画にまとまるときも、再度選んだファイルの新しい行へ移動する", async () => {
  const path = "notes.md";
  for (const lineNumber of [73, 7, 12]) {
    await act(async () => { mock.listeners.get(EDITOR_OPEN_TAB_EVENT)!({ payload: { path, lineNumber, column: 6 } }); });
    expect(mock.reveal).toHaveBeenLastCalledWith({ lineNumber, column: 6 });
  }
  expect(mock.read).toHaveBeenCalledTimes(3);
  expect(mock.write).not.toHaveBeenCalled();
});
