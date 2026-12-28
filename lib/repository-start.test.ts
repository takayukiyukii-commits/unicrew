// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cloneSource, destinationPreview } from "./repository-start";

describe("Git の取得先と保存先", () => {
  it("GitHub の短い表記と階層のある HTTPS を区別し、表示した取得先を使う", () => {
    expect(cloneSource("  Team/product  ", false)).toEqual({ url: "https://github.com/Team/product", relative: "product" });
    expect(cloneSource("HTTPS://Git.Example.org/Team/div/Project.git/", true)).toEqual({
      url: "https://git.example.org/Team/div/Project.git", relative: "git.example.org/Team/div/Project",
    });
    expect(cloneSource("team/repo.git", true)?.relative).toBe("github.com/team/repo");
    expect(cloneSource("a/b-c.d", true)?.url).toBe("https://github.com/a/b-c.d");
    expect(cloneSource("a/lpt9dev", false)?.relative).toBe("lpt9dev");
    expect(cloneSource("a/code.GIT", false)?.relative).toBe("code.GIT");
  });
  it("重複する区切りや親参照を付けず、親の区切りを使う", () => {
    expect(destinationPreview("D:\\旅行 2026\\", "a/two")).toBe("D:\\旅行 2026\\a\\two");
    expect(destinationPreview("/home/me", "git/team/tool")).toBe("/home/me/git/team/tool");
    expect(destinationPreview("/", "group/repo")).toBe("/group/repo");
  });
  it("認証情報、パラメーター、ローカル用の形式、端末で解釈が変わる名前を許可しない", () => {
    for (const invalid of ["", "solo", "a/b/c", "user@host:a/b", "https://user@github.com/owner/repo", "/owner/repo",
      "owner/../name", "owner/.git", "owner/--help", "owner/dir\\folder", "owner/dir%2Ffile", "x/COM9.log",
      "x/aux", "x/NuL.git", "x/LPT0", "x/a.", "file:///tmp/owner/repo", "http://git.example.test/Team/test",
      "https://git.example.test/a//b", "https://example.com/group/../b", "https://example.com/owner/repo?b=1",
      "https://example.com/owner/repo#profile", "https://example.com/a/con/b", "https://example.com/-owner/repo",
      "https://example..com/a/b", "https://localhost/a/b", "https://127.0.0.1/a/b", "a/one\u202eexe", "a/" + "a".repeat(254)]) {
      for (const grouped of [true, false]) expect(cloneSource(invalid, grouped), invalid).toBeNull();
    }
  });
});
