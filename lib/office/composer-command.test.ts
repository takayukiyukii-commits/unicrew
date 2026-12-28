// @vitest-environment node
import { expect, it } from "vitest";
import { commandInput, composerCommands } from "./composer-command";

it("先頭の操作名と下書きだけを分ける。本文中の空白や改行は維持", () => {
  expect(commandInput("/")?.choices).toEqual(composerCommands);
  expect(commandInput("/cl")?.choices).toEqual(["clear"]);
  expect(commandInput("/co")?.choices).toEqual(["compact"]);
  expect(commandInput("/compact 続きの依頼")?.body).toBe("続きの依頼");
  expect(commandInput(" /cl \n")).toEqual(commandInput("/cl"));
  expect(commandInput(" / \t")).toEqual(commandInput("/"));
  expect(commandInput("/BTw 別の相談  \n２行目 ")?.body).toBe("別の相談  \n２行目 ");
  expect(commandInput("  /model 確認")?.choices).toEqual(["model"]);
  expect(commandInput("/side\n例")?.selecting).toBe(false);
  expect(commandInput("/side")?.selecting).toBe(true);
});

it("絶対パス、文中の例、未登録の名前と区別する", () => {
  for (const text of ["/model.txt", "/etc/hosts", "/side/folder", "例 /clear", "/clearable", "/cl 指示", "//"]) {
    expect(commandInput(text)).toBeUndefined();
  }
});
