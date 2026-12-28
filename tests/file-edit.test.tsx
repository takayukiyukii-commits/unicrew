import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReviewPane } from "@/components/office/ReviewPane";
import { OfficeSide, UnsavedEdits } from "@/components/office/OfficePanels";
import { emptyRun } from "@/lib/office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import { beginSave, dropEdit, editKey, getEdit, pendingEdits } from "@/lib/office/file-edits";
import type { ReviewRequest } from "@/lib/office/line-review";
import { officeT, type OfficeKey } from "@/lib/office/i18n";
import { setLocale } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";

const mock = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), ask: vi.fn(), toast: vi.fn(), copy: vi.fn() }));
vi.mock("@/lib/tauri", async (load) => ({
  ...await load<object>(), isTauri: () => true, readReview: mock.read, saveReviewText: mock.save,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.copy }));
vi.mock("@/lib/ask-user", () => ({ askUser: mock.ask }));
vi.mock("@/lib/toast", () => ({ showToast: mock.toast }));

const t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, "ja", vars);
const doc = (file: string): ReviewRequest => ({ workspace: "D:/Work", file, label: file, comparison: "document" });
const note = doc("案.txt");
let disk: string;
let container: HTMLElement;
let root: Root;
const onBack = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  setLocale("ja");
  disk = "\uFEFF一行目\r\n二行目\r\n";
  mock.read.mockImplementation(async () => ({ original: "", modified: disk, binary: false, too_large: false }));
  // Rust の replace_text と同じ約束：読んだときの中身のままなら書く。違えば今の中身を返す。
  mock.save.mockImplementation(async (_ws: string, _file: string, before: string, after: string) => {
    if (disk !== before) return disk;
    disk = after;
    return null;
  });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  for (const edit of [...pendingEdits()]) dropEdit(editKey(edit.request));
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function show(request: ReviewRequest, working: string | null = null) {
  await act(async () => root.render(<ReviewPane key={JSON.stringify(request)} request={request} settings={loadSettings()}
    working={working} onBack={onBack} onMemo={() => {}} onDraft={() => true} />));
}
const field = () => container.querySelector<HTMLTextAreaElement>("[data-file-edit] textarea");
const start = () => container.querySelector<HTMLButtonElement>("[data-edit-file]");
const button = (key: OfficeKey) => [...container.querySelectorAll("button")].find((b) => b.textContent === t(key));
const press = (key: OfficeKey) => act(async () => button(key)!.click());
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
  field()!.dispatchEvent(new Event("input", { bubbles: true }));
});
const key = (name: string, options: KeyboardEventInit = {}) => act(async () => {
  field()!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...options }));
});
async function edit(text: string) {
  await show(note);
  await act(async () => start()!.click());
  await type(text);
}

describe("右の欄で直して保存", () => {
  it("押した時点の中身から始め、BOM と改行を残して書き、新しい中身の表示に戻る", async () => {
    await show(note);
    disk = "\uFEFF新しい一行目\r\n二行目\r\n";
    await act(async () => start()!.click());
    expect(field()!.value).toBe("新しい一行目\n二行目\n");
    expect(field()!.getAttribute("aria-label")).toBe(t("review.editField", { name: "案.txt" }));
    expect(button("review.saveFile")!.disabled).toBe(true);
    expect(container.textContent).not.toContain(t("review.unsavedFile"));
    await type("直した一行目\n二行目\n");
    expect(container.textContent).toContain(t("review.unsavedFile"));
    await press("review.saveFile");
    expect(mock.save).toHaveBeenCalledTimes(1);
    expect(mock.save).toHaveBeenCalledWith("D:/Work", "案.txt",
      "\uFEFF新しい一行目\r\n二行目\r\n", "\uFEFF直した一行目\r\n二行目\r\n");
    expect(field()).toBeNull();
    expect(container.textContent).toContain("直した一行目");
    expect(mock.toast).toHaveBeenCalledWith(t("review.savedFile"));
    expect(pendingEdits()).toHaveLength(0);
  });

  it("変換中・押しっぱなし・保存中の Ctrl+S は重ねて保存せず、Esc で一覧に戻らない", async () => {
    let finish!: (value: null) => void;
    mock.save.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await edit("直した");
    await key("s", { ctrlKey: true, isComposing: true });
    await key("s", { ctrlKey: true, keyCode: 229 });
    await key("s", { ctrlKey: true, repeat: true });
    await key("Escape");
    expect(mock.save).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
    await key("s", { ctrlKey: true });
    await key("s", { ctrlKey: true });
    expect(mock.save).toHaveBeenCalledTimes(1);
    expect(field()!.readOnly).toBe(true);
    expect(button("review.savingFile")!.disabled).toBe(true);
    await act(async () => finish(null));
    expect(field()).toBeNull();
  });

  it("失敗しても文は消えず、何をすればよいかを出して、もう一度保存できる", async () => {
    await edit("直した");
    for (const [code, text] of [["REVIEW_BUSY", "review.busyFile"], ["REVIEW_GONE", "review.goneFile"],
      ["REVIEW_READONLY", "review.readOnlyFile"], ["REVIEW_PARTIAL", "review.partialFile"],
      ["REVIEW_SIZE", "review.largeEdit"], ["REVIEW_WRITE", "review.writeFailed"]] as const) {
      mock.save.mockRejectedValueOnce(code);
      await press("review.saveFile");
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(t(text));
      expect(field()!.value).toBe("直した");
    }
    expect(getEdit(editKey(note))?.text).toBe("直した");
    await press("review.saveFile");
    expect(disk).toBe("\uFEFF直した");
  });

  it("外で変わっていたら書かずに違いを見せ、上書きは見せた中身を元にしてから行う", async () => {
    await edit("自分の一行目\n二行目\n");
    disk = "\uFEFF一行目\r\nAI の二行目\r\n";
    await press("review.saveFile");
    expect(disk).toContain("AI の二行目");
    expect(container.textContent).toContain(t("review.changedFile"));
    const shown = container.querySelector("[data-edit-conflict]")!.textContent;
    expect(shown).toContain("− AI の二行目");
    expect(shown).toContain("+ 自分の一行目");
    await press("review.keepEdit");
    expect(field()!.hidden).toBe(false);
    expect(field()!.value).toBe("自分の一行目\n二行目\n");
    await press("review.saveFile");
    // 違いを見ている間に、もう一度変わった
    disk = "三度目の中身";
    await press("review.overwriteFile");
    expect(disk).toBe("三度目の中身");
    expect(container.textContent).toContain(t("review.changedFile"));
    await press("review.overwriteFile");
    expect(disk).toBe("自分の一行目\n二行目\n");
    expect(mock.save).toHaveBeenLastCalledWith("D:/Work", "案.txt", "三度目の中身", "自分の一行目\n二行目\n");
    expect(pendingEdits()).toHaveLength(0);
  });

  it("AI が先に同じ直しをしていたら、違いの無い衝突を出さずに保存済みとして終える", async () => {
    await edit("直した\n");
    // 改行の種類や BOM だけが違うときも、見せられる違いは無い
    disk = "直した\n";
    await press("review.saveFile");
    expect(container.querySelector("[data-edit-conflict]")).toBeNull();
    expect(field()).toBeNull();
    expect(mock.toast).toHaveBeenCalledWith(t("review.savedFile"));
    expect(disk).toBe("直した\n");
    expect(pendingEdits()).toHaveLength(0);
  });

  it("書きかけか保存中の間は、欄を閉じた後も画面の読み直しを止める", async () => {
    const reload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(reload()).toBe(false);
    await edit("途中");
    expect(reload()).toBe(true);
    await act(async () => root.render(<p />));
    expect(reload()).toBe(true);
    dropEdit(editKey(note));
    expect(reload()).toBe(false);
    const end = beginSave();
    expect(reload()).toBe(true);
    end();
    expect(reload()).toBe(false);
  });

  it("「AI が作業中」は、書きかけの作業場所で動いているときだけ出す", async () => {
    const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/Other", now: 1 });
    const noop = () => {};
    const side = (workspace: string) => act(async () => root.render(<OfficeSide key={workspace} office={{ ...office, workspace }}
      threadNavigation={{ offices: [office], active: false, remember: noop }}
      run={{ ...emptyRun(office), busy: true }} theme={officeTheme(office.theme)} settings={loadSettings()} direct={null}
      reviewKey={workspace} earlierMemos={[]} onForget={noop} onMemo={noop} autoAllowed={false} creating={false}
      onOpenFile={noop} onReveal={noop} onSeparate={noop} onHandoff={async () => {}} onBranch={async () => {}}
      onDraft={() => true} onInquiry={() => true} onOpenStaff={noop} />));
    await edit("途中");
    for (const [workspace, shown] of [["D:/Other", false], ["D:/Work", true]] as const) {
      await side(workspace);
      await act(async () => container.querySelector<HTMLButtonElement>("[data-unsaved-edits] button")!.click());
      expect(field()!.value).toBe("途中");
      expect(container.textContent!.includes(t("review.editBusy")), workspace).toBe(shown);
    }
  });

  it("「いまのファイルを使う」は編集を捨て、外の変更を残す", async () => {
    await edit("自分");
    disk = "AI";
    await press("review.saveFile");
    await press("review.takeFile");
    expect(field()).toBeNull();
    expect(disk).toBe("AI");
    expect(container.textContent).toContain("AI");
    expect(pendingEdits()).toHaveLength(0);
  });

  it("「編集をやめる」は変えた後だけ確かめ、答えを待つ間に変わった文は捨てない", async () => {
    await show(note);
    await act(async () => start()!.click());
    await press("review.stopEdit");
    expect(mock.ask).not.toHaveBeenCalled();
    expect(field()).toBeNull();
    await act(async () => start()!.click());
    await type("a");
    let answer!: (yes: boolean) => void;
    mock.ask.mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    await press("review.stopEdit");
    await type("ab");
    await act(async () => answer(true));
    expect(field()!.value).toBe("ab");
    mock.ask.mockResolvedValueOnce(false);
    await press("review.stopEdit");
    expect(field()!.value).toBe("ab");
    mock.ask.mockResolvedValueOnce(true);
    await press("review.stopEdit");
    expect(field()).toBeNull();
    expect(pendingEdits()).toHaveLength(0);
    expect(mock.save).not.toHaveBeenCalled();
  });

  it("一覧に戻っても書きかけが残り、一覧から続きに戻れる。元の中身は始めたときのまま", async () => {
    await edit("途中");
    await press("review.back");
    expect(onBack).toHaveBeenCalledOnce();
    expect(mock.ask).not.toHaveBeenCalled();
    const open = vi.fn();
    await act(async () => root.render(<UnsavedEdits onOpen={open} />));
    expect(container.textContent).toContain(t("review.openEdits", { n: 1 }));
    expect(container.textContent).toContain("D:/Work");
    await act(async () => container.querySelector("button")!.click());
    expect(open.mock.calls[0][0]).toEqual(note);
    disk = "外の変更";
    await show(open.mock.calls[0][0]);
    expect(field()!.value).toBe("途中");
    await press("review.saveFile");
    expect(disk).toBe("外の変更");
    expect(container.textContent).toContain(t("review.changedFile"));
  });

  it("一覧に戻った後に保存が失敗したら知らせ、書きかけは残す", async () => {
    let fail!: (code: string) => void;
    mock.save.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    await edit("途中");
    await press("review.saveFile");
    await act(async () => root.render(<UnsavedEdits onOpen={() => {}} />));
    await act(async () => fail("REVIEW_BUSY"));
    expect(mock.toast).toHaveBeenCalledWith(t("review.busyFile"), "error");
    expect(pendingEdits()).toHaveLength(1);
  });

  it("「別名で保存」は、編集中の文を元の改行で渡す。AI の作業中は知らせるだけで止めない", async () => {
    mock.copy.mockResolvedValue(true);
    await show(note, "d:\\work\\");
    await act(async () => start()!.click());
    expect(container.textContent).toContain(t("review.editBusy"));
    await type("一\n二");
    await act(async () => container.querySelector<HTMLButtonElement>("[data-file-edit] [data-file-copy]")!.click());
    expect(mock.copy).toHaveBeenCalledWith("save_file_copy",
      { file: "案.txt", workspace: "D:/Work", content: "\uFEFF一\r\n二", english: false });
    expect(mock.save).not.toHaveBeenCalled();
    expect(field()!.value).toBe("一\n二");
  });

  it("画像・ノートブック・比較・読めない大きさには「編集」を出さない。始められないときは表示を残す", async () => {
    for (const request of [doc("図.png"), doc("集計.ipynb"), doc("data.bin"),
      { ...doc("案.txt"), comparison: "head", branch: "main", head: null } as ReviewRequest]) {
      await show(request);
      expect(start(), request.file).toBeNull();
    }
    disk = "x".repeat(20000);
    await show(doc("長い.txt"));
    expect(start()).toBeNull();
    disk = "# 題";
    await show(doc("案.md"));
    expect(start()).not.toBeNull();
    disk = "x".repeat(20000);
    await act(async () => start()!.click());
    expect(field()).toBeNull();
    expect(mock.toast).toHaveBeenCalledWith(t("review.limit"), "error");
    expect(container.querySelector("h1")?.textContent).toBe("題");
  });
});
