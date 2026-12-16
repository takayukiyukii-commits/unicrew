import { expect, it } from "vitest";
import { canRunChatKey, destination, emptyTrail, visit } from "./navigation";
import { defaultBindings, matchShortcut } from "../shortcuts";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "記録", workspace: "D:/source", now: 1 });
const normal = { ...base, id: "a" };
const tree = { ...base, id: "b", workspace: "D:/work", worktree: { root: "D:/work", branch: "ops/b/docs", source: "D:/source" } };
const other = { ...base, id: "c" };
const list = [normal, tree, other];
const opened = ["a", "b", "c"].reduce((trail, id) => visit(trail, id), emptyTrail);

it("戻る・進むでは履歴を伸ばさず、通常の選択で先を置き換える", () => {
  expect(destination(opened, list, "back")?.office).toBe(tree);
  const back = visit(opened, "b", 1);
  expect(visit(back, "b")).toBe(back);
  expect(destination(back, list, "forward")?.office).toBe(other);
  expect(destination(back, list, "back")?.office).toBe(normal);
  expect(destination(visit(back, "a"), list, "forward")).toBeNull();
  expect(destination(opened, [normal, other], "back")?.office).toBe(normal);
});

it("直前の別フォルダは実際に開いた順で探し、削除した会話や現在地を除く", () => {
  expect(destination(opened, list, "worktree")?.office).toBe(tree);
  expect(destination(visit(opened, "b", 1), list, "worktree")).toBeNull();
  expect(destination(visit(opened, "a", 0), list, "worktree")?.office).toBe(tree);
  expect(destination(opened, [normal, other], "worktree")).toBeNull();
  const trail = Array.from({ length: 125 }, (_, i) => String(i)).reduce((s, id) => visit(s, id), emptyTrail);
  expect(trail.ids).toHaveLength(100);
  expect(trail.recent).toHaveLength(100);
});

it("日本語変換中、長押し、入力中、ほかの操作が使ったキーを横取りしない", () => {
  const navigationKey = (e: KeyboardEvent) => {
    const system = e.metaKey ? "mac" : "pc";
    return canRunChatKey(e, "back") && !e.repeat ? matchShortcut(defaultBindings(system), e, "office", system) ?? null : null;
  };
  const key = (props: KeyboardEventInit) => new KeyboardEvent("keydown", { key: "[", ctrlKey: true, cancelable: true, ...props });
  expect(navigationKey(key({}))).toBe("back");
  expect(navigationKey(key({ key: "]", metaKey: true, ctrlKey: false }))).toBe("forward");
  expect(navigationKey(key({ key: "L", shiftKey: true }))).toBe("worktree");
  for (const args of [{ repeat: true }, { isComposing: true }, { altKey: true }, { shiftKey: true }, { ctrlKey: false }]) {
    expect(navigationKey(key(args))).toBeNull();
  }
  const handled = key({});
  handled.preventDefault();
  expect(navigationKey(handled)).toBeNull();
  const composer = document.createElement("div");
  composer.dataset.chatComposer = "";
  const input = document.createElement("textarea");
  composer.append(input);
  const e = key({});
  input.dispatchEvent(e);
  // 会話の本文の欄では、移るキーは選択中でも通す。
  for (const action of ["back", "forward", "worktree", "previousAI", "nextAI"] as const) {
    input.value = "入力と選択";
    input.select();
    expect(canRunChatKey(e, action)).toBe(true);
    input.setSelectionRange(1, 1);
    const converting = key({ isComposing: true });
    input.dispatchEvent(converting);
    expect(canRunChatKey(converting, action)).toBe(false);
  }
  // 差し戻しの理由や待ちの編集など、ほかの入力では今までどおり通さない。
  for (const html of ["<textarea></textarea>", "<input>", "<div data-chat-composer><input></div>", "<div data-chat-composer><dialog><textarea></textarea></dialog></div>",
    "<div class='monaco-editor'><div data-chat-composer><textarea></textarea></div></div>"]) {
    const box = document.createElement("div");
    box.innerHTML = html;
    const other = key({});
    box.querySelector("input, textarea")!.dispatchEvent(other);
    expect(navigationKey(other)).toBeNull();
  }
  expect(canRunChatKey(e, "copyReference")).toBe(true);
  expect(canRunChatKey(e, "branch")).toBe(true);
  // 会話を開いたときに自動で入ったカーソルなら、続けて別の会話へ移れる
  input.dataset.untouched = "";
  expect(navigationKey(e)).toBe("back");
  delete input.dataset.untouched;
  input.value = "入力と選択";
  input.select();
  expect(canRunChatKey(e, "branch")).toBe(false);
  expect(canRunChatKey(e, "copyReference")).toBe(false);
  const terminal = document.createElement("div");
  terminal.className = "xterm";
  terminal.append(input);
  input.setSelectionRange(1, 1);
  expect(canRunChatKey(e, "copyReference")).toBe(false);
});
