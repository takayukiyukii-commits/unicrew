import { afterEach, expect, it, vi } from "vitest";
import { beginSave, dropEdit, editKey, getEdit, pendingEdits, putEdit, savingEdits, subscribeEdits } from "./file-edits";
import { localReview } from "../quit-review";
import type { ReviewRequest } from "./line-review";

const request = (file: string, workspace = "D:/Work"): ReviewRequest => ({ workspace, file, comparison: "document", label: file });
afterEach(() => { for (const edit of [...pendingEdits()]) dropEdit(editKey(edit.request)); });

it("区切りや大文字だけ違う Windows のパスは、同じ書きかけとして扱う", () => {
  putEdit(request("案.md"), "a\r\n", "b\n");
  putEdit(request("d:\\work\\案.MD", "D:\\Work"), "a\r\n", "c\n");
  expect(pendingEdits()).toHaveLength(1);
  expect(getEdit(editKey(request("D:/Work/案.md")))?.text).toBe("c\n");
  putEdit(request("案.md", "D:/Other"), "a", "b");
  expect(pendingEdits()).toHaveLength(2);
});

it("元の文に戻すと0件になり、知らせるのは件数が変わったときだけ", () => {
  const seen = vi.fn();
  const stop = subscribeEdits(seen);
  const first = pendingEdits();
  putEdit(request("a.txt"), "\uFEFFa\r\n", "ab\n");
  putEdit(request("a.txt"), "\uFEFFa\r\n", "abc\n");
  expect(seen).toHaveBeenCalledTimes(1);
  expect(pendingEdits()).not.toBe(first);
  putEdit(request("a.txt"), "\uFEFFa\r\n", "a\n");
  expect(pendingEdits()).toHaveLength(0);
  expect(seen).toHaveBeenCalledTimes(2);
  stop();
});

it("画面に出ていない書きかけと書き込みの途中も、終了前の確認で分かる", () => {
  expect(localReview()).toEqual({ risks: [], saving: false });
  putEdit(request("a.txt"), "a", "b");
  expect(localReview().risks).toEqual(["edits"]);
  const one = beginSave(), two = beginSave();
  one();
  one();
  expect(savingEdits()).toBe(true);
  expect(localReview().saving).toBe(true);
  two();
  expect(localReview().saving).toBe(false);
});
