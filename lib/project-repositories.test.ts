import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { projectTarget, readProjectRaw } from "./project-preferences";
import {
  contextPaths, sharedPaths, duplicate, parseRepositories, readRelated, repositoryCaption, repositoryListKey, saveRepositories,
} from "./project-repositories";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], workspace: "D:/root", name: "staging", now: 8 });
const target = projectTarget(office)!;
const primary = { path: "D:/one/notes", identity: "a".repeat(64), shared: "b".repeat(64) };
const other = { path: "D:/two/notes", identity: "c".repeat(64), shared: "d".repeat(64) };
const key = repositoryListKey(target.root)!;
const scope = { project: target.root, repository: primary };
const probe = async () => primary;

beforeEach(() => localStorage.clear());

describe("複数の Git フォルダをまとめる", () => {
  it("同名は区別し、同じ実体・共有元・パスは二重登録しない", () => {
    expect(repositoryCaption(primary)).not.toBe(repositoryCaption(other));
    expect(duplicate([primary], other)).toBe(false);
    for (const item of [{ ...other, shared: primary.shared }, { ...other, identity: primary.identity },
      { ...other, path: "d:\\ONE\\Notes" }]) {
      expect(duplicate([primary], item)).toBe(true);
      expect(parseRepositories(JSON.stringify({ folders: [primary, item] }))).toBeNull();
    }
    expect(parseRepositories(JSON.stringify({ folders: [primary, other] }))?.folders).toEqual([primary, other]);
    expect(saveRepositories(target, [office], null, [{ ...primary, path: target.root }])).toBe("invalid");
  });
  it("会話・作業場所・権限の設定を変更せず、別プロジェクトに混ぜない", () => {
    const old = JSON.stringify(office);
    expect(saveRepositories(target, [office], null, [primary])).toBe("saved");
    expect(JSON.stringify(office)).toBe(old);
    expect(readProjectRaw(repositoryListKey("D:/elsewhere"))).toBeNull();
    const saved = localStorage.getItem(key);
    expect(saveRepositories(target, [office], null, [other])).toBe("conflict");
    expect(saveRepositories(target, [{ ...office, folderVisit: "different" }], saved, [])).toBe("missing");
    expect(localStorage.getItem(key)).toBe(saved);
    expect(saveRepositories(target, [office], saved, [])).toBe("saved");
    expect(localStorage.getItem(key)).toBeNull();
  });
  it("壊れた登録をそのまま上書きせず、復旧時に控えを取る", () => {
    for (const path of ["..", "D:/path/../up", "D:/a\u202e", "D:/path*"]) {
      expect(parseRepositories(JSON.stringify({ folders: [{ ...primary, path }] }))).toBeNull();
    }
    expect(parseRepositories(undefined)).toBeNull();
    expect(parseRepositories(JSON.stringify({ folders: [null] }))).toBeNull();
    expect(parseRepositories(JSON.stringify({ folders: [{ ...primary, secret: "unknown" }] }))).toBeNull();
    localStorage.setItem(key, "broken");
    expect(saveRepositories(target, [office], "broken", [])).toBe("invalid");
    expect(localStorage.getItem(key)).toBe("broken");
    expect(saveRepositories(target, [office], "broken", [], true)).toBe("saved");
    expect(localStorage.getItem(key)).toBeNull();
    expect(localStorage.getItem(localStorage.key(0)!)).toBe("broken");
  });
  it("確認時・結果到着時の登録とフォルダを照合し、解除や再作成で止める", async () => {
    const read = vi.fn(async () => "local");
    const again = vi.fn(probe);
    await expect(readRelated(scope, primary.path, read, again)).rejects.toThrow("REPOSITORY_CHANGED");
    expect(read).not.toHaveBeenCalled();
    saveRepositories(target, [office], null, [primary]);
    await expect(readRelated(scope, primary.path, read, probe)).resolves.toBe("local");
    await expect(readRelated(scope, other.path, read, probe)).rejects.toThrow("REPOSITORY_CHANGED");
    expect(read).toHaveBeenCalledTimes(1);
    const swapped = vi.fn(probe).mockResolvedValueOnce(primary).mockResolvedValueOnce({ ...other, path: primary.path });
    await expect(readRelated(scope, primary.path, read, swapped)).rejects.toThrow("REPOSITORY_CHANGED");
    await expect(readRelated(scope, primary.path, async () => {
      localStorage.removeItem(key);
      return "stale";
    }, probe)).rejects.toThrow("REPOSITORY_CHANGED");
    await expect(readRelated(undefined, target.root, read, probe)).resolves.toBe("local");
  });
});

it("一覧を見た後だけパスを渡し、別のプロジェクトへのコピー、変更、取消で共有を外す", () => {
  expect(saveRepositories(target,[office],null,[primary],false,true)).toBe("invalid");
  expect(saveRepositories(target,[office],null,[primary])).toBe("saved");
  expect(sharedPaths(target.root)).toBeUndefined();
  const plain = readProjectRaw(key);
  expect(saveRepositories(target,[office],plain,[primary],false,true)).toBe("saved");
  const old = readProjectRaw(key)!;
  expect(sharedPaths(target.root)).toEqual([primary.path]);
  localStorage.setItem(repositoryListKey("D:/else")!,old);
  expect(sharedPaths("D:/else")).toBeUndefined();
  expect(saveRepositories(target,[office],old,[primary,other])).toBe("saved");
  expect(sharedPaths(target.root)).toBeUndefined();
  expect(saveRepositories(target,[office],old,[primary],false,true)).toBe("conflict");
  expect(contextPaths([{...primary,path:"D:/secrets/readme"}])).toBeUndefined();
  expect(contextPaths([{...primary,path:"D:/note\u202eA"}])).toBeUndefined();
  expect(contextPaths(Array(5).fill({...primary,path:"D:/"+"あ".repeat(280)}))).toBeUndefined();
});
