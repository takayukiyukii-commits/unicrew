import { afterEach, expect, it, vi } from "vitest";
import type { AppSettings } from "./types";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { projectRoot, projectTarget, preferenceKey, subscribePreferences } from "./project-preferences";
import { effectiveWriters, parseWriterChanges, saveWriterChanges, writerKey, type WriterChanges } from "./project-writer";
import { shortText, writerFor, type ShortWriter } from "./short-text";
import { worktreeKey } from "./project-worktree";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "相談", workspace: "D:/One", now: 1 });
const target = projectTarget(office)!;
const key = writerKey(target.root)!;
const global: ShortWriter = { provider: "codex", model: "gpt-6.3-astra", effort: "low" };
const chosen: ShortWriter = { provider: "claude", model: "claude-opus-5-5", effort: "medium" };
const settings = { authMode: "subscription", shortWriter: global, threadTitleInstructions: "短く" } as AppSettings;
const save = (v: WriterChanges, old: string | null = null) => saveWriterChanges(target, [office], old, v);
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("プロジェクト、共通、別フォルダとほかの設定を分け、明示の空欄とオフを保存する", () => {
  const folder = "D:/One/other";
  const tree = { ...office, workspace: folder, worktree: { source: target.root, branch: "project/new/chat", root: folder } };
  expect(writerKey(projectRoot(tree))).toBe(key);
  expect(writerKey("d:\\one\\")).toBe(key);
  expect(writerKey("D:/../One")).toBeNull();
  expect(key).not.toBe(worktreeKey(target.root));
  expect(key).not.toBe(preferenceKey(target.root));
  const refresh = vi.fn();
  const done = subscribePreferences(refresh);
  expect(save({ shortWriter: chosen, titleWriter: false, threadTitleInstructions: "" })).toBe("saved");
  expect(refresh).toHaveBeenCalledOnce();
  const resolved = effectiveWriters(settings, target.root);
  expect(writerFor(resolved, "title")).toBeNull();
  expect(writerFor(resolved, "branch")).toEqual(chosen);
  expect(resolved.threadTitleInstructions).toBe("");
  expect(effectiveWriters(settings, folder)).toEqual(settings);
  expect(writerFor(effectiveWriters({ ...settings, changeWriter: false }, target.root), "commit")).toBeNull();
  expect(save({ shortWriter: false, titleWriter: chosen }, localStorage.getItem(key))).toBe("saved");
  expect(writerFor(effectiveWriters(settings, target.root), "branch")).toBeNull();
  expect(writerFor(effectiveWriters(settings, target.root), "title")).toEqual(chosen);
  expect(save({}, localStorage.getItem(key))).toBe("saved");
  expect(localStorage.getItem(key)).toBeNull();
  expect(effectiveWriters(settings, target.root)).toEqual(settings);
  done();
});

it("不明な記録では送信せず、復旧を選んだときだけ元の内容を別に残す", () => {
  for (const broken of ["?", "[]", "null", '{"changeWriter":true}', '{"titleWriter":null}',
    '{"threadTitleInstructions":"x\\u202e"}', '{"threadTitleInstructions":false}', '{"unknown":false}']) {
    expect(parseWriterChanges(broken)).toBeNull();
    localStorage.setItem(key, broken);
    expect(writerFor(effectiveWriters(settings, target.root), "title")).toBeNull();
    expect(save({}, broken)).toBe("invalid");
    expect(saveWriterChanges(target, [office], broken, { shortWriter: chosen }, true)).toBe("invalid");
    expect(localStorage.getItem(key)).toBe(broken);
    expect(saveWriterChanges(target, [office], broken, {}, true)).toBe("saved");
    expect(localStorage.getItem(key)).toBeNull();
    expect(Object.entries(localStorage).some(([k, v]) => k.startsWith("unicrew.project-writer-backup.v1.") && v === broken)).toBe(true);
  }
});

it("同名の別の会話・移動・別の窓からの変更・容量不足なら書き換えない", () => {
  expect(saveWriterChanges(target, [office, { ...office }], null, {})).toBe("missing");
  expect(saveWriterChanges(target, [{ ...office, folderVisit: "moved" }], null, {})).toBe("missing");
  expect(saveWriterChanges(target, [{ ...office, workspace: "D:/other" }], null, {})).toBe("missing");
  expect(save({ changeWriter: chosen })).toBe("saved");
  const current = localStorage.getItem(key)!;
  expect(save({ changeWriter: false })).toBe("conflict");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota"); });
  expect(save({ titleWriter: chosen }, current)).toBe("failed");
  expect(localStorage.getItem(key)).toBe(current);
});

it("送る直前の保存内容を作業元に合わせて確認し直す", async () => {
  localStorage.setItem("unicrew.settings.v2", JSON.stringify(settings));
  save({ titleWriter: chosen, changeWriter: false });
  const send = (model: ShortWriter, folder: string, current = true) =>
    shortText("1234567890ab", model, "ローカルの例", "title", undefined, folder, () => current);
  await expect(send(global, target.root)).rejects.toThrow("SHORT_CHANGED");
  await expect(send(chosen, target.root, false)).rejects.toThrow("SHORT_CHANGED");
  await expect(send(chosen, "D:/other")).rejects.toThrow("SHORT_CHANGED");
  expect(invoke).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValueOnce({ text: "結果", input: 2, output: 3 });
  await expect(send(chosen, target.root)).resolves.toEqual({ text: "結果", recorded: true });
  expect(invoke).toHaveBeenCalledTimes(1);
});
